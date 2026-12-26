import { Effect, Option } from "effect";

type ProxyConfig = { url: string; token: string };
type Probe = { ok: boolean; message: string | null; retry?: boolean; replaySafe?: boolean; unverified?: boolean };

export function proxyBase(address: string): string {
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use a proxy base address without credentials, query or fragment.");
  }
  return url.href.replace(/\/+$/, "");
}

// Only explicit user actions send a model request. Never follow redirects with credentials.
async function request(proxy: ProxyConfig, model: string | undefined, signal: AbortSignal): Promise<Probe> {
  const base = proxyBase(proxy.url);
  const response = await fetch(base + (model ? "/v1/messages" : "/v1/models"), {
    signal, redirect: "manual", method: model ? "POST" : "GET",
    headers: { authorization: `Bearer ${proxy.token}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    ...(model ? { body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "Reply OK" }] }) } : {}),
  });
  const status = response.status;
  if (response.ok && !model && response.headers.get("content-type")?.includes("text/html")) {
    void response.body?.cancel().catch(() => {});
    return { ok: false, message: "The proxy returned a web page. Check its API address." };
  }
  if (response.ok && model) {
    const data = await response.json().catch(() => null) as { type?: string; role?: string; content?: unknown } | null;
    return data?.type === "message" && data.role === "assistant" && Array.isArray(data.content)
      ? { ok: true, message: null }
      : { ok: false, message: "The proxy did not return a Claude Messages response." };
  }
  void response.body?.cancel().catch(() => {});
  if (response.ok) return { ok: true, message: null };
  if (status === 401 || status === 403) return { ok: false, message: "The proxy rejected the token. Check its permissions or replace it." };
  if (!model && (status === 404 || status === 405)) return { ok: true, unverified: true, message: "Proxy selected. Use Test connection to verify Messages support." };
  if (model && [400, 404, 422].includes(status)) return { ok: false, message: `The proxy rejected ${model} or the Messages endpoint (HTTP ${status}). Check the model and address.` };
  if (status === 429) return { ok: false, message: "The proxy is rate limited. Try again later.", retry: true, replaySafe: true };
  return { ok: false, message: `Proxy returned HTTP ${status}. Check the base address or try again later.`, retry: status >= 500 || status === 408 };
}

export const checkProxy = Effect.fn("checkProxy")(function* (proxy: ProxyConfig, model?: string) {
  for (let attempt = 0; ; attempt++) {
    const result = yield* Effect.tryPromise((signal) => request(proxy, model, signal)).pipe(
      Effect.timeoutOption(model ? "15 seconds" : "5 seconds"),
      Effect.orElseSucceed(() => Option.some<Probe>({ ok: false, retry: true, message: "Cannot reach the proxy. Check the address, network and TLS certificate." })),
    );
    const probe: Probe = Option.getOrElse(result, () => ({ ok: false, retry: true, message: "The proxy timed out. Check your network and try again." }));
    // A disconnected POST may already have incurred usage. Don't replay it.
    if (!probe.retry || attempt >= 2 || (model && !probe.replaySafe)) return probe;
    yield* Effect.sleep(350 * 2 ** attempt);
  }
});
