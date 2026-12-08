import { Cause, Effect, Queue, Schema, type Scope, Stream } from "effect";
import { AcpConnection, AcpRpcError, type AcpSpawn, type IncomingMessage } from "./rpc.ts";

/**
 * One ACP agent process with one session: the generic layer, after T3 Code's `AcpSessionRuntime`, slimmed to what one
 * Lati turn needs. Nothing here is Antigravity-specific; vendor behaviour comes in through the options.
 */

export type { AcpSpawn } from "./rpc.ts";

/** Why a session couldn't start or a prompt couldn't finish. */
export class AcpFailure extends Schema.TaggedError<AcpFailure>()("AcpFailure", {
  kind: Schema.Literals(["signin", "sessionLost", "validation", "transport", "request", "timeout"]),
  message: Schema.String,
  code: Schema.optional(Schema.Number),
}) {}

export interface InitializeResult {
  protocolVersion?: number;
  agentCapabilities?: {
    sessionCapabilities?: { resume?: unknown } | null;
    auth?: { logout?: unknown } | null;
    _meta?: Record<string, unknown> | null;
  } | null;
  agentInfo?: { name?: string; version?: string } | null;
  authMethods?: { id: string }[] | null;
}

export interface SelectOption {
  value: string;
  name?: string;
}

export interface ConfigOption {
  id: string;
  name?: string;
  category?: string | null;
  type?: string;
  currentValue?: unknown;
  options?: (SelectOption | { group?: string; name?: string; options: SelectOption[] })[];
}

/** The values a select config option offers, groups flattened. */
export function selectValues(option: ConfigOption | undefined): SelectOption[] {
  if (!option?.options) return [];
  return option.options.flatMap((entry) => ("options" in entry && Array.isArray(entry.options) ? entry.options : "value" in entry ? [entry as SelectOption] : []));
}

export interface PermissionOption {
  optionId: string;
  name?: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always" | string;
}

export interface PermissionRequest {
  sessionId?: string;
  toolCall: { toolCallId: string; title?: string | null; kind?: string | null; rawInput?: unknown; status?: string | null };
  options: PermissionOption[];
}

export type PermissionOutcome = { outcome: "selected"; optionId: string } | { outcome: "cancelled" };

export type AcpTurnEvent =
  | { type: "text-delta"; text: string }
  | { type: "thought" }
  /** A tool call starting or changing. `isNew` the first time this call id is seen. */
  | { type: "tool"; id: string; title: string; kind: string | null; status: string | null; rawInput: unknown; isNew: boolean }
  /** The agent asks before acting; answer through `reply` (once). Comes out in order with the updates before it. */
  | { type: "permission"; request: PermissionRequest; reply: (outcome: PermissionOutcome) => void }
  | { type: "other" }
  /** The prompt ended; the last event of the stream. */
  | { type: "stop"; stopReason: string };

export interface AcpSessionOptions {
  spawn: AcpSpawn;
  clientInfo: { name: string; title: string; version: string };
  /** Advertise `fs.readTextFile`, so reads come to Lati (and are refused) instead of the agent's own reader. */
  clientFileReads: boolean;
  /** Sent eagerly, right after initialize. */
  authMethodId: string;
  /** ACP shape: env and headers are { name, value }[]. */
  mcpServers: unknown[];
  sessionMeta?: (init: InitializeResult) => Record<string, unknown> | undefined;
  /** Right after initialize; a message fails the start with `validation`. */
  checkAgent?: (init: InitializeResult) => string | null;
  /** Classifies agent errors that mean "sign in first". */
  isSignInRequired?: (error: AcpRpcError) => boolean;
  /** A raw stdout line that means "sign in first" (it's printed instead of answering). */
  isSignInLine?: (line: string) => boolean;
  /** An error answer to session/resume that means the session is gone. */
  isUnknownSession?: (error: AcpRpcError) => boolean;
  resume: string | null;
  onStderr?: (chunk: string) => void;
  /** Milliseconds to wait for initialize and session setup. */
  startTimeoutMs?: number;
}

export interface AcpSession {
  readonly sessionId: string;
  readonly init: InitializeResult;
  readonly agentVersion: string | null;
  currentMode(): string | null;
  configOptions(): ConfigOption[];
  setConfigOption(id: string, value: string): Effect.Effect<ConfigOption[], AcpFailure>;
  setMode(modeId: string): Effect.Effect<void, AcpFailure>;
  /** One prompt; ends after its `stop` event. Interrupting it cancels the prompt (on scope close). */
  prompt(text: string): Stream.Stream<AcpTurnEvent, AcpFailure>;
  /** ACP logout, when the agent advertises it. */
  logout(): Effect.Effect<void, AcpFailure>;
}

type Sink = (event: AcpTurnEvent) => void;

const failureOf = (error: unknown, options: Pick<AcpSessionOptions, "isSignInRequired">): AcpFailure => {
  if (error instanceof AcpRpcError) {
    if (error.kind === "signin" || options.isSignInRequired?.(error)) return new AcpFailure({ kind: "signin", message: error.message, ...(error.code !== null ? { code: error.code } : {}) });
    if (error.kind === "timeout") return new AcpFailure({ kind: "timeout", message: error.message });
    if (error.kind === "request") return new AcpFailure({ kind: "request", message: error.message, ...(error.code !== null ? { code: error.code } : {}) });
    return new AcpFailure({ kind: "transport", message: error.message });
  }
  return new AcpFailure({ kind: "transport", message: error instanceof Error ? error.message : String(error) });
};

const asRecord = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

/** Opens the agent and its session for the caller's scope. Closing the scope cancels a running prompt and ends the process. */
export const openAcpSession = Effect.fnUntraced(function* (options: AcpSessionOptions): Effect.fn.Return<AcpSession, AcpFailure, Scope.Scope> {
  const startTimeout = options.startTimeoutMs ?? 90_000;
  let sink: Sink | null = null;
  let promptRunning: Promise<unknown> | null = null;
  let sessionId: string | null = null;
  let mode: string | null = null;
  let configs: ConfigOption[] = [];
  const seenTools = new Set<string>();

  const onUpdate = (params: unknown) => {
    const update = asRecord(asRecord(params)?.update);
    if (!update) return;
    const kind = update.sessionUpdate;
    let event: AcpTurnEvent = { type: "other" };
    if (kind === "agent_message_chunk" || kind === "agent_message") {
      const content = update.content;
      const blocks = Array.isArray(content) ? content : [content];
      const text = blocks.map((b) => (asRecord(b)?.type === "text" && typeof asRecord(b)?.text === "string" ? (asRecord(b)!.text as string) : "")).join("");
      event = text ? { type: "text-delta", text } : { type: "other" };
    } else if (kind === "agent_thought_chunk" || kind === "agent_thought") {
      event = { type: "thought" };
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const isNew = id !== "" && !seenTools.has(id);
      if (id) seenTools.add(id);
      event = {
        type: "tool",
        id,
        title: typeof update.title === "string" ? update.title : "",
        kind: typeof update.kind === "string" ? update.kind : null,
        status: typeof update.status === "string" ? update.status : null,
        rawInput: update.rawInput,
        isNew,
      };
    } else if (kind === "config_option_update" && Array.isArray(update.configOptions)) {
      configs = update.configOptions as ConfigOption[];
    } else if (kind === "current_mode_update" && typeof update.currentModeId === "string") {
      mode = update.currentModeId;
    }
    sink?.(event);
  };

  const conn = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new AcpConnection(options.spawn, {
          onMessage: (message: IncomingMessage) => {
            if (message.type === "notification") {
              if (message.method === "session/update") onUpdate(message.params);
              return;
            }
            if (message.method === "session/request_permission") {
              const request = message.params as PermissionRequest;
              let answered = false;
              const reply = (outcome: PermissionOutcome) => {
                if (answered) return;
                answered = true;
                conn.respond(message.id, { outcome });
              };
              // Nothing is running to decide it: refused.
              if (!sink || !request?.toolCall) reply({ outcome: "cancelled" });
              else sink({ type: "permission", request, reply });
              return;
            }
            if (message.method === "fs/read_text_file") {
              conn.respondError(message.id, -32602, "File reading is off for the tutor.");
              return;
            }
            conn.respondError(message.id, -32601, `Method not found: ${message.method}`);
          },
          ...(options.isSignInLine ? { onForeignLine: options.isSignInLine } : {}),
          ...(options.onStderr ? { onStderr: options.onStderr } : {}),
        }),
    ),
    (connection) =>
      Effect.promise(async () => {
        // A prompt still running is cancelled first (agents drop a cancel sent before their prompt), briefly.
        if (promptRunning && sessionId && !connection.isEnded) {
          connection.notify("session/cancel", { sessionId });
          await Promise.race([promptRunning.catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
        }
        await connection.kill(500);
      }),
  );

  const call = (method: string, params: unknown, timeoutMs: number | null = startTimeout) =>
    Effect.tryPromise({ try: () => conn.request(method, params, timeoutMs), catch: (error) => failureOf(error, options) });

  const init = (yield* call("initialize", {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: options.clientFileReads, writeTextFile: false }, terminal: false },
    clientInfo: options.clientInfo,
  })) as InitializeResult;
  const problem = options.checkAgent?.(init);
  if (problem) return yield* new AcpFailure({ kind: "validation", message: problem });

  yield* call("authenticate", { methodId: options.authMethodId });

  const meta = options.sessionMeta?.(init);
  const setup = { cwd: options.spawn.cwd, mcpServers: options.mcpServers, ...(meta ? { _meta: meta } : {}) };
  let result: Record<string, unknown> | undefined;
  if (options.resume) {
    // A resumed session gets its prompt without a recap: never fall back to a blank one.
    if (!init.agentCapabilities?.sessionCapabilities?.resume) {
      return yield* new AcpFailure({ kind: "sessionLost", message: "The agent can't resume sessions." });
    }
    result = asRecord(
      yield* call("session/resume", { sessionId: options.resume, ...setup }).pipe(
        Effect.catchIf(
          (failure) => failure.kind === "request",
          (failure) =>
            Effect.fail(
              options.isUnknownSession?.(new AcpRpcError(failure.message, failure.code ?? null, "request"))
                ? new AcpFailure({ kind: "sessionLost", message: failure.message })
                : failure,
            ),
        ),
      ),
    );
    sessionId = options.resume;
  } else {
    result = asRecord(yield* call("session/new", setup));
    sessionId = typeof result?.sessionId === "string" ? result.sessionId : null;
    if (!sessionId) return yield* new AcpFailure({ kind: "transport", message: "The agent didn't return a session." });
  }
  const modes = asRecord(result?.modes);
  if (typeof modes?.currentModeId === "string") mode = modes.currentModeId;
  if (Array.isArray(result?.configOptions)) configs = result.configOptions as ConfigOption[];
  const id = sessionId;

  const session: AcpSession = {
    sessionId: id,
    init,
    agentVersion: init.agentInfo?.version ?? null,
    currentMode: () => mode,
    configOptions: () => configs,
    setConfigOption: (configId, value) =>
      call("session/set_config_option", { sessionId: id, configId, value }).pipe(
        Effect.map((r) => {
          const updated = asRecord(r)?.configOptions;
          if (Array.isArray(updated)) configs = updated as ConfigOption[];
          return configs;
        }),
      ),
    setMode: (modeId) =>
      Effect.suspend(() =>
        configs.some((c) => c.id === "mode")
          ? session.setConfigOption("mode", modeId).pipe(Effect.asVoid)
          : call("session/set_mode", { sessionId: id, modeId }).pipe(Effect.asVoid),
      ).pipe(Effect.tap(() => Effect.sync(() => (mode = modeId)))),
    logout: () => call("logout", {}).pipe(Effect.asVoid),
    prompt: (text) =>
      Stream.callback<AcpTurnEvent, AcpFailure>((queue) =>
        Effect.gen(function* () {
          sink = (event) => void Queue.offerUnsafe(queue, event);
          yield* Effect.addFinalizer(() => Effect.sync(() => (sink = null)));
          const running = conn.request("session/prompt", { sessionId: id, prompt: [{ type: "text", text }] }, null);
          promptRunning = running;
          running.then(
            (r) => {
              promptRunning = null;
              const stopReason = asRecord(r)?.stopReason;
              Queue.offerUnsafe(queue, { type: "stop", stopReason: typeof stopReason === "string" ? stopReason : "end_turn" });
              Queue.endUnsafe(queue);
            },
            (error: unknown) => {
              promptRunning = null;
              Queue.failCauseUnsafe(queue, Cause.fail(failureOf(error, options)));
            },
          );
        }),
      ),
  };
  return session;
});
