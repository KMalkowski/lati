import type { InitializeResult, PermissionRequest } from "../acp/session.ts";

/**
 * What the tutor may do inside agy, and its instructions. agy runs in `default` mode, where it asks before acting;
 * Lati allows only its own tools (once each, never "always") and, when the turn allows it, web search and page
 * reading. Everything else is refused: commands, edits, file search, the browser, subagents.
 * The guards are T3 Code's `isAntigravityT3McpRequest`, with Lati's server name.
 */

export const SERVER = "lati";

// Only calls naming Lati's server: before agy 1.5.8 "Running <tool>" names no server.
const LATI_TITLE = /^(?:Run|Running) mcp_lati_(?<tool>[A-Za-z0-9_]+)\??$/;
// call_mcp_tool: the one call whose rawInput names a server and a tool.
const PROXIED_TITLE = /^(?:MCP Tool|Run call_mcp_tool|Running call_mcp_tool) ?(?<tool>[A-Za-z0-9_]*)\??$/;
// agy's own web tools, by their exact names (never by ACP kind: "search" also covers local file search).
const WEB_TITLE = /^(?:(?:Run|Running) (?:search_web|web_search|read_url_content|read_url|fetch_url|web_fetch|browse_url)\??|Web search|Searching the web|Reading (?:a )?(?:web )?page)$/;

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
  | { kind: "allow"; optionId: string }
  | { kind: "reject"; optionId: string }
  | { kind: "cancel" };

export function decide(request: PermissionRequest, tools: ReadonlySet<string>, noWeb: boolean): Decision {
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
  if (!noWeb && WEB_TITLE.test(call.title?.trim() ?? "")) return { kind: "allow", optionId: allowOnce };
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
  "You are working as Lati's tutor. Use only the lati tools, and web search or page reading when they're offered. Don't use file, shell, browser or other built-in tools: they're turned off and will be refused.";

export function sessionMeta(systemPrompt: string) {
  return { antigravity: { systemPrompt: { append: `${TUTOR_LINE}\n\n${systemPrompt}` } } };
}
