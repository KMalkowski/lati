import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { checkProxy } from "./proxy.ts";

const proxy = { url: "https://proxy.example/", token: "private-token" };
const probe = (model?: string) => Effect.runPromise(checkProxy(proxy, model));
afterEach(() => { vi.unstubAllGlobals(); });

it("tests Messages with bearer auth and refuses unrelated success pages", async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response("login"));
  vi.stubGlobal("fetch", request);
  expect((await probe("model")).ok).toBe(false);
  expect(request).toHaveBeenCalledWith("https://proxy.example/v1/messages", expect.objectContaining({
    method: "POST", redirect: "manual", headers: expect.objectContaining({ authorization: "Bearer private-token" }),
    body: JSON.stringify({ model: "model", max_tokens: 1, messages: [{ role: "user", content: "Reply OK" }] }),
  }));
});

it.each([[401, "token"], [403, "token"], [404, "model"], [503, "503"]] as const)("reports HTTP %s without leaking or replaying a message", async (status, reason) => {
  const request = vi.fn().mockResolvedValue(new Response(proxy.token, { status }));
  vi.stubGlobal("fetch", request);
  const result = await probe("model");
  expect(result.message).toContain(reason);
  expect(result.message).not.toContain(proxy.token);
  expect(request).toHaveBeenCalledTimes(1);
});

it("retries temporary discovery outages and accepts proxies without model listing", async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error(proxy.token)).mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(new Response(null, { status: 405 }));
  vi.stubGlobal("fetch", request);
  expect(await probe()).toMatchObject({ ok: true, unverified: true });
  expect(request).toHaveBeenCalledTimes(3);
});
