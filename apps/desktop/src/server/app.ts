import { mkdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  RpcInputs,
  type ProviderStatus,
  type RpcInput,
  type RpcMethod,
  type RpcOutputs,
  type ServerEvent,
  type Settings,
  ThoughtLevel,
} from "@lati/contracts";
import { firstSchedule } from "@lati/learning-core";
import { ANTIGRAVITY_BUSY_MESSAGE, type Antigravity, AntigravityAuth, Provider, type ProviderService, SIGN_IN_BUSY_MESSAGE } from "@lati/providers";
import { Context, Effect, Layer, Option, Schedule, type Scope, Schema } from "effect";
import { openDb, transaction } from "./db.ts";
import { Engine, type Timing } from "./engine.ts";
import { importLearnHarness } from "./import-learnharness.ts";
import { Prompts } from "./prompts.ts";
import { isTreeGoal, Repo } from "./repo.ts";
import { planDelete, runDelete } from "./graph-delete.ts";
import { chatView, claimDetail, goalView, graphView, topicClaimIds } from "./views.ts";

export const DEFAULT_SETTINGS: Settings = {
  provider: "claude",
  antigravityTutorModel: null,
  antigravityQuickModel: null,
  antigravityTutorThinking: "auto",
  antigravityQuickThinking: "low",
  tutorModel: "claude-sonnet-5-5",
  tutorEffort: "auto",
  quickModel: "claude-haiku-5-5",
  quickEffort: "low",
  claudeConnection: "auto",
  claudeProxyUrl: null,
  claudeProxyTokenSet: false,
};

/** Settings row holding the proxy token, encrypted by the host (the macOS Keychain). Never sent to the renderer. */
const PROXY_TOKEN_KEY = "claudeProxyTokenEnc";

export interface AppHost {
  /** Opens a folder picker; null when cancelled. */
  pickFolder(title: string, defaultPath: string): Promise<string | null>;
  /** Opens a save dialog; null when cancelled. */
  pickSaveFile(title: string, defaultName: string): Promise<string | null>;
  homeDir: string;
  /** Writes text to the system clipboard. Absent in tests. */
  copyText?(text: string): void;
  /** Encrypts and decrypts secrets at rest (Electron safeStorage, backed by the Keychain). Absent in tests. */
  secrets?: { encrypt(plain: string): Promise<string>; decrypt(cipher: string): Promise<string> };
  /** Opens an https link in the browser (the Antigravity sign-in). Absent in tests. */
  openExternal?(url: string): Promise<void>;
}

/** A goal's date: from today, and no later than three years out. */
function checkEndDate(endDate: string | null): void {
  if (endDate === null) return;
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  if (endDate < todayKey) throw new Error("Pick a date from today on.");
  const ceiling = new Date(today.getFullYear() + 3, today.getMonth(), today.getDate());
  if (new Date(`${endDate}T00:00:00`) > ceiling) throw new Error("Pick a date within the next three years.");
}

export interface LatiOptions {
  dataDir: string;
  /** The user's environment; resolves once the login-shell PATH is known. */
  env: Promise<Record<string, string | undefined>>;
  host: AppHost;
  emit: (event: ServerEvent) => void;
  /** Antigravity, when the app offers it. */
  antigravity?: Antigravity;
}

/**
 * The local server as a service, for the Electron main process: built once with its runtime (opening the database,
 * recovering interrupted work, detecting the provider) and closed with it (stopping turns, closing the database).
 */
export class Lati extends Context.Service<Lati, LatiApp>()("lati/desktop/Lati") {
  static layer(options: LatiOptions): Layer.Layer<Lati, never, Provider> {
    return Layer.effect(
      Lati,
      Effect.gen(function* () {
        const provider = yield* Provider;
        const server = yield* Effect.acquireRelease(
          Effect.sync(() => new LatiApp(options.dataDir, provider, options.env, options.host, options.emit, options.antigravity ? { antigravity: options.antigravity } : {})),
          (opened) => opened.close(),
        );
        yield* server.boot();
        return Lati.of(server);
      }),
    );
  }
}

/** A renderer call that couldn't be made (unknown method, bad input, Lati closing): the message is for the user. */
export class RpcError extends Schema.TaggedError<RpcError>()("RpcError", { message: Schema.String }) {}


/** The local server: one per app. The Electron main process wires it to IPC. */
export class LatiApp {
  readonly repo: Repo;
  readonly prompts: Prompts;
  readonly engine: Engine;
  private providers: ProviderStatus[] = [];
  /** Antigravity and its sign-in, when offered. */
  private readonly antigravity: Antigravity | null;
  private readonly agyAuth: AntigravityAuth | null;

  constructor(
    readonly dataDir: string,
    private readonly provider: ProviderService,
    private readonly env: Promise<Record<string, string | undefined>>,
    private readonly host: AppHost,
    private readonly emit: (event: ServerEvent) => void,
    /** Tests shorten the turn watchdogs. */
    options: { timing?: Partial<Timing>; antigravity?: Antigravity } = {},
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.repo = new Repo(openDb(path.join(dataDir, "lati.db")));
    this.prompts = new Prompts(this.repo);
    this.antigravity = options.antigravity ?? null;
    this.agyAuth = this.antigravity ? new AntigravityAuth(this.antigravity, () => this.engine.anyBusy(), () => this.emit({ type: "providers.changed" })) : null;
    if (this.antigravity) this.antigravity.onChange = () => void this.refreshProviders();
    // Turns go to the provider the settings choose, at the moment each starts.
    const antigravity = this.antigravity?.service();
    const routed: ProviderService = {
      id: provider.id,
      detect: (shellEnv, connection) => provider.detect(shellEnv, connection),
      runTurn: (input) => (antigravity && this.settings().provider === "antigravity" ? antigravity : provider).runTurn(input),
    };
    this.engine = new Engine({
      repo: this.repo,
      provider: routed,
      prompts: this.prompts,
      sessionsDir: path.join(dataDir, "sessions"),
      emit,
      env: () => this.turnEnv(),
      settings: () => this.settings(),
      ...(options.timing ? { timing: options.timing } : {}),
    });
  }

  /** Recover before the renderer can start new jobs; provider detection runs in the background. (Tests and scripts.) */
  start(): void {
    this.recoverAll();
    Effect.runFork(this.detectProviders());
  }

  /** As `start`, with detection tied to the caller's scope (the app's runtime): closing it stops a detection still running. */
  boot(): Effect.Effect<void, never, Scope.Scope> {
    return Effect.sync(() => this.recoverAll()).pipe(Effect.andThen(Effect.forkScoped(this.detectProviders())), Effect.asVoid);
  }

  private recoverAll(): void {
    this.engine.recover();
    this.repo.discardOrphanedPending();
  }

  /**
   * On quit: refuses new calls, stops running turns (they record themselves as stopped) and waits for calls still
   * running (an import, say). Closes the database only once nothing can still use it; if something is still running
   * when the wait runs out, the database is left open (SQLite is safe that way) rather than pulled from under it.
   */
  close(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      this.closing = true;
      this.agyAuth?.cancel();
      const drained = yield* Effect.promise(() => this.engine.shutdown());
      const quiet = yield* Effect.sync(() => this.inflight === 0).pipe(
        Effect.repeat({ until: (done) => done, schedule: Schedule.spaced("25 millis") }),
        Effect.timeoutOption("2 seconds"),
      );
      this.engine.close();
      if (drained && Option.isSome(quiet)) this.repo.db.close();
      else console.warn("[lati] work still running at quit: leaving the database open");
    });
  }

  /** Set by close(): new calls are refused. */
  private closing = false;
  /** Renderer calls running now. */
  private inflight = 0;

  settings(): Settings {
    const raw = this.repo.settings(DEFAULT_SETTINGS) as Settings & Record<string, unknown>;
    return {
      provider: raw.provider === "antigravity" && this.antigravity ? "antigravity" : "claude",
      antigravityTutorModel: typeof raw.antigravityTutorModel === "string" ? raw.antigravityTutorModel : null,
      antigravityQuickModel: typeof raw.antigravityQuickModel === "string" ? raw.antigravityQuickModel : null,
      antigravityTutorThinking: ThoughtLevel.safeParse(raw.antigravityTutorThinking).data ?? DEFAULT_SETTINGS.antigravityTutorThinking,
      antigravityQuickThinking: ThoughtLevel.safeParse(raw.antigravityQuickThinking).data ?? DEFAULT_SETTINGS.antigravityQuickThinking,
      tutorModel: raw.tutorModel,
      tutorEffort: raw.tutorEffort,
      quickModel: raw.quickModel,
      quickEffort: raw.quickEffort,
      claudeConnection: raw.claudeConnection,
      claudeProxyUrl: raw.claudeProxyUrl,
      claudeProxyTokenSet: typeof raw[PROXY_TOKEN_KEY] === "string",
    };
  }

  /** The configured proxy, token decrypted, or null (also when the Keychain refuses: another user, a moved database). */
  private proxyEffect(): Effect.Effect<{ url: string; token: string } | null> {
    const raw = this.repo.settings(DEFAULT_SETTINGS) as Settings & Record<string, unknown>;
    const cipher = raw[PROXY_TOKEN_KEY];
    const secrets = this.host.secrets;
    const url = raw.claudeProxyUrl;
    if (!url || typeof cipher !== "string" || !secrets) return Effect.succeed(null);
    return Effect.tryPromise(() => secrets.decrypt(cipher)).pipe(
      Effect.map((token) => ({ url, token })),
      Effect.orElseSucceed(() => null),
    );
  }

  /** The environment a turn runs with: the shell's (keys stripped), plus the proxy when that's the route. */
  private turnEnv(): Effect.Effect<Record<string, string | undefined>> {
    return Effect.gen({ self: this }, function* () {
      const env = yield* Effect.promise(() => this.env);
      const claude = this.providers.find((p) => p.id === "claude");
      const proxy = this.settings().provider === "claude" && claude?.via === "proxy" ? yield* this.proxyEffect() : null;
      return proxy ? { ...env, ANTHROPIC_BASE_URL: proxy.url.replace(/\/+$/, ""), ANTHROPIC_AUTH_TOKEN: proxy.token } : env;
    });
  }

  refreshProviders(): Promise<ProviderStatus[]> {
    return Effect.runPromise(this.detectProviders());
  }

  /** Detects the provider by the route the settings ask for, and tells the renderer. */
  private detectProviders(): Effect.Effect<ProviderStatus[]> {
    return Effect.gen({ self: this }, function* () {
      const settings = this.settings();
      const env = yield* Effect.promise(() => this.env);
      const proxy = yield* this.proxyEffect();
      const status = yield* this.provider.detect(env, { mode: settings.claudeConnection, proxy });
      const agy = this.antigravity ? yield* this.antigravity.detect(env) : null;
      this.providers = agy ? [status, agy] : [status];
      this.emit({ type: "providers.changed" });
      return this.providers;
    });
  }

  /**
   * One call from the renderer: its input checked against the method's schema, then run. Rejects with an `RpcError`
   * for a call that can't be made (unknown method, bad input), or with what the handler threw (its message is for
   * the user, its stack for the log). Refused once Lati is closing.
   */
  handle<M extends RpcMethod>(method: M, raw: unknown): Promise<RpcOutputs[M]> {
    const call = Effect.gen({ self: this }, function* () {
      if (this.closing) return yield* new RpcError({ message: "Lati is closing." });
      // Only the methods themselves: not names an object inherits (`constructor`, `toString`).
      const schema = Object.hasOwn(RpcInputs, method) ? RpcInputs[method] : undefined;
      if (!schema) return yield* new RpcError({ message: `Unknown method ${String(method)}` });
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return yield* new RpcError({ message: parsed.error.issues.map((i) => i.message).join("; ") || "Invalid input." });
      this.inflight++;
      // What a handler throws rejects the call as it is (message for the user, stack for the log).
      return yield* Effect.promise(() => this.dispatch(method, parsed.data as RpcInput<M>)).pipe(
        Effect.map((output) => output as RpcOutputs[M]),
        Effect.ensuring(Effect.sync(() => this.inflight--)),
      );
    });
    return Effect.runPromise(call);
  }

  private async dispatch(method: RpcMethod, input: unknown): Promise<unknown> {
    const repo = this.repo;
    const engine = this.engine;
    // The tutor working, or with work queued, anywhere: a delete in the map waits.
    const busy = (chatId: string) => Boolean(engine.jobState(chatId)) || engine.queued(chatId) > 0;
    switch (method) {
      case "app.bootstrap":
        return {
          providers: this.providers,
          settings: this.settings(),
          chats: repo.listChats(),
          practice: repo.practiceSummary(new Date().toISOString()),
          claimCount: repo.claimCount(),
          dataDir: this.dataDir,
        };
      case "providers.refresh":
        return this.refreshProviders();
      case "providers.signIn": {
        const auth = this.mustAgy();
        const open = this.host.openExternal;
        if (!open) throw new Error("Opening links isn't available here.");
        return await auth.signIn(await this.env, open);
      }
      case "providers.submitSignInCode": {
        await this.mustAgy().submitCode(await this.env, (input as RpcInput<"providers.submitSignInCode">).code);
        return this.refreshProviders();
      }
      case "providers.cancelSignIn":
        this.mustAgy().cancel();
        return this.refreshProviders();
      case "providers.checkSignIn": {
        await this.mustAgy().check(await this.env).finally(() => this.refreshProviders());
        return this.refreshProviders();
      }
      case "providers.signOut": {
        await this.mustAgy().signOut();
        // Every Antigravity session went with the profile: each chat starts afresh, with a recap.
        if (this.settings().provider === "antigravity") repo.clearProviderSessions();
        return this.refreshProviders();
      }
      case "chats.list":
        return repo.listChats();
      case "chats.get": {
        const { chatId } = input as RpcInput<"chats.get">;
        return chatView(repo, engine, chatId);
      }
      case "chats.createGoal":
        checkEndDate((input as RpcInput<"chats.createGoal">).endDate ?? null);
        return {
          chatId: engine.createGoal(
            (input as RpcInput<"chats.createGoal">).text,
            (input as RpcInput<"chats.createGoal">).endDate ?? null,
            (input as RpcInput<"chats.createGoal">).noDate ?? false,
          ),
        };
      case "chats.createFree":
        return { chatId: engine.createFree() };
      case "chats.createPractice":
      {
        const { claimIds, topicId, title } = input as RpcInput<"chats.createPractice">;
        return { chatId: engine.createPractice({ claimIds: topicId ? topicClaimIds(repo, topicId) : claimIds, title }) };
      }
      case "chats.send": {
        const { chatId, text, shaping } = input as RpcInput<"chats.send">;
        engine.send(chatId, text, shaping);
        return { ok: true };
      }
      case "chats.answerCard": {
        const { chatId, cardId, answer } = input as RpcInput<"chats.answerCard">;
        engine.answerCard(chatId, cardId, answer);
        return { ok: true };
      }
      case "chats.nextProblem":
        engine.nextProblem((input as RpcInput<"chats.nextProblem">).chatId);
        return { ok: true };
      case "chats.cancel":
        engine.cancel((input as RpcInput<"chats.cancel">).chatId);
        return { ok: true };
      case "chats.retry":
        engine.retry((input as RpcInput<"chats.retry">).chatId);
        return { ok: true };
      case "chats.read": {
        const { chatId } = input as RpcInput<"chats.read">;
        repo.markChatRead(chatId);
        this.emit({ type: "chats.changed" });
        return { ok: true };
      }
      case "asides.get": {
        const { chatId, cardId } = input as RpcInput<"asides.get">;
        return engine.aside(chatId, cardId);
      }
      case "asides.send": {
        const { chatId, cardId, text } = input as RpcInput<"asides.send">;
        engine.askAside(chatId, cardId, text);
        return { ok: true };
      }
      case "cards.event": {
        const { chatId, cardId, event, duringFinishing } = input as RpcInput<"cards.event">;
        return engine.cardEvent(chatId, cardId, event, duringFinishing);
      }
      case "cards.know": {
        const { chatId, cardId } = input as RpcInput<"cards.know">;
        engine.knowFromCard(chatId, cardId);
        return { ok: true };
      }
      case "cards.unknow": {
        const { chatId, cardId } = input as RpcInput<"cards.unknow">;
        engine.unknowFromCard(chatId, cardId);
        return { ok: true };
      }
      case "chats.rename": {
        const { chatId, title } = input as RpcInput<"chats.rename">;
        repo.renameChat(chatId, title);
        this.emit({ type: "chats.changed" });
        this.emit({ type: "chat.changed", chatId });
        return { ok: true };
      }
      case "chats.delete": {
        const { chatIds } = input as RpcInput<"chats.delete">;
        const ids = [...new Set(chatIds)].filter((id) => repo.chat(id));
        if (ids.length === 0) throw new Error("Chat not found.");
        // Undo running jobs' pending writes in the same breath as the delete; only once that has committed are the
        // tutors stopped and their queues dropped (a delete that fails leaves them working).
        transaction(repo.db, () => {
          for (const id of ids) {
            const running = engine.jobState(id);
            if (running) repo.discardJob(running.id, "cancelled", null);
            repo.deleteChat(id);
          }
        });
        for (const id of ids) engine.forget(id);
        await this.removeSessions(ids);
        this.emit({ type: "chats.changed" });
        this.emit({ type: "graph.changed" });
        return { ok: true };
      }
      case "goals.planAction": {
        const { goalId, claimId, action } = input as RpcInput<"goals.planAction">;
        const goal = repo.goal(goalId);
        if (!goal) throw new Error("Goal not found.");
        if (!repo.goalClaims(goalId).some((r) => r.claimId === claimId)) throw new Error("That claim isn't in this goal.");
        // A tree goal: nothing changes while a milestone's questions are being asked (they'd move the search under it),
        // or once it's closed (its done card says what was shown then).
        if (isTreeGoal(goal) && goal.stage === "measure") throw new Error("Finish or skip the questions first.");
        if (isTreeGoal(goal) && goal.stage === "done") throw new Error("This goal is closed. Keep going to change its plan.");
        // A tree goal's milestones and final task are reached only in writing, and set aside only by dropping them.
        if (isTreeGoal(goal) && (action === "know" || action === "park") && repo.goalClaims(goalId).some((r) => r.claimId === claimId && r.role === "target")) {
          throw new Error(action === "know" ? "A milestone is reached in writing: start it, and its questions show what you already hold." : "Drop a milestone from the plan instead.");
        }
        if (action === "know") {
          // "I know this" makes the claim known, so it enters Practice, which tests it later.
          transaction(repo.db, () => {
            repo.insertEvidence({ claimId, type: "self_reported", confidence: null, chatId: goal.chatId, goalId, note: "I know this", jobId: null });
            if (!repo.schedule(claimId)) {
              const first = firstSchedule(new Date());
              repo.setSchedule(claimId, first.step, first.dueAt);
            }
          });
          if (goal.stage === "teach") engine.claimRetired(goal.chatId, claimId);
        } else if (action === "unknow") {
          // Undo "I know this": remove the tap itself, and its Practice slot unless something verified it.
          transaction(repo.db, () => {
            repo.revokeSelfReports(claimId);
            repo.unscheduleIfUnverified(claimId);
            // A card's "I know this already" undone from here: an open card that went stale with it moves on.
            engine.repairOpenCard(goal.chatId);
          });
        } else {
          repo.logGoalChange(goalId, claimId, action === "park" ? "parked" : "unparked", null, true);
          // Setting aside the claim being taught retires its open card and moves on.
          if (action === "park" && goal.stage === "teach") engine.claimRetired(goal.chatId, claimId);
        }
        this.emit({ type: "chat.changed", chatId: goal.chatId });
        this.emit({ type: "graph.changed" });
        return { ok: true };
      }
      case "goals.setEndDate": {
        const { goalId, endDate } = input as RpcInput<"goals.setEndDate">;
        const goal = repo.goal(goalId);
        if (!goal) throw new Error("Goal not found.");
        checkEndDate(endDate);
        repo.updateGoal(goalId, { endDate });
        this.emit({ type: "chat.changed", chatId: goal.chatId });
        return { ok: true };
      }
      case "goals.skipMeasure":
        engine.skipMeasure((input as RpcInput<"goals.skipMeasure">).goalId);
        return { ok: true };
      case "goals.rescope": {
        const { goalId, text } = input as RpcInput<"goals.rescope">;
        engine.rescope(goalId, text);
        return { ok: true };
      }
      case "goals.startOutline": {
        const { goalId, revision, keep } = input as RpcInput<"goals.startOutline">;
        engine.startOutline(goalId, revision, keep);
        return { ok: true };
      }
      case "goals.milestone": {
        const { goalId, key, action } = input as RpcInput<"goals.milestone">;
        engine.milestoneAction(goalId, key, action);
        return { ok: true };
      }
      case "goals.startCapstone":
        engine.startCapstone((input as RpcInput<"goals.startCapstone">).goalId);
        return { ok: true };
      case "goals.addMilestones": {
        const { goalId, text } = input as RpcInput<"goals.addMilestones">;
        engine.addMilestones(goalId, text);
        return { ok: true };
      }
      case "goals.wrapUp":
        engine.wrapUp((input as RpcInput<"goals.wrapUp">).goalId);
        return { ok: true };
      case "goals.keepGoing":
        engine.keepGoing((input as RpcInput<"goals.keepGoing">).goalId);
        return { ok: true };
      case "goals.start": {
        const { goalId, endDate } = input as RpcInput<"goals.start">;
        checkEndDate(endDate);
        engine.startTeaching(goalId, endDate);
        return { ok: true };
      }
      case "graph.get":
        return graphView(repo, (input as RpcInput<"graph.get">).goalId, (input as RpcInput<"graph.get">).claimId ?? null);
      case "graph.claim":
        return claimDetail(repo, (input as RpcInput<"graph.claim">).claimId);
      case "graph.planDelete":
        return planDelete(repo, input as RpcInput<"graph.planDelete">, busy).plan;
      case "graph.delete": {
        const { token, ...target } = input as RpcInput<"graph.delete">;
        const work = planDelete(repo, target, busy);
        if (work.plan.blocked) throw new Error(work.plan.blocked);
        if (work.plan.token !== token) throw new Error("This changed since you looked. Look again before deleting.");
        const touched = transaction(repo.db, () => runDelete(repo, work));
        const gone = work.plan.chats.map((c) => c.id);
        for (const id of gone) engine.forget(id);
        // Goals that stay move on at once, before anything is awaited (a message sent meanwhile would skip them).
        engine.ideasDeleted(touched);
        await this.removeSessions(gone);
        this.emit({ type: "chats.changed" });
        this.emit({ type: "graph.changed" });
        for (const chat of repo.listChats()) this.emit({ type: "chat.changed", chatId: chat.id });
        return { ok: true };
      }
      case "graph.search":
      {
        const { query, limit = 20, exclude = [] } = input as RpcInput<"graph.search">;
        const skip = new Set(exclude);
        return repo
          .searchClaims(query, limit + skip.size)
          .filter((c) => !skip.has(c.id))
          .slice(0, limit);
      }
      case "import.learnHarness": {
        let dir = (input as RpcInput<"import.learnHarness">).path;
        if (!dir) {
          dir = await this.host.pickFolder(
            "Choose your LearnHarness data folder",
            path.join(this.host.homeDir, "Library", "Application Support", "LearnHarness", "data"),
          );
          if (!dir) return null;
        }
        const result = await Effect.runPromise(importLearnHarness(repo, dir));
        this.emit({ type: "graph.changed" });
        return result;
      }
      case "prompts.list":
        return this.prompts.list();
      case "prompts.save": {
        const { id, body } = input as RpcInput<"prompts.save">;
        return this.prompts.save(id, body);
      }
      case "prompts.reset":
        return this.prompts.reset((input as RpcInput<"prompts.reset">).id);
      case "settings.save": {
        const { claudeProxyToken, ...rest } = input as RpcInput<"settings.save">;
        // Encrypt first, then write the address and token together, so a turn never pairs a new address with an old token.
        let cipher: string | undefined;
        if (claudeProxyToken !== undefined && claudeProxyToken !== null && claudeProxyToken.trim()) {
          if (!this.host.secrets) throw new Error("Can't store the token securely on this system.");
          cipher = await this.host.secrets.encrypt(claudeProxyToken.trim());
        }
        const switching = rest.provider !== undefined && rest.provider !== this.settings().provider;
        if (rest.provider === "antigravity" && !this.antigravity) throw new Error("Antigravity isn't available in this build.");
        // Checked right before the write (after the await above), so nothing starts in between.
        if (switching && engine.anyBusy()) throw new Error("Wait for the tutor to finish, or stop it, then switch.");
        if (switching && this.agyAuth && this.agyAuth.state !== "idle") throw new Error(SIGN_IN_BUSY_MESSAGE);
        transaction(repo.db, () => {
          for (const [k, v] of Object.entries(rest)) if (v !== undefined) repo.saveSetting(k, v);
          // A session belongs to one provider: every chat starts its next turn afresh, with a recap.
          if (switching) repo.clearProviderSessions();
          if (claudeProxyToken === null) repo.deleteSetting(PROXY_TOKEN_KEY);
          else if (cipher !== undefined) repo.saveSetting(PROXY_TOKEN_KEY, cipher);
        });
        // A connection change takes effect at once: re-check which route works.
        if (switching || rest.claudeConnection !== undefined || rest.claudeProxyUrl !== undefined || claudeProxyToken !== undefined) await this.refreshProviders();
        return this.settings();
      }
      case "data.export": {
        const file = await this.host.pickSaveFile("Export Lati data", `lati-export-${new Date().toISOString().slice(0, 10)}.json`);
        if (!file) return null;
        await writeFile(file, JSON.stringify(this.exportAll(), null, 2));
        return { path: file };
      }
      case "app.copyText": {
        const { text } = input as RpcInput<"app.copyText">;
        if (!this.host.copyText) throw new Error("Copying isn't available here.");
        this.host.copyText(text);
        return { ok: true };
      }
    }
  }

  private mustAgy(): AntigravityAuth {
    if (!this.agyAuth) throw new Error("Antigravity isn't available in this build.");
    if (this.engine.anyBusy() && this.agyAuth.state === "idle") throw new Error(ANTIGRAVITY_BUSY_MESSAGE);
    return this.agyAuth;
  }

  /** The deleted chats' tutor folders. One that won't go is only clutter, and must not make the delete look failed. */
  private async removeSessions(chatIds: readonly string[]): Promise<void> {
    const sessions = path.resolve(this.dataDir, "sessions");
    await Promise.all(
      chatIds.map(async (id) => {
        const dir = path.resolve(sessions, id);
        if (path.dirname(dir) === sessions) await rm(dir, { recursive: true, force: true }).catch((e: unknown) => console.warn(`Couldn't remove ${dir}:`, e));
      }),
    );
  }

  /** Whole graph and history as one JSON file (backup before sync exists). */
  exportAll(): Record<string, unknown> {
    const tables = ["claims", "edges", "claim_sources", "claim_edits", "evidence", "schedule", "goals", "goal_claims", "goal_log", "chats", "messages", "prompts", "settings", "imports"];
    const out: Record<string, unknown> = { app: "lati", format: 1, exportedAt: new Date().toISOString() };
    for (const t of tables) out[t] = this.repo.db.prepare(`SELECT * FROM ${t} WHERE ${t === "claims" || t === "edges" || t === "evidence" || t === "claim_sources" || t === "goal_claims" || t === "goal_log" ? "job_id IS NULL" : "1"}`).all();
    // Secrets stay out of exports, even encrypted.
    out.settings = (out.settings as { id: string }[]).filter((r) => r.id !== PROXY_TOKEN_KEY);
    return out;
  }

  /** For tests and the goal view outside a chat. */
  goal(goalId: string) {
    return goalView(this.repo, goalId, (g) => this.engine.capstoneMisses(g));
  }
}
