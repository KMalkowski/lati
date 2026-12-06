import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createSdkMcpServer, query, tool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FailureClass, ProviderStatus } from "@lati/contracts";
import { Effect, Layer, Option, Stream } from "effect";
import { type ConnectionOptions, Provider, type ProviderEvent, ProviderFailure, type ProviderService, type TurnInput } from "./types.ts";

const execFileAsync = promisify(execFile);

/** Lati's MCP server name; tools appear to the model as mcp__lati__<name>. */
export const MCP_SERVER = "lati";

/** The start of the activity shown while Claude is held at its usage limit. */
export const USAGE_LIMIT = "Claude usage limit reached.";

/**
 * Built-in Claude Code tools the Tutor may use. Everything else (Bash, Edit,
 * Write, Read, Glob, Grep, Task, …) is left out of the base set and also
 * explicitly disallowed, so the agent can't touch files or run commands.
 */
const BUILT_IN_TOOLS = ["WebSearch", "WebFetch"];
const DISALLOWED_TOOLS = [
  "Bash",
  "BashOutput",
  "KillShell",
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
  "Read",
  "Glob",
  "Grep",
  "Task",
  "Agent",
  "TodoWrite",
  "Skill",
  "SlashCommand",
  "ExitPlanMode",
  "AskUserQuestion",
];

/** The first executable called `name` on `envPath`, or null. */
export const findExecutable = Effect.fnUntraced(function* (name: string, envPath: string | undefined) {
  for (const dir of (envPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    const ok = yield* Effect.promise(() => access(candidate, constants.X_OK).then(() => true, () => false));
    if (ok) return candidate;
  }
  return null;
});

function classify(error: string | undefined): FailureClass {
  switch (error) {
    case "rate_limit":
    case "billing_error":
      return "usage_limit";
    case "authentication_failed":
    case "oauth_org_not_allowed":
    case "account_on_hold":
    case "verification_required":
      return "permission_error";
    case "invalid_request":
    case "model_not_found":
      return "validation_error";
    case "server_error":
    case "overloaded":
      return "provider_error";
    default:
      return "unknown";
  }
}

/** Claude Code's answer to a --resume whose session is gone. */
const RESUME_LOST = /no conversation found with session id/i;

/** Runs a command, giving its stdout, or null if it failed or took longer than 15s. Interrupting it kills the command. */
const run = (bin: string, args: string[], env: Record<string, string | undefined>) =>
  Effect.tryPromise((signal) => execFileAsync(bin, args, { env, timeout: 15_000, signal })).pipe(
    Effect.map(({ stdout }) => stdout),
    Effect.orElseSucceed(() => null),
  );

/** Does the proxy answer with this token? Asks for its model list, which needs a valid key. */
export const checkProxy = Effect.fn("checkProxy")(function* (proxy: { url: string; token: string }) {
  const url = `${proxy.url.replace(/\/+$/, "")}/v1/models`;
  const res = yield* Effect.tryPromise((signal) =>
    fetch(url, { headers: { authorization: `Bearer ${proxy.token}`, "x-api-key": proxy.token, "anthropic-version": "2023-06-01" }, signal }),
  ).pipe(Effect.timeoutOption("8 seconds"), Effect.orElseSucceed(() => Option.none<Response>()));
  if (Option.isNone(res)) return { ok: false, message: `Couldn't reach the proxy at ${proxy.url}.` };
  // Only the status matters: the body (which a proxy might stall on) is let go.
  void res.value.body?.cancel().catch(() => {});
  if (res.value.ok) return { ok: true, message: null };
  if (res.value.status === 401 || res.value.status === 403) return { ok: false, message: `The proxy at ${proxy.url} rejected the token.` };
  return { ok: false, message: `The proxy at ${proxy.url} answered ${res.value.status}.` };
});

/** Is Claude Code signed in with a Claude plan? `ok` null when the CLI can't say (older versions). */
const checkAccount = Effect.fnUntraced(function* (bin: string, env: Record<string, string | undefined>) {
  const stdout = yield* run(bin, ["auth", "status"], env);
  // Older CLIs have no `auth status`; the first turn will tell.
  if (stdout === null) return { ok: null, message: null };
  const parsed = yield* Effect.try(() => JSON.parse(stdout) as { loggedIn?: unknown; authMethod?: unknown }).pipe(Effect.orElseSucceed(() => null));
  if (!parsed) return { ok: null, message: null };
  // A Claude plan (claude.ai login). A Console/API-key login would bill per token.
  const planLogin = typeof parsed.authMethod !== "string" || /oauth|claude/i.test(parsed.authMethod);
  if (parsed.loggedIn !== true) return { ok: false, message: "Claude Code isn't signed in: run `claude` in a terminal and sign in with your Claude plan." };
  if (!planLogin) return { ok: false, message: "Claude Code is signed in with a Console (API) account. Run `claude`, then /login, and choose your Claude subscription." };
  return { ok: true as boolean | null, message: null as string | null };
});

/** Installed, signed in, and by which route (account first, then the proxy, as the settings allow). */
const detect = Effect.fn("Claude.detect")(function* (env: Record<string, string | undefined>, connection: ConnectionOptions) {
  const base: ProviderStatus = {
    id: "claude",
    name: "Claude Code",
    installed: false,
    version: null,
    path: null,
    authenticated: null,
    message: null,
    via: null,
    proxyUrl: null,
  };
  const bin = yield* findExecutable("claude", env.PATH);
  if (!bin) return { ...base, message: "Install Claude Code, then run `claude` once to sign in." };
  const status: ProviderStatus = { ...base, installed: true, path: bin };
  const version = yield* run(bin, ["--version"], env);
  if (version === null) return { ...status, message: "Claude Code is installed but didn't answer `claude --version`." };
  status.version = version.trim().split(/\s+/)[0] ?? null;

  const account = connection.mode === "proxy" ? null : yield* checkAccount(bin, env);
  if (account?.ok) return { ...status, authenticated: true, via: "account" as const };
  const proxy = connection.mode === "account" || !connection.proxy ? null : yield* checkProxy(connection.proxy);
  if (proxy?.ok) return { ...status, authenticated: true, via: "proxy" as const, proxyUrl: connection.proxy!.url };

  // Nothing confirmed. Proxy only: say what's wrong with it.
  if (connection.mode === "proxy") return { ...status, authenticated: false, message: proxy?.message ?? "Add your proxy's address and token below." };
  // An older CLI that can't report its login, and no working proxy to prefer: let the first turn tell.
  if (account?.ok === null && !proxy) return { ...status, authenticated: null, via: "account" as const };
  const why = [account?.message, proxy?.message].filter((m): m is string => Boolean(m));
  return { ...status, authenticated: false, message: why.join(" ") || null };
});

/** Claude Code, driven through the Agent SDK. */
export class ClaudeAdapter {
  readonly id = "claude" as const;
  private executable: string | null = null;

  /** Remembers where Claude Code is, for the turns that follow. */
  detect(env: Record<string, string | undefined>, connection: ConnectionOptions = { mode: "account", proxy: null }): Effect.Effect<ProviderStatus> {
    return detect(env, connection).pipe(Effect.tap((status) => Effect.sync(() => (this.executable = status.path))));
  }

  /**
   * One turn as a stream of events. The SDK's abort controller is the turn's resource: however the stream ends
   * (done, failed, or interrupted by Stop), it's aborted, which closes the Claude Code process.
   */
  runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure> {
    return Stream.unwrap(
      Effect.gen({ self: this }, function* () {
        const executable = this.executable ?? (yield* findExecutable("claude", input.env.PATH));
        if (!executable) return yield* new ProviderFailure({ failure: "permission_error", message: "Claude Code isn't installed." });
        const server = createSdkMcpServer({
          name: MCP_SERVER,
          version: "0.1.0",
          // Lati's tools are always in the prompt (never behind tool search), and startup waits for them.
          alwaysLoad: true,
          tools: input.tools.map((t) =>
            tool(t.name, t.description, t.shape, async (args) => {
              const result = await t.handler(args);
              return { content: [{ type: "text", text: result.text }], isError: result.isError === true };
            }),
          ),
        });
        // The lookup above can outlast a Stop: nothing is launched for a step that was stopped meanwhile.
        if (input.shouldStart && !input.shouldStart()) return Stream.fromEffect(Effect.interrupt);
        const abortController = new AbortController();
        // The turn's resource: however the stream ends (done, failed, interrupted), the query is aborted and closed,
        // and the Claude Code process gets up to 3 seconds to exit, so the next step never starts beside it.
        const messages = yield* Effect.acquireRelease(
          Effect.sync(() =>
            query({
              prompt: input.prompt,
              options: {
                cwd: input.cwd,
                model: input.model,
                ...(input.effort ? { effort: input.effort } : {}),
                ...(input.resumeSessionId ? { resume: input.resumeSessionId } : {}),
                systemPrompt: input.systemPrompt,
                tools: input.noWeb ? [] : BUILT_IN_TOOLS,
                allowedTools: [...(input.noWeb ? [] : BUILT_IN_TOOLS), `mcp__${MCP_SERVER}`],
                disallowedTools: input.noWeb ? [...DISALLOWED_TOOLS, ...BUILT_IN_TOOLS] : DISALLOWED_TOOLS,
                permissionMode: "dontAsk",
                // Don't load the user's CLAUDE.md, hooks or MCP servers into the tutor.
                settingSources: [],
                strictMcpConfig: true,
                mcpServers: { [MCP_SERVER]: server },
                includePartialMessages: true,
                pathToClaudeCodeExecutable: executable,
                abortController,
                env: {
                  ...input.env,
                  CLAUDE_AGENT_SDK_CLIENT_APP: "lati/0.1.0",
                  // Like T3 Code: on resume, connect MCP before the first request so the tools are there.
                  ...(input.resumeSessionId ? { MCP_CONNECTION_NONBLOCKING: "0" } : {}),
                },
              },
            }),
          ),
          (q) =>
            Effect.sync(() => {
              abortController.abort();
              q.close();
            }).pipe(
              Effect.andThen(Effect.promise(() => q.return(undefined).then(() => undefined, () => undefined))),
              Effect.timeoutOption("3 seconds"),
              Effect.asVoid,
            ),
        );
        // Lati adds these only when the user chose their proxy (startup strips any the shell had).
        const viaProxy = Boolean(input.env.ANTHROPIC_BASE_URL && input.env.ANTHROPIC_AUTH_TOKEN);
        let sawResult = false;
        return Stream.fromAsyncIterable(messages as AsyncIterable<SDKMessage>, (error) => {
          const message = error instanceof Error ? error.message : String(error);
          return new ProviderFailure({ failure: "transport_error", message, ...(RESUME_LOST.test(message) ? { sessionLost: true } : {}) });
        }).pipe(
          Stream.flatMap((message) => {
            const out = this.translate(message, viaProxy);
            const failed = out.find((e): e is ProviderFailure => e instanceof ProviderFailure);
            if (failed) return Stream.fail(failed);
            const events = out as ProviderEvent[];
            if (events.some((e) => e.type === "done")) sawResult = true;
            return Stream.fromIterable(events.length === 0 ? [{ type: "heartbeat" } as const] : events);
          }),
          // The CLI ended without a result: the turn didn't finish.
          Stream.concat(
            Stream.unwrap(
              Effect.sync(() =>
                sawResult ? Stream.empty : Stream.fail(new ProviderFailure({ failure: "transport_error", message: "Claude Code stopped without finishing the turn." })),
              ),
            ),
          ),
        );
      }),
    );
  }

  /** One SDK message as events; a failure ends the turn. */
  private translate(message: SDKMessage, viaProxy: boolean): (ProviderEvent | ProviderFailure)[] {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          // "none" means a claude.ai plan login; anything else is a key. Keys are only allowed when Lati itself
          // pointed Claude Code at the user's proxy (the shell's own keys and endpoints are stripped at startup).
          if (message.apiKeySource && message.apiKeySource !== "none" && !viaProxy) {
            return [
              new ProviderFailure({
                failure: "permission_error",
                message: "Claude Code is using an API key, not your Claude plan. Run `claude`, then /login, and choose your Claude subscription.",
              }),
            ];
          }
          return [{ type: "session", sessionId: message.session_id }];
        }
        if (message.subtype === "api_retry") {
          return [
            {
              type: "retry",
              attempt: message.attempt,
              maxRetries: message.max_retries,
              message: `Retrying (${message.attempt}/${message.max_retries})`,
            },
          ];
        }
        return [];
      case "stream_event": {
        if (message.parent_tool_use_id) return [];
        const event = message.event;
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          return [{ type: "text-delta", text: event.delta.text }];
        }
        if (event.type === "content_block_start" && event.content_block.type === "thinking") {
          return [{ type: "activity", label: "Thinking" }];
        }
        return [];
      }
      case "assistant": {
        if (message.parent_tool_use_id) return [];
        if (message.error) {
          return [new ProviderFailure({ failure: classify(message.error), message: describeError(message.error) })];
        }
        const out: (ProviderEvent | ProviderFailure)[] = [];
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) out.push({ type: "text", text: block.text });
          if (block.type === "tool_use" || block.type === "server_tool_use") {
            out.push({ type: "tool-call", name: block.name });
            out.push({ type: "activity", label: activityFor(block.name) });
          }
        }
        return out;
      }
      case "user": {
        // A tool's result went back to Claude: it's thinking again, so the tool's label (say "Writing a question")
        // doesn't linger while the next request runs.
        if (message.parent_tool_use_id) return [];
        const content = message.message.content;
        return Array.isArray(content) && content.some((block) => block.type === "tool_result") ? [{ type: "activity", label: "Thinking" }] : [];
      }
      case "rate_limit_event":
        if (message.rate_limit_info.status === "rejected") {
          const reset = message.rate_limit_info.resetsAt
            ? ` It resets at ${new Date(message.rate_limit_info.resetsAt * 1000).toLocaleTimeString()}.`
            : "";
          return [{ type: "activity", label: `${USAGE_LIMIT}${reset}` }];
        }
        return [];
      case "result":
        if (message.subtype === "success" && !message.is_error) return [{ type: "done" }];
        if (message.subtype === "success") {
          return [new ProviderFailure({ failure: "provider_error", message: message.result || "Claude Code reported an error." })];
        }
        {
          const text = message.errors.join("\n") || message.subtype;
          return [
            new ProviderFailure({
              failure: message.subtype === "error_max_turns" ? "validation_error" : "provider_error",
              message: text,
              ...(RESUME_LOST.test(text) ? { sessionLost: true } : {}),
            }),
          ];
        }
      default:
        return [];
    }
  }
}

function activityFor(toolName: string): string {
  const name = toolName.replace(`mcp__${MCP_SERVER}__`, "");
  switch (name) {
    case "WebSearch":
    case "web_search":
      return "Searching the web";
    case "WebFetch":
    case "web_fetch":
      return "Reading a page";
    case "search_claims":
    case "get_claim":
      return "Reading your graph";
    case "add_draft_tree":
      return "Drafting claims";
    case "ask":
      return "Writing a question";
    case "grade":
      return "Grading";
    case "propose_premise":
      return "Finding the missing piece";
    default:
      return "Working";
  }
}

function describeError(error: string): string {
  switch (error) {
    case "rate_limit":
      return "Claude usage limit reached. Wait for it to reset, or try again later.";
    case "billing_error":
      return "Claude reported a billing problem with your plan.";
    case "authentication_failed":
      return "Claude Code isn't signed in. Run `claude` in a terminal and sign in.";
    case "overloaded":
      return "Claude is overloaded right now.";
    case "model_not_found":
      return "That Claude model isn't available on your plan. Pick another in Settings.";
    default:
      return `Claude Code error: ${error}`;
  }
}

/** The Claude Code provider, as a service implementation. */
export function claudeProvider(): ProviderService {
  const adapter = new ClaudeAdapter();
  return Provider.of({ id: adapter.id, detect: (env, connection) => adapter.detect(env, connection), runTurn: (input) => adapter.runTurn(input) });
}

/** The Claude Code provider, as a layer. */
export const ClaudeProvider = { layer: Layer.sync(Provider, claudeProvider) };
