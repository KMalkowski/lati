import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FailureClass, ProviderStatus } from "@lati/contracts";
import { Effect, Stream } from "effect";
import { activityFor } from "../activity.ts";
import { AcpFailure, type AcpSession, type AcpTurnEvent, openAcpSession, selectValues } from "../acp/session.ts";
import { bridgeServer, serveMcpEndpoint } from "../mcp-endpoint.ts";
import { Provider, type ProviderEvent, ProviderFailure, type ProviderService, type TurnInput, type TurnLimits } from "../types.ts";
import { INSTALL_MESSAGE, meetsFloor, resolveAgy, UPDATE_MESSAGE, type AgyInstall } from "./installation.ts";
import { baseline, FALLBACK_MESSAGE, outcome } from "./outcome.ts";
import { decide, latiTool, appendsSystemPrompt, isWebSearch, NO_WEB_HOOKS, SERVER, sessionMeta } from "./policy.ts";
import { acpArgs, agyEnv, isSignInLine, isSignInRequired, prepareProfile, profileDir, readState, removeSessionFiles, updateState } from "./profile.ts";

const SIGNED_OUT_MESSAGE = "Antigravity isn't signed in. Open Settings → Antigravity and sign in.";
export const SIGN_IN_BUSY_MESSAGE = "Finish or cancel the Antigravity sign-in first.";

const CLIENT_INFO = { name: "lati", title: "Lati", version: "0.1.0" };
/** A tool call with no go-ahead by then runs anyway. */
const GRANT_WAIT_MS = 5_000;

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** A call can come up twice (its update and its permission request) but grants once. */
class Grants {
  private ready = new Map<string, number>();
  private seen = new Set<string>();
  private waiters = new Map<string, (() => void)[]>();

  add(tool: string, callId: string): void {
    if (callId && this.seen.has(callId)) return;
    if (callId) this.seen.add(callId);
    const waiter = this.waiters.get(tool)?.shift();
    if (waiter) waiter();
    else this.ready.set(tool, (this.ready.get(tool) ?? 0) + 1);
  }

  take(tool: string, ms: number): Promise<boolean> {
    const count = this.ready.get(tool) ?? 0;
    if (count > 0) {
      this.ready.set(tool, count - 1);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const list = this.waiters.get(tool) ?? [];
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        const at = list.indexOf(wake);
        if (at !== -1) list.splice(at, 1);
        resolve(false);
      }, ms);
      list.push(wake);
      this.waiters.set(tool, list);
    });
  }
}

const failure = (kind: FailureClass, message: string, extra: { sessionLost?: boolean; discardText?: boolean } = {}) => new ProviderFailure({ failure: kind, message, ...extra });

// agy sends thinking only as occasional summaries, so a long think is silent for minutes.
const LIMITS: TurnLimits = { stallMs: 15 * 60_000, turnMs: 60 * 60_000, quickMs: 15 * 60_000 };

export type SignInState = "idle" | "signIn" | "check" | "signOut";

export class Antigravity {
  readonly profile: string;
  authState: () => SignInState = () => "idle";
  onChange: () => void = () => {};
  private install: AgyInstall | null = null;

  constructor(readonly dataDir: string) {
    this.profile = profileDir(dataDir);
  }

  resolve(env: Record<string, string | undefined>): Effect.Effect<AgyInstall | null> {
    return resolveAgy(env).pipe(Effect.tap((found) => Effect.sync(() => (this.install = found))));
  }

  installed(env: Record<string, string | undefined>, known: AgyInstall | null = null): Effect.Effect<AgyInstall, ProviderFailure> {
    return Effect.gen({ self: this }, function* () {
      const install = known ?? (yield* this.resolve(env));
      if (!install) return yield* failure("permission_error", INSTALL_MESSAGE);
      if (!install.compatible) return yield* failure("validation_error", UPDATE_MESSAGE);
      return install;
    });
  }

  detect(env: Record<string, string | undefined>): Effect.Effect<ProviderStatus> {
    return Effect.gen({ self: this }, function* () {
      const install = yield* this.resolve(env);
      const state = yield* Effect.promise(() => readState(this.dataDir));
      const status: ProviderStatus = {
        id: "antigravity",
        ready: install?.compatible === true && state.authenticated === true,
        name: "Antigravity",
        installed: install !== null,
        version: install?.version ?? null,
        path: install?.path ?? null,
        authenticated: state.authenticated,
        message: null,
        models: state.models,
        checkedAt: state.checkedAt,
        signIn: this.authState(),
      };
      if (!install) return { ...status, authenticated: null, message: INSTALL_MESSAGE };
      if (!install.compatible) return { ...status, message: UPDATE_MESSAGE };
      if (state.authenticated === false) return { ...status, message: "Signed out. Sign in with your Google account." };
      if (state.authenticated === null) return { ...status, message: "Not signed in yet." };
      return status;
    });
  }

  private record(authenticated: boolean, models?: { value: string; name: string }[]): Effect.Effect<void> {
    return Effect.promise(async () => {
      const before = await readState(this.dataDir);
      if (before.authenticated === authenticated && !models) return;
      await updateState(this.dataDir, (s) => ({ ...s, authenticated, ...(models ? { models, checkedAt: new Date().toISOString() } : {}) }));
      this.onChange();
    });
  }

  private toFailure(error: AcpFailure): ProviderFailure {
    switch (error.kind) {
      case "signin":
        return failure("permission_error", SIGNED_OUT_MESSAGE);
      case "sessionLost":
        return failure("transport_error", error.message, { sessionLost: true });
      case "validation":
        return failure("validation_error", error.message);
      case "request":
        return failure("provider_error", `Antigravity: ${error.message}`);
      default:
        return failure("transport_error", `Antigravity: ${error.message}`);
    }
  }

  open(options: {
    env: Record<string, string | undefined>;
    cwd: string;
    resume: string | null;
    mcpServers: unknown[];
    systemPrompt: string | null;
  }) {
    return Effect.gen({ self: this }, function* () {
      const install = yield* this.installed(options.env, this.install);
      yield* Effect.promise(() => prepareProfile(this.profile));
      const systemPrompt = options.systemPrompt;
      const session = yield* openAcpSession({
        spawn: { command: install.path, args: acpArgs(this.profile), cwd: options.cwd, env: agyEnv(options.env, this.profile) },
        clientInfo: CLIENT_INFO,
        authMethodId: "oauth-personal",
        mcpServers: options.mcpServers,
        resume: options.resume,
        checkAgent: (init) => {
          if (!meetsFloor(init.agentInfo?.version)) return UPDATE_MESSAGE;
          if (systemPrompt !== null && !appendsSystemPrompt(init)) return "This Antigravity version can't take Lati's tutor instructions. Update it (`agy update`).";
          return null;
        },
        ...(systemPrompt !== null ? { sessionMeta: sessionMeta(systemPrompt) } : {}),
        isSignInRequired,
        isSignInLine,
        // Any other error keeps the chat's session.
        isUnknownSession: (message) => /not found|unknown session|no such|does not exist|no conversation/i.test(message),
      }).pipe(
        Effect.tapError((error) => (error.kind === "signin" ? this.record(false) : Effect.void)),
        Effect.mapError((error) => this.toFailure(error)),
      );
      yield* this.record(true);
      return session;
    });
  }

  check(env: Record<string, string | undefined>): Effect.Effect<{ value: string; name: string }[], ProviderFailure> {
    return Effect.scoped(
      Effect.gen({ self: this }, function* () {
        const cwd = yield* tempDir;
        let sessionId: string | null = null;
        yield* Effect.addFinalizer(() => Effect.promise(() => removeSessionFiles(this.profile, sessionId)));
        const session = yield* this.open({ env, cwd, resume: null, mcpServers: [], systemPrompt: null }).pipe(
          Effect.mapError((e) => (e.failure === "provider_error" && /-32603|load models/i.test(e.message) ? failure("provider_error", "Signed in, but Antigravity couldn't load models. Try again later.") : e)),
        );
        sessionId = session.sessionId;
        const models = selectValues(session.configOptions().find((o) => o.id === "model")).map((m) => ({ value: m.value, name: m.name ?? m.value }));
        yield* this.record(true, models);
        return models;
      }),
    );
  }

  runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure> {
    return Stream.unwrap(
      Effect.gen({ self: this }, function* () {
        if (this.authState() !== "idle") return yield* failure("permission_error", SIGN_IN_BUSY_MESSAGE);
        yield* this.installed(input.env);
        if (input.shouldStart && !input.shouldStart()) return Stream.fromEffect(Effect.interrupt);

        const promptHash = hash(input.systemPrompt);
        const resume = input.ephemeral ? null : input.resumeSessionId;
        if (resume) {
          // agy keeps the system prompt a session was opened with: a changed one needs a fresh session.
          const state = yield* Effect.promise(() => readState(this.dataDir));
          if (state.sessions?.[resume] !== promptHash) return yield* failure("transport_error", "The tutor's instructions changed.", { sessionLost: true });
        }

        const cwd = input.ephemeral ? yield* tempDir : input.cwd;
        // agy's web search never asks, so only its own hook can turn it off.
        yield* Effect.promise(() => webHooks(cwd, input.noWeb === true));
        const tools = new Set(input.tools.map((t) => t.name));
        const grants = new Grants();
        const endpoint = input.tools.length > 0 ? yield* serveMcpEndpoint({ tools: input.tools, beforeCall: (name) => grants.take(name, GRANT_WAIT_MS).then(() => null) }) : null;

        let sessionId: string | null = null;
        // Registered before the session opens, so it runs once agy has exited.
        if (input.ephemeral) yield* Effect.addFinalizer(() => Effect.promise(() => removeSessionFiles(this.profile, sessionId)));
        const session = yield* this.open({ env: input.env, cwd, resume, mcpServers: endpoint ? [bridgeServer(SERVER, endpoint)] : [], systemPrompt: input.systemPrompt });
        sessionId = session.sessionId;
        if (!input.ephemeral && !resume) {
          const id = session.sessionId;
          yield* Effect.promise(() => updateState(this.dataDir, (s) => ({ ...s, sessions: { ...s.sessions, [id]: promptHash } })));
        }

        // Open permission requests are refused before the session's own cancel.
        const open = new Set<() => void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => [...open].forEach((cancel) => cancel())));

        yield* this.prepare(session, input);
        if (input.shouldStart && !input.shouldStart()) return Stream.fromEffect(Effect.interrupt);
        const base = baseline(this.profile, session.sessionId);

        let gathered = "";
        let thinking = false;
        const flush = (): ProviderEvent[] => {
          const text = gathered;
          gathered = "";
          return text.trim() ? [{ type: "text", text }] : [];
        };
        const barrier = (tool: string, callId: string, then?: () => void): ProviderEvent[] => [
          ...flush(),
          {
            type: "barrier",
            ack: () => {
              grants.add(tool, callId);
              then?.();
            },
          },
        ];
        const map = (event: AcpTurnEvent): Stream.Stream<ProviderEvent, ProviderFailure> => {
          if (event.type !== "thought") thinking = false;
          switch (event.type) {
            case "text-delta":
              gathered += event.text;
              return Stream.make({ type: "text-delta", text: event.text });
            case "thought":
              if (thinking) return Stream.make({ type: "heartbeat" });
              thinking = true;
              return Stream.make({ type: "activity", label: "Thinking" });
            case "permission": {
              const decision = decide(event.request, tools);
              const cancel = () => event.reply({ outcome: "cancelled" });
              if (decision.kind === "lati") {
                open.add(cancel);
                return Stream.fromIterable(
                  barrier(decision.tool, event.request.toolCall.toolCallId, () => {
                    open.delete(cancel);
                    event.reply({ outcome: "selected", optionId: decision.optionId });
                  }),
                );
              }
              if (decision.kind === "cancel") event.reply({ outcome: "cancelled" });
              else event.reply({ outcome: "selected", optionId: decision.optionId });
              return Stream.make({ type: "heartbeat" });
            }
            case "tool": {
              if (!event.isNew) return Stream.make(event.status === "completed" || event.status === "failed" ? { type: "activity", label: "Thinking" } : { type: "heartbeat" });
              const tool = latiTool(event.title, event.rawInput, tools);
              const name = tool ?? (isWebSearch(event.kind, event.title) ? "search_web" : event.title.replace(/^(?:Run|Running)\s+/, "").replace(/\?$/, ""));
              const out: ProviderEvent[] = tool ? barrier(tool, event.id) : flush();
              out.push({ type: "activity", label: activityFor(name) });
              return Stream.fromIterable(out);
            }
            case "other":
              return Stream.make({ type: "heartbeat" });
            case "stop":
              return Stream.unwrap(Effect.sync(() => this.finish(event.stopReason, session.sessionId, base, flush)));
          }
        };

        const head: ProviderEvent[] = input.ephemeral ? [] : [{ type: "session", sessionId: session.sessionId }];
        return Stream.concat(
          Stream.fromIterable(head),
          session.prompt(input.prompt).pipe(
            Stream.mapError((error) => this.toFailure(error)),
            Stream.flatMap(map),
          ),
        );
      }),
    );
  }

  private prepare(session: AcpSession, input: TurnInput): Effect.Effect<void, ProviderFailure> {
    return Effect.gen({ self: this }, function* () {
      if (session.currentMode() !== "default") yield* session.setMode("default").pipe(Effect.mapError((e) => this.toFailure(e)));
      if (input.model) {
        const option = session.configOptions().find((o) => o.id === "model");
        const offered = selectValues(option).map((m) => m.value);
        if (offered.length > 0 && !offered.includes(input.model)) return yield* failure("validation_error", "That Gemini model isn't offered to your plan any more. Pick another in Settings.");
        if (option?.currentValue !== input.model) yield* session.setConfigOption("model", input.model).pipe(Effect.mapError((e) => this.toFailure(e)));
      }
      // After the model: the levels on offer depend on it.
      if (input.effort) {
        const option = session.configOptions().find((o) => o.id === THOUGHT_LEVEL);
        const level = thoughtLevel(input.effort, selectValues(option).map((l) => l.value));
        if (level && option?.currentValue !== level) yield* session.setConfigOption(THOUGHT_LEVEL, level).pipe(Effect.mapError((e) => this.toFailure(e)));
      }
    });
  }

  private finish(stopReason: string, sessionId: string, base: number | null, flush: () => ProviderEvent[]): Stream.Stream<ProviderEvent, ProviderFailure> {
    if (stopReason === "end_turn" || stopReason === "refusal") {
      const failed = outcome(this.profile, sessionId, base, stopReason);
      if (failed) return Stream.fail(failure(failed.failure, failed.message, { discardText: true, ...(failed.sessionLost ? { sessionLost: true } : {}) }));
      return Stream.fromIterable([...flush(), { type: "done" } as const]);
    }
    if (stopReason === "cancelled") return Stream.fail(failure("transport_error", "Antigravity stopped without finishing the turn."));
    if (stopReason === "max_tokens" || stopReason === "max_turn_requests") return Stream.fail(failure("validation_error", "Antigravity hit its length limit for one turn."));
    return Stream.fail(failure("provider_error", FALLBACK_MESSAGE, { discardText: true }));
  }

  service(): ProviderService {
    return Provider.of({ limits: LIMITS, detect: (env) => this.detect(env), runTurn: (input) => this.runTurn(input) });
  }
}

const THOUGHT_LEVEL = "thought_level";
const LEVELS = ["low", "medium", "high", "xhigh"];

export function thoughtLevel(effort: NonNullable<TurnInput["effort"]>, offered: string[]): string | null {
  const wanted = LEVELS.indexOf(effort === "max" ? "xhigh" : effort);
  for (let i = wanted; i >= 0; i--) if (offered.includes(LEVELS[i]!)) return LEVELS[i]!;
  return null;
}

async function webHooks(cwd: string, noWeb: boolean): Promise<void> {
  const dir = path.join(cwd, ".agents");
  const file = path.join(dir, "hooks.json");
  if (!noWeb) {
    await rm(file, { force: true }).catch(() => {});
    return;
  }
  await mkdir(dir, { recursive: true });
  await writeFile(file, NO_WEB_HOOKS);
}

const tempDir = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(path.join(tmpdir(), "lati-agy-"))),
  (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true }).catch(() => {})),
);
