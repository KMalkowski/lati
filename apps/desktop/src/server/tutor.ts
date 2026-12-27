import { type Effort, type ProviderStatus, type RpcInput, type ServerEvent, type Settings, ThoughtLevel } from "@lati/contracts";
import { ANTIGRAVITY_BUSY_MESSAGE, type Antigravity, AntigravityAuth, type ProviderEvent, type ProviderFailure, type ProviderService, SIGN_IN_BUSY_MESSAGE, type TurnInput, type TurnLimits } from "@lati/providers";
import { Effect, Stream } from "effect";
import { Connection, type SecretStore } from "./connection.ts";
import { transaction } from "./db.ts";
import type { Repo } from "./repo.ts";

type Env = Record<string, string | undefined>;
type Level = Exclude<Effort, "auto">;
export type Role = "tutor" | "quick";
export type TutorTurn = Omit<TurnInput, "env" | "model" | "effort">;

/** What the steps need from the tutor's agent, whichever one it is. */
export interface TurnRunner {
  limits(): TurnLimits;
  run(role: Role, turn: TutorTurn): Stream.Stream<ProviderEvent, ProviderFailure>;
}

const DEFAULTS = {
  provider: "claude",
  antigravityTutorModel: null,
  antigravityQuickModel: null,
  antigravityTutorThinking: "auto",
  antigravityQuickThinking: "low",
  tutorModel: "claude-sonnet-5-5",
  tutorEffort: "auto",
  quickModel: "claude-haiku-5-5",
  quickEffort: "low",
} as const satisfies Partial<Settings>;

const effortOf = (effort: Effort): { effort?: Level } => (effort === "auto" ? {} : { effort });

export function turnModel(settings: Settings, role: Role): { model: string | null; effort?: Level } {
  const tutor = role === "tutor";
  if (settings.provider === "antigravity") {
    return { model: tutor ? settings.antigravityTutorModel : settings.antigravityQuickModel, ...effortOf(tutor ? settings.antigravityTutorThinking : settings.antigravityQuickThinking) };
  }
  return { model: tutor ? settings.tutorModel : settings.quickModel, ...effortOf(tutor ? settings.tutorEffort : settings.quickEffort) };
}

export interface TutorDeps {
  dataDir: string;
  repo: Repo;
  claude: ProviderService;
  antigravity?: Antigravity;
  env: Promise<Env>;
  secrets?: SecretStore;
  openExternal?: (url: string) => Promise<void>;
  emit: (event: ServerEvent) => void;
  /** A turn is running or waiting: the agent can't be changed or signed out under it. */
  busy: () => boolean;
  /** Granted only on the host app, never for paired browsers. */
  desktopAccess?: boolean;
  onProviderSwitch?: () => void;
  onAntigravitySignOut?: () => void;
}

/** The agent behind the tutor: which one, with which model, how it's reached and signed in. */
export class Tutor implements TurnRunner {
  private readonly connection: Connection;
  private readonly antigravity: { agent: Antigravity; service: ProviderService; auth: AntigravityAuth } | null;
  private antigravityStatus: ProviderStatus | null = null;

  constructor(private readonly deps: TutorDeps) {
    this.connection = new Connection(deps.dataDir, deps.repo, deps.claude, deps.env, deps.secrets);
    const agent = deps.antigravity;
    this.antigravity = agent ? { agent, service: agent.service(), auth: new AntigravityAuth(agent, deps.busy, () => deps.emit({ type: "providers.changed" })) } : null;
    if (agent) agent.onChange = () => void Effect.runPromise(this.refresh());
  }

  limits(): TurnLimits {
    return this.service().limits;
  }

  run(role: Role, turn: TutorTurn): Stream.Stream<ProviderEvent, ProviderFailure> {
    return this.runWithAccess(role, turn, Boolean(this.deps.desktopAccess && !turn.noWeb));
  }

  /** Runner for an isolated paired browser: shares credentials and settings, never host Claude Code permissions. */
  clientRunner(): TurnRunner {
    return {
      limits: () => this.limits(),
      run: (role, turn) => this.runWithAccess(role, turn, false),
    };
  }

  private runWithAccess(role: Role, turn: TutorTurn, desktopAccess: boolean): Stream.Stream<ProviderEvent, ProviderFailure> {
    return Stream.unwrap(
      Effect.gen({ self: this }, function* () {
        const env = yield* this.settings().provider === "claude" ? this.connection.turnEnv() : Effect.promise(() => this.deps.env);
        // Stopped while the way to the agent was worked out.
        if (turn.shouldStart && !turn.shouldStart()) return Stream.fromEffect(Effect.interrupt);
        return this.service().runTurn({ ...turn, desktopAccess, ...turnModel(this.settings(), role), env });
      }),
    );
  }

  settings(): Settings {
    const saved = this.deps.repo.savedSettings() as Partial<Settings>;
    const thinking = (level: unknown, otherwise: ThoughtLevel) => ThoughtLevel.safeParse(level).data ?? otherwise;
    return {
      provider: saved.provider === "antigravity" && this.antigravity ? "antigravity" : "claude",
      antigravityTutorModel: saved.antigravityTutorModel ?? null,
      antigravityQuickModel: saved.antigravityQuickModel ?? null,
      antigravityTutorThinking: thinking(saved.antigravityTutorThinking, DEFAULTS.antigravityTutorThinking),
      antigravityQuickThinking: thinking(saved.antigravityQuickThinking, DEFAULTS.antigravityQuickThinking),
      tutorModel: saved.tutorModel ?? DEFAULTS.tutorModel,
      tutorEffort: saved.tutorEffort ?? DEFAULTS.tutorEffort,
      quickModel: saved.quickModel ?? DEFAULTS.quickModel,
      quickEffort: saved.quickEffort ?? DEFAULTS.quickEffort,
      ...this.connection.settings(),
      ...this.deps.repo.studyDefaults(),
    };
  }

  async saveSettings({ claudeConnection, claudeProxyUrl, claudeProxyToken, ...rest }: RpcInput<"settings.save">): Promise<Settings> {
    const { repo, busy } = this.deps;
    const current = this.settings();
    const nextProvider = rest.provider ?? current.provider;
    const nextMode = claudeConnection ?? current.claudeConnection;
    const verifyModel = nextProvider === "claude" && nextMode !== "account" ? (rest.tutorModel ?? current.tutorModel) : undefined;
    const { commit: saveConnection, verified } = await this.connection.prepare({ claudeConnection, claudeProxyUrl, claudeProxyToken }, verifyModel);
    // After the await above, so nothing starts in between.
    const switching = rest.provider !== undefined && rest.provider !== this.settings().provider;
    if (rest.provider === "antigravity") this.auth();
    if (switching && busy()) throw new Error("Wait for the tutor to finish, or stop it, then switch.");
    if (switching && this.antigravity && this.antigravity.auth.state !== "idle") throw new Error(SIGN_IN_BUSY_MESSAGE);
    transaction(repo.db, () => {
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) repo.saveSetting(k, v);
      if (switching) repo.clearProviderSessions();
      saveConnection();
    });
    if (switching) this.deps.onProviderSwitch?.();
    if (switching || claudeConnection !== undefined || claudeProxyUrl !== undefined || claudeProxyToken !== undefined) {
      await Effect.runPromise(this.refresh(verified));
    }
    return this.settings();
  }

  testProxy(): Promise<{ model: string }> {
    return this.connection.testProxy(this.settings().tutorModel);
  }

  statuses(): ProviderStatus[] {
    const antigravity = this.antigravity && this.antigravityStatus && { ...this.antigravityStatus, signIn: this.antigravity.auth.state };
    return [this.connection.status, antigravity].filter((s) => s !== null);
  }

  refresh(verified = false): Effect.Effect<ProviderStatus[]> {
    return Effect.gen({ self: this }, function* () {
      yield* this.connection.refresh({ verified, active: this.settings().provider === "claude" });
      if (this.antigravity) this.antigravityStatus = yield* this.antigravity.agent.detect(yield* Effect.promise(() => this.deps.env));
      this.deps.emit({ type: "providers.changed" });
      return this.statuses();
    });
  }

  async signIn(): Promise<{ url: string }> {
    const { openExternal, env } = this.deps;
    const auth = this.idleAuth();
    if (!openExternal) throw new Error("Opening links isn't available here.");
    return auth.signIn(await env, openExternal);
  }

  async submitSignInCode(code: string): Promise<void> {
    await this.auth().submitCode(await this.deps.env, code);
  }

  cancelSignIn(): void {
    this.auth().cancel();
  }

  async checkSignIn(): Promise<void> {
    await this.idleAuth().check(await this.deps.env);
  }

  async signOut(): Promise<void> {
    await this.idleAuth().signOut();
    if (this.settings().provider === "antigravity") {
      this.deps.repo.clearProviderSessions();
      this.deps.onAntigravitySignOut?.();
    }
  }

  close(): void {
    this.connection.clear();
    this.antigravity?.auth.cancel();
  }

  private service(): ProviderService {
    return this.settings().provider === "antigravity" ? this.antigravity!.service : this.deps.claude;
  }

  private auth(): AntigravityAuth {
    if (!this.antigravity) throw new Error("Antigravity isn't available in this build.");
    return this.antigravity.auth;
  }

  private idleAuth(): AntigravityAuth {
    const auth = this.auth();
    if (this.deps.busy() && auth.state === "idle") throw new Error(ANTIGRAVITY_BUSY_MESSAGE);
    return auth;
  }
}
