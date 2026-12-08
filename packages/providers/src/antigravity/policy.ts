import type { InitializeResult, PermissionRequest } from "../acp/session.ts";

/**
 * What the tutor may do inside agy, and its instructions. agy runs in `default` mode, where it asks before acting;
 * Lati allows only its own tools (once each, never "always"). Everything else that asks is refused: commands,
 * edits, writes. The guards are T3 Code's `isAntigravityT3McpRequest`, with Lati's server name.
 *
 * Checked on agy 1.5.17: its only built-in tools are `read_file` (sent to Lati as fs/read_text_file, and refused),
 * `write_file`, `edit_file` and `run_command` (which ask), and `search_web`, which runs without asking. There's no
 * directory listing, text search or page reading. Web search is turned off, where a turn needs that, by a
 * `PreToolUse` hook in the turn's own folder (`noWebHooks`).
 */

export const SERVER = "lati";

// Only calls naming Lati's server: before agy 1.5.8 "Running <tool>" names no server.
const LATI_TITLE = /^(?:Run|Running) mcp_lati_(?<tool>[A-Za-z0-9_]+)\??$/;
// call_mcp_tool: the one call whose rawInput names a server and a tool.
const PROXIED_TITLE = /^(?:MCP Tool|Run call_mcp_tool|Running call_mcp_tool) ?(?<tool>[A-Za-z0-9_]*)\??$/;

const COMMAND_FIELDS = ["CommandLine", "command_line", "commandLine", "command"];

const record = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);

/** The Lati tool a call names (from its title, or its proxied server/tool), if it's one of this turn's. */
export function latiTool(title: string | null | undefined, rawInput: unknown, tools: ReadonlySet<string>): string | null {
  const text = title?.trim() ?? "";
  const input = record(rawInput);
  const proxied = PROXIED_TITLE.exec(text);
  if (proxied) {
    const tool = proxied.groups?.tool || (typeof input?.ToolName === "string" ? input.ToolName : "");
    return input?.ServerName === SERVER && input.ToolName === tool && tools.has(tool) ? tool : null;
  }
  if (typeof input?.CommandLine === "string") return null;
  const tool = LATI_TITLE.exec(text)?.groups?.tool;
  return tool && tools.has(tool) ? tool : null;
}

export type Decision =
  | { kind: "lati"; tool: string; optionId: string }
  | { kind: "reject"; optionId: string }
  | { kind: "cancel" };

export function decide(request: PermissionRequest, tools: ReadonlySet<string>): Decision {
  const call = request.toolCall;
  const allowOnce = request.options.find((o) => o.kind === "allow_once")?.optionId;
  const rejectOnce = request.options.find((o) => o.kind === "reject_once")?.optionId;
  const refuse: Decision = rejectOnce ? { kind: "reject", optionId: rejectOnce } : { kind: "cancel" };
  // agy's own question to the learner: its title is model-written text, so it's never matched.
  if (call.toolCallId.startsWith("interaction_")) return { kind: "cancel" };
  const input = record(call.rawInput);
  if (input && COMMAND_FIELDS.some((field) => input[field] !== undefined)) return refuse;
  if (!allowOnce) return refuse;
  const tool = latiTool(call.title, call.rawInput, tools);
  if (tool) return { kind: "lati", tool, optionId: allowOnce };
  return refuse;
}

/** agy's system prompt extension (after T3 Code's `antigravityAppendsSystemPrompt`). */
export function appendsSystemPrompt(init: InitializeResult): boolean {
  const meta = init.agentCapabilities ? record(init.agentCapabilities["_meta"]) : undefined;
  const ext = record(meta?.antigravity);
  return record(ext?.systemPrompt)?.append === true;
}

/** `append` keeps agy's own coding-agent prompt, which describes its file, shell and browser tools: this says not to. */
export const TUTOR_LINE =
  "You are working as Lati's tutor. Use only the lati tools, and web search when it's on. Don't use file, shell or other built-in tools: they're turned off and will be refused.";

export function sessionMeta(systemPrompt: string) {
  return { antigravity: { systemPrompt: { append: `${TUTOR_LINE}\n\n${systemPrompt}` } } };
}

/** agy's web search step, as its tool updates show it: kind `search`, titled `"<query>" on Web`. */
export const isWebSearch = (kind: string | null, title: string) => kind === "search" && title.endsWith(" on Web");

/**
 * A workspace `.agents/hooks.json` that blocks `search_web` (agy's supported hook: a `PreToolUse` deny is a hard
 * block). Written into the turn's own folder, so it applies to that turn only.
 */
export const NO_WEB_HOOKS = `${JSON.stringify(
  {
    "lati-no-web": {
      PreToolUse: [
        {
          matcher: "search_web",
          hooks: [{ command: `cat >/dev/null; printf %s '{"decision":"deny","reason":"Web search is off for this answer."}'`, timeout: 5 }],
        },
      ],
    },
  },
  null,
  2,
)}\n`;
