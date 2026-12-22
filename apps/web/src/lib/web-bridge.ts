import type { LatiBridge, ServerEvent } from "@lati/contracts";

export type WebBridge = LatiBridge & {
  /** Called each time the event stream opens: whatever happened before that was missed. */
  onConnect(listener: () => void): void;
};

/** Browsers offer the clipboard API over https only; the older way also works over plain http. */
async function copy(text: string): Promise<boolean> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

/** The bridge for a page served by Lati's web server (apps/desktop/src/web.ts), or null anywhere else. */
export function webBridge(): WebBridge | null {
  if (!document.querySelector('meta[name="lati-server"]')) return null;
  const events = new Set<(event: ServerEvent) => void>();
  const connects = new Set<() => void>();
  let source: EventSource | null = null;

  const connect = () => {
    source?.close();
    source = new EventSource("/events");
    source.addEventListener("open", () => connects.forEach((l) => l()));
    source.addEventListener("message", (e: MessageEvent<string>) => {
      const event = JSON.parse(e.data) as ServerEvent;
      events.forEach((l) => l(event));
    });
  };
  connect();
  // A tablet that slept can hold a dead stream that still looks open: start a new one whenever the page comes back.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") connect();
  });

  return {
    platform: "web",
    invoke: async (method, input) => {
      // The clipboard to fill is this device's, not the server's.
      if (method === "app.copyText") {
        return (await copy((input as { text: string }).text)) ? ({ ok: true, value: { ok: true } } as never) : { ok: false, error: "Couldn't copy" };
      }
      try {
        const res = await fetch(`/rpc/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
        if (res.ok) return await res.json();
        // Signed out: the server answers a reload with its sign-in page.
        if (res.status === 401) location.reload();
        return { ok: false, error: `Lati's server refused the request (${res.status}).` };
      } catch {
        return { ok: false, error: "Can't reach Lati. Check that its computer is awake and this device is on the same network." };
      }
    },
    onEvent: (listener) => {
      events.add(listener);
      return () => events.delete(listener);
    },
    onConnect: (listener) => void connects.add(listener),
  };
}
