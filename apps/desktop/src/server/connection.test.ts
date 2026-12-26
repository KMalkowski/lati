import type { ProviderStatus } from "@lati/contracts";
import type { ConnectionOptions, ProviderEvent, ProviderService, TurnInput } from "@lati/providers";
import { Effect, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Antigravity } from "@lati/providers";
import type { LatiApp } from "./app.ts";
import { exportAll } from "./export.ts";
import { idle, LIMITS, openApp, tempDir, until } from "./test-support.ts";

/** Reports whichever route the settings ask for, and records what it was given. */
class RouteProvider implements ProviderService {
  readonly limits = LIMITS;
  gate: Promise<void> | null = null;
  checks = 0;
  lastConnection: ConnectionOptions | undefined;
  lastEnv: TurnInput["env"] | undefined;
  detect(_env: Record<string, string | undefined>, connection?: ConnectionOptions): Effect.Effect<ProviderStatus> {
    const gate = this.gate;
    const status = this.status(connection);
    this.checks++;
    return Effect.promise(async () => (await gate, status));
  }
  private status(connection?: ConnectionOptions): ProviderStatus {
    this.lastConnection = connection;
    const viaProxy = connection?.mode !== "account" && connection?.proxy !== null && connection?.proxy !== undefined;
    return {
      id: "claude",
      name: "Fake",
      installed: true,
      version: "test",
      path: "/fake",
      authenticated: true, ready: true,
      message: null,
      via: viaProxy ? "proxy" : "account",
      proxyUrl: viaProxy ? connection!.proxy!.url : null,
    };
  }
  runTurn(input: TurnInput): Stream.Stream<ProviderEvent> {
    this.lastEnv = input.env;
    return Stream.make({ type: "text", text: "Hello." } as const, { type: "done" } as const);
  }
}

// Stand-in for the Keychain: reversible, but never the plain token.
const flip = (s: string) => Array.from(s).toReversed().join("");
const secrets = { encrypt: async (s: string) => `enc:${flip(s)}`, decrypt: async (s: string) => flip(s.slice(4)) };

function setup(dir = tempDir(), opts: { withAntigravity?: boolean; locked?: () => Promise<boolean> } = {}) {
  const provider = new RouteProvider();
  const decrypt = vi.fn(secrets.decrypt);
  const encrypt = vi.fn(secrets.encrypt);
  const locked = vi.fn(opts.locked ?? (async () => false));
  const app = openApp(provider, {
    dir,
    env: Promise.resolve({ PATH: "/bin" }),
    secrets: { encrypt, decrypt, locked },
    ...(opts.withAntigravity ? { antigravity: new Antigravity(dir) } : {}),
  });
  return { app, provider, decrypt, encrypt, locked };
}

const post = vi.fn(async () => Response.json({ type: "message", role: "assistant", content: [] }));

/** The environment a turn runs with. */
async function turnEnv(app: LatiApp, provider: RouteProvider) {
  const chatId = app.engine.createFree();
  app.engine.send(chatId, "Hi");
  await idle(app, chatId);
  return provider.lastEnv!;
}

describe("Claude connection settings", () => {
  beforeEach(() => {
    post.mockClear();
    vi.stubGlobal("fetch", post);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the previous configuration on a rejected token or failed encryption", async () => {
    const { app, encrypt, provider } = setup();
    const cfg = { claudeConnection: "proxy" as const, claudeProxyUrl: "https://proxy.example", claudeProxyToken: "secret" };
    await app.handle("settings.save", cfg);
    post.mockResolvedValueOnce(new Response("secret", { status: 401 }));
    const replacement = { ...cfg, claudeProxyUrl: "https://new.example", claudeProxyToken: "other" };
    await expect(app.handle("settings.save", replacement)).rejects.toThrow("rejected");
    encrypt.mockRejectedValueOnce(new Error("secret"));
    await expect(app.handle("settings.save", replacement)).rejects.toThrow("Keychain");
    expect((await turnEnv(app, provider)).ANTHROPIC_AUTH_TOKEN).toBe("secret");
    expect(app.tutor.settings().claudeProxyUrl).toBe(cfg.claudeProxyUrl);
  });

  it("only opens the Keychain for a saved proxy when the active tutor can use it", async () => {
    const { app, provider, decrypt } = setup(tempDir(), { withAntigravity: true });
    await app.handle("settings.save", {
      provider: "antigravity",
      claudeConnection: "proxy",
      claudeProxyUrl: "https://proxy.example",
      claudeProxyToken: "test",
    });
    await Effect.runPromise(app.tutor.refresh());
    expect(decrypt).toHaveBeenCalledTimes(1); // Only the encryption round trip.
    expect(provider.lastConnection?.proxy).toBeNull();
    await app.handle("settings.save", { provider: "claude", claudeConnection: "account" });
    expect(decrypt).toHaveBeenCalledTimes(1);
    await app.handle("settings.save", { claudeConnection: "proxy" });
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(provider.lastConnection?.proxy?.token).toBe("test");
  });

  it("stores the proxy token encrypted and never returns it", async () => {
    const { app } = setup();
    const saved = (await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443", claudeProxyToken: "sk-secret" })) as Record<string, unknown>;
    expect(saved.claudeProxyTokenSet).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("sk-secret");
    const row = app.repo.db.prepare("SELECT value FROM settings WHERE id = 'claudeProxyTokenEnc'").get() as { value: string };
    expect(row.value).not.toContain("sk-secret");
    expect(JSON.stringify(exportAll(app.repo.db))).not.toContain("claudeProxyTokenEnc");
  });

  it("gives the provider the decrypted proxy, and turns the proxy env when that's the route", async () => {
    const { app, provider } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443/", claudeProxyToken: "sk-secret" });
    expect(provider.lastConnection).toEqual({ mode: "auto", verified: true, proxy: { url: "https://proxy.example:8443", token: "sk-secret" } });
    const env = await turnEnv(app, provider);
    expect(env.ANTHROPIC_BASE_URL).toBe("https://proxy.example:8443");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("sk-secret");
  });

  it("uses no proxy env on the account route, and forgets a removed token", async () => {
    const { app, provider } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443", claudeProxyToken: "sk-secret", claudeConnection: "account" });
    const env = await turnEnv(app, provider);
    expect(env.PATH).toBe("/bin");
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    const after = (await app.handle("settings.save", { claudeProxyToken: null })) as { claudeProxyTokenSet: boolean };
    expect(after.claudeProxyTokenSet).toBe(false);
  });

  it("never sends a saved token to a new address", async () => {
    const { app, provider } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret" });
    await expect(app.handle("settings.save", { claudeProxyUrl: "https://evil.example" })).rejects.toThrow(/Enter the token again/);
    expect(provider.lastConnection?.proxy?.url).toBe("https://proxy.example");
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example/" });
    expect(app.tutor.settings().claudeProxyTokenSet).toBe(true);
    await app.handle("settings.save", { claudeProxyUrl: null });
    await app.handle("settings.save", { claudeProxyUrl: "https://evil.example" });
    expect(provider.lastConnection?.proxy).toBeNull();
  });

  it("uses the proxy from the first turn in proxy mode, without waiting for a check", async () => {
    const dir = tempDir();
    const first = setup(dir).app;
    await first.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret", claudeConnection: "proxy" });
    await Effect.runPromise(first.close());
    const { app, provider } = setup(dir);
    provider.gate = new Promise(() => {});
    app.start();
    expect((await turnEnv(app, provider)).ANTHROPIC_BASE_URL).toBe("https://proxy.example");
  });

  it("binds a new token to the address it came with", async () => {
    const { app } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret" });
    await expect(app.handle("settings.save", { claudeProxyToken: "sk-other" })).rejects.toThrow(/together with its token/);
  });

  it("follows a switch to proxy-only made while an automatic turn waits, and never lands on the account", async () => {
    const { app, provider } = setup();
    let release = () => {};
    provider.gate = new Promise((r) => (release = r));
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "Hi");
    await until(() => provider.checks === 1);
    provider.gate = null;
    await app.handle("settings.save", { claudeConnection: "proxy" });
    release();
    await idle(app, chatId);
    expect(provider.lastEnv).toBeUndefined();
  });

  it("joins a check already under way for the same settings", async () => {
    const { app, provider } = setup();
    let release = () => {};
    provider.gate = new Promise((r) => (release = r));
    const both = [app.handle("providers.refresh", {}), app.handle("providers.refresh", {})];
    await until(() => provider.checks === 1);
    release();
    await Promise.all(both);
    expect(provider.checks).toBe(1);
  });

  it("fails a proxy-only turn with no token instead of falling back to the account", async () => {
    const { app, provider } = setup();
    await app.handle("settings.save", { claudeConnection: "proxy" });
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "Hi");
    await idle(app, chatId);
    expect(provider.lastEnv).toBeUndefined();
    expect(JSON.stringify(app.repo.messages(chatId))).toContain("address or token is missing");
  });

  it("keeps the newest check when an older one lands after it, and holds automatic turns until it's in", async () => {
    const { app, provider } = setup();
    let release = () => {};
    provider.gate = new Promise((r) => (release = r));
    const older = app.handle("providers.refresh", {});
    await until(() => provider.checks === 1);
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "Hi");
    provider.gate = null;
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret" });
    release();
    expect((await older)[0]!.via).toBe("proxy");
    await idle(app, chatId);
    expect(provider.lastEnv?.ANTHROPIC_BASE_URL).toBe("https://proxy.example");
  });

  it("follows a switch to the account made while the token is being decrypted", async () => {
    const { app, provider, decrypt } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret", claudeConnection: "proxy" });
    app.tutor.close(); // Clear cached decrypted credential so the next turn decrypts from storage.
    let release = () => {};
    const orig = secrets.decrypt;
    const waiting = new Promise<void>((asked) => {
      decrypt.mockImplementationOnce(async (s) => {
        asked();
        await new Promise<void>((r) => (release = r));
        return orig(s);
      });
    });
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "Hi");
    await waiting;
    await app.handle("settings.save", { claudeConnection: "account" });
    release();
    await idle(app, chatId);
    expect(provider.lastEnv?.PATH).toBe("/bin");
    expect(provider.lastEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
  });
});
