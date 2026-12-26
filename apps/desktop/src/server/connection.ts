import { appendFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProviderStatus, RpcInput, Settings } from "@lati/contracts";
import { checkProxy, ProviderFailure, proxyBase, type ProviderService } from "@lati/providers";
import { Deferred, Effect } from "effect";
import { transaction } from "./db.ts";
import type { Repo } from "./repo.ts";

type Env = Record<string, string | undefined>;
type Proxy = { url: string; token: string };
type Access = { proxy: Proxy; error: null } | { proxy: null; error: string };
export type ConnectionChange = Pick<RpcInput<"settings.save">, "claudeConnection" | "claudeProxyUrl" | "claudeProxyToken">;

export interface SecretStore {
  encrypt(plain: string): Promise<string>;
  decrypt(cipher: string): Promise<string>;
  locked?(): Promise<boolean>;
}

interface Check {
  key: string;
  done: Deferred.Deferred<void>;
  pending: boolean;
}

const TOKEN_KEY = "claudeProxyTokenEnc";
const trimSlashes = (url: string) => url.replace(/\/+$/, "");

type LogEvent = "locked" | "access-failed" | "verified" | "test-failed" | "probe-failed" | "unreadable" | "proxy-selected" | "account-selected" | "proxy-unverified";

/** How turns reach Claude: the saved route, cached Keychain credential, verification, and single-flight status checks. */
export class Connection {
  private latest: ProviderStatus | null = null;
  private check: Check | null = null;
  private cached?: Promise<Access>;
  private readonly logFile: string;

  constructor(
    dataDir: string,
    private readonly repo: Repo,
    private readonly provider: Pick<ProviderService, "detect">,
    private readonly env: Promise<Env>,
    private readonly secrets: SecretStore | undefined,
  ) {
    this.logFile = path.join(dataDir, "proxy.log");
  }

  get status(): ProviderStatus | null {
    return this.latest;
  }

  clear(verified?: Proxy): void {
    this.cached = verified ? Promise.resolve({ proxy: verified, error: null }) : undefined;
  }

  settings(): Pick<Settings, "claudeConnection" | "claudeProxyUrl" | "claudeProxyTokenSet"> {
    const saved = this.repo.savedSettings();
    return {
      claudeConnection: (saved.claudeConnection as Settings["claudeConnection"] | undefined) ?? "auto",
      claudeProxyUrl: (saved.claudeProxyUrl as string | null | undefined) ?? null,
      claudeProxyTokenSet: typeof saved[TOKEN_KEY] === "string",
    };
  }

  /** Checks which route works. One check per set of settings: a newer set takes over, and an older check changes nothing. */
  refresh(opts: { verified?: boolean; active?: boolean } = {}): Effect.Effect<ProviderStatus> {
    return Effect.gen({ self: this }, function* () {
      const key = `${this.key()}:${opts.active !== false ? 1 : 0}`;
      if (!opts.verified && this.check?.pending && this.check.key === key) return yield* this.settled();
      const superseded = this.check;
      const check: Check = { key, done: Deferred.makeUnsafe<void>(), pending: true };
      this.check = check;
      if (superseded) yield* Deferred.succeed(superseded.done, undefined);
      yield* Effect.gen({ self: this }, function* () {
        const env = yield* Effect.promise(() => this.env);
        const mode = this.settings().claudeConnection;
        const needProxy = opts.active !== false && mode !== "account" && this.hasSavedProxy();
        const access = needProxy ? yield* Effect.promise(() => this.readProxy()) : null;
        let status = yield* this.provider.detect(env, {
          mode,
          proxy: access?.proxy ?? null,
          ...(opts.verified ? { verified: true } : {}),
        });
        if (access?.error && mode === "proxy" && status.installed) {
          status = { ...status, authenticated: false, ready: false, via: null, proxyUrl: null, message: access.error };
        } else if (status.via === "proxy") {
          this.log(status.authenticated === null ? "proxy-unverified" : "proxy-selected");
        } else if (status.via === "account") {
          this.log("account-selected");
        } else if (mode !== "account" && access?.proxy) {
          this.log("probe-failed");
        }
        if (this.check === check) this.latest = status;
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            check.pending = false;
            return Deferred.succeed(check.done, undefined);
          }),
        ),
      );
      return yield* this.settled();
    });
  }

  /** Explicit user test against /v1/messages for the configured proxy and model. */
  async testProxy(model: string): Promise<{ model: string }> {
    const access = await this.readProxy();
    if (!access.proxy) throw new Error(access.error);
    await this.verify(access.proxy, model);
    this.clear(access.proxy);
    await Effect.runPromise(this.refresh({ verified: true, active: true }));
    return { model };
  }

  /** The environment for one Claude turn. Only "auto" depends on a check, and waits for it. */
  turnEnv(): Effect.Effect<Env, ProviderFailure> {
    return Effect.gen({ self: this }, function* () {
      const env = yield* Effect.promise(() => this.env);
      while (true) {
        const chosen = this.key();
        const { claudeConnection: mode } = this.settings();
        const direct = mode === "account" || (mode === "auto" && (yield* this.check ? this.settled() : this.refresh()).via !== "proxy");
        const access = direct ? null : yield* Effect.promise(() => this.readProxy());
        // The learner may have chosen another route during either wait.
        if (chosen !== this.key()) continue;
        if (direct) return env;
        if (!access?.proxy) {
          return yield* new ProviderFailure({
            failure: "permission_error",
            message: access?.error ?? "Lati is set to use your proxy, but its address or token is missing. Add them in Settings.",
          });
        }
        return { ...env, ANTHROPIC_BASE_URL: trimSlashes(access.proxy.url), ANTHROPIC_AUTH_TOKEN: access.proxy.token };
      }
    });
  }

  /** Validates, optionally verifies against /v1/messages, encrypts, and returns the write for the caller's transaction. */
  async prepare(change: ConnectionChange, verifyModel?: string): Promise<{ commit: () => void; verified: boolean }> {
    const token = change.claudeProxyToken?.trim();
    if (token && !change.claudeProxyUrl) throw new Error("Give the proxy's address together with its token.");
    const normalizedUrl = typeof change.claudeProxyUrl === "string" ? proxyBase(change.claudeProxyUrl) : change.claudeProxyUrl;
    const savedNow = this.settings();
    const movedNow = normalizedUrl !== undefined && trimSlashes(normalizedUrl ?? "") !== trimSlashes(savedNow.claudeProxyUrl ?? "");
    if (movedNow && normalizedUrl !== null && savedNow.claudeProxyTokenSet && !token && change.claudeProxyToken !== null) {
      throw new Error("Enter the token again: the saved one belongs to the old address.");
    }
    let verified = false;
    if (token && normalizedUrl && verifyModel) {
      await this.verify({ url: normalizedUrl, token }, verifyModel);
      verified = true;
    }
    const cipher = token ? await this.encrypt(token) : undefined;
    const commit = () =>
      transaction(this.repo.db, () => {
        const saved = this.settings();
        const moved = normalizedUrl !== undefined && trimSlashes(normalizedUrl ?? "") !== trimSlashes(saved.claudeProxyUrl ?? "");
        // A saved token only ever goes to the address it was saved for.
        if (moved && normalizedUrl !== null && saved.claudeProxyTokenSet && !cipher && change.claudeProxyToken !== null) {
          throw new Error("Enter the token again: the saved one belongs to the old address.");
        }
        if (change.claudeConnection !== undefined) this.repo.saveSetting("claudeConnection", change.claudeConnection);
        if (normalizedUrl !== undefined) this.repo.saveSetting("claudeProxyUrl", normalizedUrl);
        if (cipher) this.repo.saveSetting(TOKEN_KEY, cipher);
        else if (change.claudeProxyToken === null || (moved && normalizedUrl === null)) this.repo.deleteSetting(TOKEN_KEY);
        if (verified && token && normalizedUrl) this.clear({ url: normalizedUrl, token });
        else if (change.claudeProxyToken !== undefined || normalizedUrl !== undefined) this.clear();
      });
    return { commit, verified };
  }

  static readonly secretSettings: ReadonlySet<string> = new Set([TOKEN_KEY]);

  private hasSavedProxy(): boolean {
    const saved = this.repo.savedSettings();
    return typeof saved.claudeProxyUrl === "string" && Boolean(saved.claudeProxyUrl) && typeof saved[TOKEN_KEY] === "string";
  }

  private key(): string {
    return JSON.stringify([this.settings(), this.repo.savedSettings()[TOKEN_KEY]]);
  }

  private settled(): Effect.Effect<ProviderStatus> {
    return Effect.gen({ self: this }, function* () {
      let check: typeof this.check;
      do {
        check = this.check;
        if (check) yield* Deferred.await(check.done);
      } while (check !== this.check);
      return this.latest!;
    });
  }

  // Only fixed event names: never URLs, response bodies, exception text, or secrets.
  private log(event: LogEvent): void {
    const line = `${new Date().toISOString()} ${event}\n`;
    void stat(this.logFile)
      .catch(() => null)
      .then((info) => (info && info.size > 128_000 ? writeFile : appendFile)(this.logFile, line, { mode: 0o600 }))
      .catch(() => {});
  }

  private async storageError(): Promise<string> {
    const locked = await this.secrets?.locked?.().catch(() => false);
    this.log(locked ? "locked" : "access-failed");
    return locked
      ? "Unlock the login Keychain, then try again."
      : "Lati could not access the proxy token. Allow Lati Safe Storage in Keychain and retry. If access was denied, reopen Lati.";
  }

  private readProxy(): Promise<Access> {
    const saved = this.repo.savedSettings();
    const url = typeof saved.claudeProxyUrl === "string" ? saved.claudeProxyUrl : null;
    const cipher = saved[TOKEN_KEY];
    if (!url || typeof cipher !== "string") {
      return Promise.resolve({ proxy: null, error: "Lati is set to use your proxy, but its address or token is missing. Add them in Settings." });
    }
    if (this.cached) return this.cached;
    const pending = this.open(url, cipher);
    this.cached = pending;
    void pending.then((result) => {
      if (!result.proxy && this.cached === pending) this.clear();
    });
    return pending;
  }

  private async open(address: string, cipher: string): Promise<Access> {
    let url: string;
    try {
      url = proxyBase(address);
    } catch {
      return { proxy: null, error: "Check the saved proxy address." };
    }
    try {
      const token = await this.secrets?.decrypt(cipher);
      if (token) return { proxy: { url, token }, error: null };
      this.log("unreadable");
      return { proxy: null, error: "The saved token is unreadable. Enter it again." };
    } catch {
      return { proxy: null, error: await this.storageError() };
    }
  }

  private async encrypt(token: string): Promise<string> {
    if (!this.secrets) throw new Error("Can't store the token securely on this system.");
    try {
      const cipher = await this.secrets.encrypt(token);
      if ((await this.secrets.decrypt(cipher)) === token) return cipher;
    } catch {
      throw new Error(await this.storageError());
    }
    this.log("unreadable");
    throw new Error("Could not verify the encrypted token. The previous settings were kept.");
  }

  private async verify(proxy: Proxy, model: string): Promise<void> {
    const result = await Effect.runPromise(checkProxy(proxy, model));
    this.log(result.ok ? "verified" : "test-failed");
    if (!result.ok) throw new Error(result.message ?? "Proxy check failed.");
  }
}
