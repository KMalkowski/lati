import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createSdkMcpServer, query, tool, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FailureClass, ProviderStatus } from "@lati/contracts";
import type { ConnectionOptions, ProviderAdapter, ProviderEvent, TurnInput } from "./types.ts";

const execFileAsync = promisify(execFile);

/** Lati's MCP server name; tools appear to the model as mcp__lati__<name>. */
export const MCP_SERVER = "lati";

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

export async function findExecutable(name: string, envPath: string | undefined): Promise<string | null> {
  for (const dir of (envPath ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return null;
}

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

/** Does the proxy answer with this token? Asks for its model list, which needs a valid key. */
export async function checkProxy(proxy: { url: string; token: string }): Promise<{ ok: boolean; message: string | null }> {
  const url = `${proxy.url.replace(/\/+$/, "")}/v1/models`;
  try {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${proxy.token}`, "x-api-key": proxy.token, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) return { ok: true, message: null };
    if (res.status === 401 || res.status === 403) return { ok: false, message: `The proxy at ${proxy.url} rejected the token.` };
    return { ok: false, message: `The proxy at ${proxy.url} answered ${res.status}.` };
  } catch {
    return { ok: false, message: `Couldn't reach the proxy at ${proxy.url}.` };
  }
}

export class ClaudeAdapter implements ProviderAdapter {
  readonly id = "claude" as const;
  private executable: string | null = null;

  async detect(env: Record<string, string | undefined>, connection: ConnectionOptions = { mode: "account", proxy: null }): Promise<ProviderStatus> {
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
    const bin = await findExecutable("claude", env.PATH);
    this.executable = bin;
    if (!bin) {
      return { ...base, message: "Install Claude Code, then run `claude` once to sign in." };
    }
    const status: ProviderStatus = { ...base, installed: true, path: bin };
    try {
      const { stdout } = await execFileAsync(bin, ["--version"], { env, timeout: 15_000 });
      status.version = stdout.trim().split(/\s+/)[0] ?? null;
    } catch {
      status.message = "Claude Code is installed but didn't answer `claude --version`.";
      return status;
    }

    const account = connection.mode === "proxy" ? null : await this.checkAccount(bin, env);
    if (account?.ok) return { ...status, authenticated: true, via: "account" };
    const proxy = connection.mode === "account" ? null : connection.proxy ? await checkProxy(connection.proxy) : null;
    if (proxy?.ok) return { ...status, authenticated: true, via: "proxy", proxyUrl: connection.proxy!.url };

    // Nothing confirmed. Proxy only: say what's wrong with it.
    if (connection.mode === "proxy") {
      return { ...status, authenticated: false, message: proxy?.message ?? "Add your proxy's address and token below." };
    }
    // An older CLI that can't report its login, and no working proxy to prefer: let the first turn tell.
    if (account?.ok === null && !proxy) return { ...status, authenticated: null, via: "account" };
    const why = [account?.message, proxy?.message].filter((m): m is string => Boolean(m));
    return { ...status, authenticated: false, message: why.join(" ") || null };
  }

  /** Is Claude Code signed in with a Claude plan? null when the CLI can't say (older versions). */
  private async checkAccount(bin: string, env: Record<string, string | undefined>): Promise<{ ok: boolean | null; message: string | null }> {
    try {
      const { stdout } = await execFileAsync(bin, ["auth", "status"], { env, timeout: 15_000 });
      const parsed = JSON.parse(stdout) as { loggedIn?: unknown; authMethod?: unknown };
      // A Claude plan (claude.ai login). A Console/API-key login would bill per token.
      const planLogin = typeof parsed.authMethod !== "string" || /oauth|claude/i.test(parsed.authMethod);
      if (parsed.loggedIn !== true) return { ok: false, message: "Claude Code isn't signed in: run `claude` in a terminal and sign in with your Claude plan." };
      if (!planLogin) return { ok: false, message: "Claude Code is signed in with a Console (API) account. Run `claude`, then /login, and choose your Claude subscription." };
      return { ok: true, message: null };
    } catch {
      // Older CLIs have no `auth status`; the first turn will tell.
      return { ok: null, message: null };
    }
  }

  async *runTurn(input: TurnInput): AsyncIterable<ProviderEvent> {
    const executable = this.executable ?? (await findExecutable("claude", input.env.PATH));
    if (!executable) {
      yield { type: "error", failure: "permission_error", message: "Claude Code isn't installed." };
      return;
    }

    if (input.signal.aborted) return;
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

    const abortController = new AbortController();
    const onAbort = () => abortController.abort();
    input.signal.addEventListener("abort", onAbort, { once: true });
    if (input.signal.aborted) abortController.abort();

    const stream = query({
      prompt: input.prompt,
      options: {
        cwd: input.cwd,
        model: input.model,
        ...(input.resumeSessionId ? { resume: input.resumeSessionId } : {}),
        systemPrompt: input.systemPrompt,
        tools: BUILT_IN_TOOLS,
        allowedTools: [...BUILT_IN_TOOLS, `mcp__${MCP_SERVER}`],
        disallowedTools: DISALLOWED_TOOLS,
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
    });

    // Lati adds these only when the user chose their proxy (startup strips any the shell had).
    const viaProxy = Boolean(input.env.ANTHROPIC_BASE_URL && input.env.ANTHROPIC_AUTH_TOKEN);
    let sawResult = false;
    try {
      for await (const message of stream as AsyncIterable<SDKMessage>) {
        const events = this.translate(message, viaProxy);
        if (events.length === 0) events.push({ type: "heartbeat" });
        for (const event of events) {
          if (event.type === "done" || event.type === "error") sawResult = true;
          yield event;
        }
      }
      if (!sawResult && !input.signal.aborted) {
        yield { type: "error", failure: "transport_error", message: "Claude Code stopped without finishing the turn." };
      }
    } catch (error) {
      if (input.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      yield {
        type: "error",
        failure: "transport_error",
        message,
        ...(RESUME_LOST.test(message) ? { sessionLost: true } : {}),
      };
    } finally {
      input.signal.removeEventListener("abort", onAbort);
      // Make sure the CLI subprocess is closed however the loop ended.
      if (!abortController.signal.aborted) abortController.abort();
    }
  }

  private translate(message: SDKMessage, viaProxy: boolean): ProviderEvent[] {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          // "none" means a claude.ai plan login; anything else is a key. Keys are only allowed when Lati itself
          // pointed Claude Code at the user's proxy (the shell's own keys and endpoints are stripped at startup).
          if (message.apiKeySource && message.apiKeySource !== "none" && !viaProxy) {
            return [
              {
                type: "error",
                failure: "permission_error",
                message: "Claude Code is using an API key, not your Claude plan. Run `claude`, then /login, and choose your Claude subscription.",
              },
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
          return [{ type: "error", failure: classify(message.error), message: describeError(message.error) }];
        }
        const out: ProviderEvent[] = [];
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) out.push({ type: "text", text: block.text });
          if (block.type === "tool_use" || block.type === "server_tool_use") {
            out.push({ type: "tool-call", name: block.name });
            out.push({ type: "activity", label: activityFor(block.name) });
          }
        }
        return out;
      }
      case "rate_limit_event":
        if (message.rate_limit_info.status === "rejected") {
          const reset = message.rate_limit_info.resetsAt
            ? ` It resets at ${new Date(message.rate_limit_info.resetsAt * 1000).toLocaleTimeString()}.`
            : "";
          return [{ type: "activity", label: `Claude usage limit reached.${reset}` }];
        }
        return [];
      case "result":
        if (message.subtype === "success" && !message.is_error) return [{ type: "done" }];
        if (message.subtype === "success") {
          return [{ type: "error", failure: "provider_error", message: message.result || "Claude Code reported an error." }];
        }
        {
          const text = message.errors.join("\n") || message.subtype;
          return [
            {
              type: "error",
              failure: message.subtype === "error_max_turns" ? "validation_error" : "provider_error",
              message: text,
              ...(RESUME_LOST.test(text) ? { sessionLost: true } : {}),
            },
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
