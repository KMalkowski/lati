import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createSdkMcpServer, query, tool, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FailureClass, ProviderStatus } from "@lati/contracts";
import { Effect, Layer, Stream } from "effect";
import { activityFor } from "./activity.ts";
import { checkProxy } from "./proxy.ts";
import { type ConnectionOptions, Provider, type ProviderEvent, ProviderFailure, type ProviderService, type TurnInput, type TurnLimits } from "./types.ts";

const execFileAsync = promisify(execFile);

const MCP_SERVER = "lati";

// Paired browsers and quick answers stay restricted; host tutor turns get full Claude Code tools.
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

export function claudePermissions(input: Pick<TurnInput, "desktopAccess" | "noWeb">): Options {
  if (input.desktopAccess && !input.noWeb) {
    return { permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true };
  }
  const tools = input.noWeb ? [] : BUILT_IN_TOOLS;
  return {
    tools,
    allowedTools: [...tools, `mcp__${MCP_SERVER}`],
    disallowedTools: input.noWeb ? [...DISALLOWED_TOOLS, ...BUILT_IN_TOOLS] : DISALLOWED_TOOLS,
    permissionMode: "dontAsk",
    // Keeps the user's CLAUDE.md, hooks and MCP servers out of restricted turns.
    settingSources: [],
    strictMcpConfig: true,
  };
}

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

const RESUME_LOST = /no conversation found with session id/i;

const run = (bin: string, args: string[], env: Record<string, string | undefined>) =>
  Effect.tryPromise((signal) => execFileAsync(bin, args, { env, timeout: 15_000, signal })).pipe(
    Effect.map(({ stdout }) => stdout),
    Effect.orElseSucceed(() => null),
  );

const checkAccount = Effect.fnUntraced(function* (bin: string, env: Record<string, string | undefined>) {
  const stdout = yield* run(bin, ["auth", "status"], env);
  // Older CLIs have no `auth status`: the first turn will tell.
  if (stdout === null) return { ok: null, message: null };
  const parsed = yield* Effect.try(() => JSON.parse(stdout) as { loggedIn?: unknown; authMethod?: unknown }).pipe(Effect.orElseSucceed(() => null));
  if (!parsed) return { ok: null, message: null };
  // A Console or API-key login would bill per token.
  const planLogin = typeof parsed.authMethod !== "string" || /oauth|claude/i.test(parsed.authMethod);
  if (parsed.loggedIn !== true) return { ok: false, message: "Claude Code isn't signed in: run `claude` in a terminal and sign in with your Claude plan." };
  if (!planLogin) return { ok: false, message: "Claude Code is signed in with a Console (API) account. Run `claude`, then /login, and choose your Claude subscription." };
  return { ok: true as boolean | null, message: null as string | null };
});

const detect = Effect.fn("Claude.detect")(function* (env: Record<string, string | undefined>, connection: ConnectionOptions) {
  const base: Omit<ProviderStatus, "ready"> = {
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
  const status: Omit<ProviderStatus, "ready"> = { ...base, installed: true, path: bin };
  const version = yield* run(bin, ["--version"], env);
  if (version === null) return { ...status, message: "Claude Code is installed but didn't answer `claude --version`." };
  status.version = version.trim().split(/\s+/)[0] ?? null;

  const account = connection.mode === "proxy" ? null : yield* checkAccount(bin, env);
  if (account?.ok) return { ...status, authenticated: true, via: "account" as const };
  const proxy = connection.mode === "account" || !connection.proxy ? null : connection.verified ? { ok: true, message: null } : yield* checkProxy(connection.proxy);
  if (proxy?.ok) return { ...status, message: proxy.message, authenticated: proxy.unverified ? null : true, via: "proxy" as const, proxyUrl: connection.proxy!.url };

  if (connection.mode === "proxy") return { ...status, authenticated: false, message: proxy?.message ?? "Add your proxy's address and token below." };
  if (account?.ok === null && !proxy) return { ...status, authenticated: null, via: "account" as const };
  const why = [account?.message, proxy?.message].filter((m): m is string => Boolean(m));
  return { ...status, authenticated: false, message: why.join(" ") || null };
});

export class ClaudeAdapter {
  readonly limits: TurnLimits = { stallMs: 3 * 60_000, turnMs: 20 * 60_000, quickMs: 3 * 60_000 };
  private executable: string | null = null;

  detect(env: Record<string, string | undefined>, connection: ConnectionOptions = { mode: "account", proxy: null }): Effect.Effect<ProviderStatus> {
    return detect(env, connection).pipe(
      Effect.tap((status) => Effect.sync(() => (this.executable = status.path))),
      // Older CLIs and unverified proxies have authenticated: null; an unverified proxy still carries a hint message.
      Effect.map((status) => ({ ...status, ready: status.installed && status.authenticated !== false && (status.via === "proxy" || !status.message) })),
    );
  }

  runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure> {
    return Stream.unwrap(
      Effect.gen({ self: this }, function* () {
        const executable = this.executable ?? (yield* findExecutable("claude", input.env.PATH));
        if (!executable) return yield* new ProviderFailure({ failure: "permission_error", message: "Claude Code isn't installed." });
        const server = createSdkMcpServer({
          name: MCP_SERVER,
          version: "0.1.0",
          // Keeps Lati's tools in the prompt, never behind tool search.
          alwaysLoad: true,
          tools: input.tools.map((t) =>
            tool(t.name, t.description, t.shape, async (args) => {
              const result = await t.handler(args);
              return { content: [{ type: "text", text: result.text }], isError: result.isError === true };
            }),
          ),
        });
        // The lookup above can outlast a Stop.
        if (input.shouldStart && !input.shouldStart()) return Stream.fromEffect(Effect.interrupt);
        const abortController = new AbortController();
        // Claude Code gets up to 3 seconds to exit, so the next step never starts beside it.
        const messages = yield* Effect.acquireRelease(
          Effect.sync(() =>
            query({
              prompt: input.prompt,
              options: {
                cwd: input.cwd,
                ...(input.model ? { model: input.model } : {}),
                ...(input.effort ? { effort: input.effort } : {}),
                ...(input.resumeSessionId ? { resume: input.resumeSessionId } : {}),
                systemPrompt: input.systemPrompt,
                ...claudePermissions(input),
                mcpServers: { [MCP_SERVER]: server },
                includePartialMessages: true,
                pathToClaudeCodeExecutable: executable,
                abortController,
                env: {
                  ...input.env,
                  CLAUDE_AGENT_SDK_CLIENT_APP: "lati/0.1.0",
                  // On resume, MCP connects before the first request, so the tools are there.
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
        // Set by Lati when the user chose their proxy.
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

  private translate(message: SDKMessage, viaProxy: boolean): (ProviderEvent | ProviderFailure)[] {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          // "none" is a plan login; a key Lati didn't set would bill per token.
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
          return [new ProviderFailure({ failure: classify(message.error), message: describeError(message.error, viaProxy) })];
        }
        const out: (ProviderEvent | ProviderFailure)[] = [];
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) out.push({ type: "text", text: block.text });
          if (block.type === "tool_use" || block.type === "server_tool_use") out.push({ type: "activity", label: activityFor(block.name) });
        }
        return out;
      }
      case "user": {
        if (message.parent_tool_use_id) return [];
        const content = message.message.content;
        return Array.isArray(content) && content.some((block) => block.type === "tool_result") ? [{ type: "activity", label: "Thinking" }] : [];
      }
      case "rate_limit_event":
        if (message.rate_limit_info.status === "rejected") {
          const reset = message.rate_limit_info.resetsAt
            ? ` It resets at ${new Date(message.rate_limit_info.resetsAt * 1000).toLocaleTimeString()}.`
            : "";
          return [{ type: "activity", label: `Claude usage limit reached.${reset}`, urgent: true }];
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

function describeError(error: string, viaProxy: boolean): string {
  if (viaProxy) {
    if (error === "authentication_failed") return "The proxy rejected your token. Check it in Settings.";
    if (error === "model_not_found") return "The proxy does not offer this model. Pick another in Settings.";
    if (error === "billing_error") return "The proxy reported a billing problem.";
  }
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

export function claudeProvider(): ProviderService {
  const adapter = new ClaudeAdapter();
  return Provider.of({ limits: adapter.limits, detect: (env, connection) => adapter.detect(env, connection), runTurn: (input) => adapter.runTurn(input) });
}

export const ClaudeProvider = { layer: Layer.sync(Provider, claudeProvider) };
