import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderStatus } from "@lati/contracts";
import type { ConnectionOptions, ProviderService } from "@lati/providers";
import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { LatiApp } from "./app.ts";

/** Reports whichever route the settings ask for, and records what it was given. */
class RouteProvider implements ProviderService {
  readonly id = "claude" as const;
  lastConnection: ConnectionOptions | undefined;
  detect(_env: Record<string, string | undefined>, connection?: ConnectionOptions): Effect.Effect<ProviderStatus> {
    return Effect.sync(() => this.status(connection));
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
      authenticated: true,
      message: null,
      via: viaProxy ? "proxy" : "account",
      proxyUrl: viaProxy ? connection!.proxy!.url : null,
    };
  }
  runTurn() {
    return Stream.empty;
  }
}

// Stand-in for the Keychain: reversible, but never the plain token.
const flip = (s: string) => Array.from(s).toReversed().join("");
const secrets = { encrypt: async (s: string) => `enc:${flip(s)}`, decrypt: async (s: string) => flip(s.slice(4)) };

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-conn-"));
  const provider = new RouteProvider();
  const app = new LatiApp(dir, provider, Promise.resolve({ PATH: "/bin" }), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null, secrets }, () => {});
  return { app, provider };
}

describe("Claude connection settings", () => {
  it("stores the proxy token encrypted and never returns it", async () => {
    const { app } = setup();
    const saved = (await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443", claudeProxyToken: "sk-secret" })) as Record<string, unknown>;
    expect(saved.claudeProxyTokenSet).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("sk-secret");
    const row = app.repo.db.prepare("SELECT value FROM settings WHERE id = 'claudeProxyTokenEnc'").get() as { value: string };
    expect(row.value).not.toContain("sk-secret");
    expect(JSON.stringify(app.exportAll())).not.toContain("claudeProxyTokenEnc");
  });

  it("gives the provider the decrypted proxy, and turns the proxy env when that's the route", async () => {
    const { app, provider } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443/", claudeProxyToken: "sk-secret" });
    expect(provider.lastConnection).toEqual({ mode: "auto", proxy: { url: "https://proxy.example:8443/", token: "sk-secret" } });
    const env = await Effect.runPromise((app as unknown as { turnEnv(): Effect.Effect<Record<string, string | undefined>> }).turnEnv());
    expect(env.ANTHROPIC_BASE_URL).toBe("https://proxy.example:8443");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("sk-secret");
  });

  it("uses no proxy env on the account route, and forgets a removed token", async () => {
    const { app } = setup();
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example:8443", claudeProxyToken: "sk-secret", claudeConnection: "account" });
    const env = await Effect.runPromise((app as unknown as { turnEnv(): Effect.Effect<Record<string, string | undefined>> }).turnEnv());
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    const after = (await app.handle("settings.save", { claudeProxyToken: null })) as { claudeProxyTokenSet: boolean };
    expect(after.claudeProxyTokenSet).toBe(false);
  });
});
