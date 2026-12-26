import { asRecord, type InitializeResult, type PermissionRequest } from "../acp/session.ts";

export const SERVER = "lati";

const LATI_TITLE = /^(?:Run|Running) mcp_lati_(?<tool>[A-Za-z0-9_]+)\??$/;
// call_mcp_tool is the one call whose rawInput names a server and a tool.
const PROXIED_TITLE = /^(?:MCP Tool|Run call_mcp_tool|Running call_mcp_tool) ?(?<tool>[A-Za-z0-9_]*)\??$/;

const COMMAND_FIELDS = ["CommandLine", "command_line", "commandLine", "command"];

export function latiTool(title: string | null | undefined, rawInput: unknown, tools: ReadonlySet<string>): string | null {
  const text = title?.trim() ?? "";
  const input = asRecord(rawInput);
  const proxied = PROXIED_TITLE.exec(text);
  if (proxied) {
    const tool = proxied.groups?.tool || (typeof input?.ToolName === "string" ? input.ToolName : "");
    return input?.ServerName === SERVER && input.ToolName === tool && tools.has(tool) ? tool : null;
  }
  if (typeof input?.CommandLine === "string") return null;
  const tool = LATI_TITLE.exec(text)?.groups?.tool;
  return tool && tools.has(tool) ? tool : null;
}

type Decision =
  | { kind: "lati"; tool: string; optionId: string }
  | { kind: "reject"; optionId: string }
  | { kind: "cancel" };

/** agy's default mode asks before acting: only Lati's own tools are allowed, once each, never "always". */
export function decide(request: PermissionRequest, tools: ReadonlySet<string>): Decision {
  const call = request.toolCall;
  const allowOnce = request.options.find((o) => o.kind === "allow_once")?.optionId;
  const rejectOnce = request.options.find((o) => o.kind === "reject_once")?.optionId;
  const refuse: Decision = rejectOnce ? { kind: "reject", optionId: rejectOnce } : { kind: "cancel" };
  // agy's own question to the learner: its title is model-written, so it's never matched.
  if (call.toolCallId.startsWith("interaction_")) return { kind: "cancel" };
  const input = asRecord(call.rawInput);
  // A command is refused even under a Lati tool's title.
  if (input && COMMAND_FIELDS.some((field) => input[field] !== undefined)) return refuse;
  if (!allowOnce) return refuse;
  const tool = latiTool(call.title, call.rawInput, tools);
  if (tool) return { kind: "lati", tool, optionId: allowOnce };
  return refuse;
}

export function appendsSystemPrompt(init: InitializeResult): boolean {
  const meta = init.agentCapabilities ? asRecord(init.agentCapabilities["_meta"]) : undefined;
  const ext = asRecord(meta?.antigravity);
  return asRecord(ext?.systemPrompt)?.append === true;
}

/** `append` keeps agy's own coding-agent prompt, which offers file and shell tools. */
const TUTOR_LINE =
  "You are working as Lati's tutor. Use only the lati tools, and web search when it's on. Don't use file, shell or other built-in tools: they're turned off and will be refused.";

export function sessionMeta(systemPrompt: string) {
  return { antigravity: { systemPrompt: { append: `${TUTOR_LINE}\n\n${systemPrompt}` } } };
}

export const isWebSearch = (kind: string | null, title: string) => kind === "search" && title.endsWith(" on Web");

/** agy treats a `PreToolUse` deny as a hard block. */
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
