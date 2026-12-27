import type { LatiBridge, RpcResult, RpcMethod, ServerEvent } from "@lati/contracts";

export const remote = !window.lati && !!document.querySelector('meta[name="lati-client"]');
const key = "lati.client.v1";
const identity = remote ? localStorage.getItem(key) : null;
export const invitation = remote ? /^#pair=([a-f0-9]{16})$/.exec(location.hash)?.[1] : undefined;
if (invitation) history.replaceState(null, "", "/");
if (remote) window.addEventListener("storage", (e) => {
  if (e.key === key || e.key === null) { clearDrafts(); restart(); }
});

function restart() {
  history.replaceState(null, "", "/");
  location.reload();
}

function clearDrafts() {
  for (const name of Object.keys(sessionStorage)) {
    if (name.startsWith("lati.draft.")) sessionStorage.removeItem(name);
  }
}

function forget() {
  clearDrafts();
  localStorage.removeItem(key);
  localStorage.removeItem("lati.today.goal");
  restart();
}

async function post(path: string, value: unknown, signal = AbortSignal.timeout(30_000)) {
  const response = await fetch(path, {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { "Content-Type": "application/json", ...(identity ? { Authorization: "Bearer " + identity } : {}) },
    body: JSON.stringify(value),
  });
  if (response.status === 401) {
    forget();
    throw new Error("This device is no longer paired.");
  }
  return response;
}

export async function connect(code: string, name: string) {
  const response = await post("/pair", { code: code.replace(/[\s-]/g, "").toLowerCase(), name });
  const result = await response.json();
  if (!response.ok || !result.token) throw new Error(result.error ?? "Could not pair this browser.");
  clearDrafts();
  localStorage.setItem(key, result.token);
  restart();
}

export async function disconnect() {
  const response = await post("/disconnect", {});
  if (!response.ok) throw new Error("Could not reach your Mac. Try again when it’s online.");
  forget();
}

const listeners = new Set<(event: ServerEvent) => void>();
export const remoteBridge: LatiBridge = {
  platform: "web",
  owner: true,
  async invoke<M extends RpcMethod>(method: M, input: Parameters<LatiBridge["invoke"]>[1]): Promise<RpcResult<M>> {
    try {
      if (method === "app.copyText" && "text" in input && input.text !== null) {
        await navigator.clipboard.writeText(input.text);
        return { ok: true, value: { ok: true } } as RpcResult<M>;
      }
      const result = await post("/rpc", { method, input });
      return await result.json();
    } catch {
      return { ok: false, error: "Couldn’t reach your Mac. Check the thread before sending again." };
    }
  },
  onEvent(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export type Connection = "unpaired" | "connecting" | "live" | "offline";
export const initialConnection: Connection = identity ? "connecting" : "unpaired";
export let deviceName = "";

// The stream never replays mutations. Re-read all mounted views after a gap, including after iOS suspends a tab.
export function follow(onState: (state: Connection) => void) {
  if (!identity) return;
  let disposed = false;
  let active: AbortController | undefined;
  let retry: number | undefined;
  let delay = 1000;
  async function listen() {
    active?.abort();
    clearTimeout(retry);
    const controller = new AbortController();
    active = controller;
    let watchdog: number | undefined;
    const arm = () => {
      clearTimeout(watchdog);
      watchdog = window.setTimeout(() => controller.abort(), 40_000);
    };
    arm();
    try {
      const session = await post("/session", {}, controller.signal);
      if (!session.ok) throw new Error();
      deviceName = (await session.json()).name;
      const response = await post("/events", {}, controller.signal);
      if (!response.ok || !response.body) throw new Error();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      let ready = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done || disposed || active !== controller) break;
        arm();
        if (!ready) {
          delay = 1000;
          ready = true;
          onState("live");
          window.dispatchEvent(new Event("lati:reconnected"));
        }
        pending += value;
        const lines = pending.split("\n");
        pending = lines.pop()!;
        for (const line of lines) {
          const event = JSON.parse(line) as ServerEvent | null;
          if (event) for (const listener of listeners) listener(event);
        }
      }
    } catch { /* Retry transport errors without submitting any work twice. */ }
    finally {
      clearTimeout(watchdog);
      controller.abort();
      if (!disposed && active === controller) {
        onState("offline");
        retry = window.setTimeout(listen, delay);
        delay = Math.min(delay * 2, 15_000);
      }
    }
  }
  const wake = () => { if (!document.hidden) void listen(); };
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", wake);
  void listen();
  return () => {
    disposed = true;
    active?.abort();
    clearTimeout(retry);
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}
