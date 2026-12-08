import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { INSTALL_MESSAGE, UPDATE_MESSAGE } from "./installation.ts";
import { acpArgs, agyEnv, prepareProfile, updateState } from "./profile.ts";
import type { Antigravity, SignInState } from "./provider.ts";

/**
 * Signing in to Antigravity: T3 Code's `codeLogin` for a Google account. `agy acp --login` prints Google's link; Lati
 * opens it, the learner pastes the code the Antigravity page shows, and Lati hands it to agy's stdin. agy does the
 * exchange and keeps the result in Lati's profile; Lati never sees or stores a credential.
 */

const REDIRECT = "https://antigravity.google/oauth-callback";
const MAX_URL = 16_384;
const LINK_WAIT_MS = 60_000;
const CODE_WAIT_MS = 10 * 60_000;
const EXIT_WAIT_MS = 2 * 60_000;

export const BUSY_MESSAGE = "Wait for the tutor to finish, or stop it, then try again.";

interface Pending {
  child: ChildProcessWithoutNullStreams;
  state: string;
  output: string;
  exited: Promise<number | null>;
  timer: NodeJS.Timeout;
  cwd: string;
}

/** Google's sign-in link as `agy acp --login` prints it, checked the way T3 Code's `parseAntigravityAuthorizationUrl` does. */
export function parseSignInUrl(text: string): { url: string; state: string } | null {
  if (text.length > MAX_URL || /\s/.test(text)) return null;
  const url = URL.parse(text);
  if (!url) return null;
  const state = url.searchParams.get("state");
  if (
    url.origin !== "https://accounts.google.com" ||
    url.pathname !== "/o/oauth2/auth" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.getAll("redirect_uri").length !== 1 ||
    url.searchParams.getAll("response_type").length !== 1 ||
    url.searchParams.get("response_type") !== "code" ||
    url.searchParams.get("redirect_uri") !== REDIRECT ||
    !state ||
    state.length > 512
  ) {
    return null;
  }
  return { url: text, state };
}

/** What the learner pasted, if it's this sign-in's code: the code itself, or the Antigravity page's URL carrying it. */
export function loginResponse(state: string, pasted: string): string | null {
  const value = pasted.trim();
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  if (value.length > MAX_URL || /\s/.test(value)) return null;
  const url = URL.parse(value);
  if (
    !url ||
    `${url.origin}${url.pathname}` !== REDIRECT ||
    url.username !== "" ||
    url.password !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== state ||
    url.searchParams.getAll("code").length !== 1 ||
    !url.searchParams.get("code")
  ) {
    return null;
  }
  return value;
}

/** What a failed `--login` means, for the learner (after T3 Code's `safeAuthFailure`). */
function loginFailure(output: string): string {
  if (/SUBSCRIPTION_REQUIRED/.test(output)) return "Google needs an eligible Antigravity plan for this account.";
  if (/access_denied|cancel/i.test(output)) return "Sign-in was cancelled.";
  if (/invalid_grant|invalid code|malformed/i.test(output)) return "Google didn't accept that code. Sign in again and paste the new code.";
  return "Antigravity couldn't finish the Google sign-in. Start again.";
}

export class AntigravityAuth {
  state: SignInState = "idle";
  private pending: Pending | null = null;

  constructor(
    private readonly agy: Antigravity,
    /** Anything running or queued for the tutor (sign-in never happens under a turn). */
    private readonly busy: () => boolean,
    private readonly changed: () => void,
  ) {
    agy.authState = () => this.state;
  }

  private set(state: SignInState): void {
    this.state = state;
    this.changed();
  }

  private begin(state: SignInState): void {
    if (this.state !== "idle") throw new Error("An Antigravity sign-in step is already running.");
    if (this.busy()) throw new Error(BUSY_MESSAGE);
    this.set(state);
  }

  private async install(env: Record<string, string | undefined>) {
    const found = await Effect.runPromise(this.agy.resolve(env));
    if (!found) throw new Error(INSTALL_MESSAGE);
    if (!found.compatible) throw new Error(UPDATE_MESSAGE);
    return found;
  }

  /** Starts `agy acp --login` and opens Google's link. Resolves with the link once it's open. */
  async signIn(env: Record<string, string | undefined>, openExternal: (url: string) => Promise<void>): Promise<{ url: string }> {
    this.begin("signIn");
    try {
      const install = await this.install(env);
      await prepareProfile(this.agy.profile);
      const cwd = await mkdtemp(path.join(tmpdir(), "lati-agy-login-"));
      const child = spawn(install.path, [...acpArgs(this.agy.profile), "--login"], { cwd, env: agyEnv(env, this.agy.profile), stdio: ["pipe", "pipe", "pipe"], detached: true });
      child.stdin.on("error", () => {});
      const exited = new Promise<number | null>((resolve) => {
        child.on("exit", (code) => resolve(code));
        child.on("error", () => resolve(-1));
      });
      const pending: Pending = { child, state: "", output: "", exited, timer: setTimeout(() => this.cancel(), CODE_WAIT_MS), cwd };
      this.pending = pending;
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => (pending.output = (pending.output + chunk).slice(-4000)));
      child.stdout.setEncoding("utf8");
      const link = await new Promise<{ url: string; state: string }>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(() => reject(new Error("agy didn't start the sign-in. Run `agy` in a terminal to check it works.")), LINK_WAIT_MS);
        child.stdout.on("data", (chunk: string) => {
          pending.output = (pending.output + chunk).slice(-4000);
          buffer += chunk;
          for (const line of buffer.split("\n").slice(0, -1).map((l) => l.trim())) {
            if (!line.startsWith("https://accounts.google.com/")) continue;
            clearTimeout(timer);
            const parsed = parseSignInUrl(line);
            if (parsed) resolve(parsed);
            else reject(new Error("Antigravity returned an invalid Google sign-in link."));
          }
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        });
        void exited.then(() => {
          clearTimeout(timer);
          reject(new Error(loginFailure(pending.output)));
        });
      });
      pending.state = link.state;
      await openExternal(link.url);
      return { url: link.url };
    } catch (error) {
      this.cancel();
      throw error;
    }
  }

  /** Hands the pasted code to agy, waits for it to finish, then checks the sign-in (and reads the models). */
  async submitCode(env: Record<string, string | undefined>, pasted: string): Promise<void> {
    const pending = this.pending;
    if (this.state !== "signIn" || !pending) throw new Error("Start the sign-in again.");
    const code = loginResponse(pending.state, pasted);
    if (!code) throw new Error("That doesn't look like the code from the Antigravity page.");
    pending.child.stdin.write(`${code}\n`);
    const exit = await Promise.race([pending.exited, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), EXIT_WAIT_MS))]);
    clearTimeout(pending.timer);
    this.pending = null;
    void rm(pending.cwd, { recursive: true, force: true }).catch(() => {});
    if (exit !== 0) {
      kill(pending.child);
      this.set("idle");
      throw new Error(exit === "timeout" ? "Antigravity didn't finish the sign-in. Start again." : loginFailure(pending.output));
    }
    this.state = "check";
    try {
      await this.runCheck(env);
    } finally {
      this.set("idle");
    }
  }

  cancel(): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      clearTimeout(pending.timer);
      kill(pending.child);
      void rm(pending.cwd, { recursive: true, force: true }).catch(() => {});
    }
    if (this.state === "signIn") this.set("idle");
  }

  async check(env: Record<string, string | undefined>): Promise<void> {
    this.begin("check");
    try {
      await this.runCheck(env);
    } finally {
      this.set("idle");
    }
  }

  private async runCheck(env: Record<string, string | undefined>): Promise<void> {
    await Effect.runPromise(
      this.agy.check(env).pipe(
        Effect.asVoid,
        Effect.catch((failure) => Effect.fail(new Error(failure.message))),
      ),
    );
  }

  /**
   * Forgets Lati's own profile. Never ACP `logout`: agy 1.5.17 keeps Google sign-ins in one Keychain entry that every
   * profile shares, so a logout would sign the learner out of Antigravity everywhere.
   */
  async signOut(): Promise<void> {
    this.begin("signOut");
    try {
      await rm(this.agy.profile, { recursive: true, force: true });
      await updateState(this.agy.dataDir, () => ({ authenticated: null, models: [], checkedAt: null, sessions: {} }));
    } finally {
      this.set("idle");
    }
  }
}

function kill(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    if (child.exitCode !== null || child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // Gone.
    }
  }, 500).unref();
}
