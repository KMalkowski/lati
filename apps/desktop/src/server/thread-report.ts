import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/**
 * A plain-text account of one chat (a "thread"), for working out what went wrong in it: the goal and its plan,
 * every message and card with the learner's answer and the verdict, each tutor job with its outcome and the prompt
 * versions it ran, plan changes, the evidence the chat recorded, and the tutor's own Claude Code transcript (Lati's
 * prompts, the tutor's thinking, tool calls and tool results).
 *
 * Read-only, and it never reads the settings table (that's where the proxy token lives).
 *
 * `pnpm thread` runs this file with plain Node (type stripping only): keep it to erasable TypeScript and node: imports.
 */

type Row = Record<string, unknown>;

const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const clip = (text: string, max: number): string => (max > 0 && text.length > max ? `${text.slice(0, max)}… [${text.length - max} more chars]` : text);
const indent = (text: string, by = "    "): string => text.replace(/\n/g, `\n${by}`);
const time = (iso: unknown): string => s(iso).replace("T", " ").slice(0, 19);
/** Confidence is stored as text ("4.0"); shown as the 1–5 step it is, and flagged when it makes a right answer a guess. */
const conf = (v: unknown): string => {
  if (v === null || v === undefined || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) ? ` @${n}${n <= 2 ? " (guess)" : ""}` : ` @${s(v)}`;
};
const duration = (from: unknown, to: unknown): string => {
  const ms = Date.parse(s(to)) - Date.parse(s(from));
  if (!Number.isFinite(ms) || ms < 0) return "";
  const secs = Math.round(ms / 1000);
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
};

export interface ReportOptions {
  /** Where Claude Code keeps session transcripts (`~/.claude` unless CLAUDE_CONFIG_DIR says otherwise); null skips them. */
  claudeDir: string | null;
  /** The app's data folder: the tutor ran with `<dataDir>/sessions/<chatId>` as its working folder. */
  dataDir: string;
  /** Longest tool result, prompt or thinking block shown in full (0: no limit). */
  maxText: number;
  /** Also print the text of tutor prompts edited in Settings (it holds no secrets). */
  prompts?: boolean;
}

export function defaultClaudeDir(env: Record<string, string | undefined> = process.env): string {
  return env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude");
}

/** Reads in one snapshot, so a tutor job committing mid-report can't mix before and after. */
function snapshot<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    return fn();
  } finally {
    db.exec("COMMIT");
  }
}

/** Recent chats, newest first, with what's worth a look: failed jobs and wrong answers. */
export function listThreads(db: DatabaseSync, limit = 50): string {
  const rows = db
    .prepare(
      `SELECT c.id, c.kind, c.title, c.updated_at, g.stage,
         (SELECT COUNT(*) FROM messages m WHERE m.chat_id = c.id) AS messages,
         (SELECT COUNT(*) FROM jobs j WHERE j.chat_id = c.id AND j.status = 'failed') AS failed,
         (SELECT COUNT(*) FROM evidence e WHERE e.chat_id = c.id AND e.job_id IS NULL AND e.revoked_at IS NULL AND e.type IN ('missed', 'checked_wrong')) AS missed
       FROM chats c LEFT JOIN goals g ON g.id = c.goal_id
       ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`,
    )
    .all(limit) as Row[];
  if (rows.length === 0) return "No chats.";
  const lines = rows.map((r) => {
    const kind = r.kind === "goal" && r.stage ? `goal:${s(r.stage)}` : s(r.kind);
    const flags = [Number(r.failed) > 0 ? `${s(r.failed)} failed jobs` : "", Number(r.missed) > 0 ? `${s(r.missed)} misses` : ""].filter(Boolean).join(", ");
    return `${s(r.id)}  ${time(r.updated_at)}  ${kind.padEnd(14)} ${s(r.messages).padStart(4)} msgs  ${s(r.title)}${flags ? `  (${flags})` : ""}`;
  });
  return `${lines.join("\n")}\n(times UTC; ${rows.length} newest shown)`;
}

export function threadReport(db: DatabaseSync, chatId: string, opts: ReportOptions): string {
  const { text, sessionId, jobs } = snapshot(db, () => databaseSection(db, chatId, opts));
  const out = [text];
  if (opts.claudeDir) out.push("", transcriptSection(opts.claudeDir, tutorFolders(opts.dataDir, chatId), sessionId, jobs, opts.maxText));
  return out.join("\n") + "\n";
}

function databaseSection(db: DatabaseSync, chatId: string, opts: ReportOptions): { text: string; sessionId: string; jobs: Row[] } {
  const maxText = opts.maxText;
  const chat = db.prepare("SELECT * FROM chats WHERE id = ?").get(chatId) as Row | undefined;
  if (!chat) throw new Error(`No chat with id ${chatId}. Run "pnpm thread list" for the ids.`);
  const out: string[] = [];
  const claimNames = new Map<string, string>();
  const nameOf = (id: string): string => {
    if (!claimNames.has(id)) {
      const r = db.prepare("SELECT name FROM claims WHERE id = ?").get(id) as Row | undefined;
      claimNames.set(id, r ? s(r.name) : `(deleted ${id})`);
    }
    return claimNames.get(id)!;
  };

  out.push(`# ${s(chat.title)}`, "");
  out.push(`- chat: ${chatId} (${s(chat.kind)})`, `- created ${time(chat.created_at)}, last change ${time(chat.updated_at)} (all times UTC)`);
  if (chat.focus) out.push(`- practice focus: ${(JSON.parse(s(chat.focus)) as string[]).map(nameOf).join("; ")}`);
  // A tutor prompt edited in Settings explains behaviour the stock prompts wouldn't produce.
  const edited = db.prepare("SELECT id, body, updated_at FROM prompts ORDER BY id").all() as Row[];
  out.push(
    `- edited tutor prompts on this Mac: ${edited.length === 0 ? "none" : `${edited.map((p) => `${s(p.id)} (${time(p.updated_at)})`).join(", ")}${opts.prompts ? " (text below)" : "; --prompts shows their text"}`}`,
  );
  if (opts.prompts) for (const p of edited) out.push("", `### Edited prompt: ${s(p.id)}`, "", s(p.body));

  const goal = chat.goal_id ? (db.prepare("SELECT * FROM goals WHERE id = ?").get(s(chat.goal_id)) as Row | undefined) : undefined;
  if (goal) {
    out.push("", "## Goal", "", `"${s(goal.title)}"`, "");
    out.push(
      `- goal: ${s(goal.id)}; stage: ${s(goal.stage)}; dates: ${time(goal.start_date) || "none"} → ${goal.no_date ? "no date" : s(goal.end_date) || "none"}`,
      `- measuring counted from: ${time(goal.measure_from) || "the start"}; teaching now: ${goal.current_claim_id ? nameOf(s(goal.current_claim_id)) : "none"}`,
    );
    const plan = db
      .prepare(
        `SELECT gc.claim_id, gc.role, gc.depth, gc.job_id, gc.proposed_for, c.statement
         FROM goal_claims gc JOIN claims c ON c.id = gc.claim_id WHERE gc.goal_id = ? ORDER BY gc.depth, gc.created_at, gc.claim_id`,
      )
      .all(s(goal.id)) as Row[];
    const inPlan = new Set(plan.map((p) => s(p.claim_id)));
    const parked = new Set<string>();
    // Replayed in the app's order (a job's rows take its commit time).
    for (const l of db.prepare("SELECT claim_id, change FROM goal_log WHERE goal_id = ? AND job_id IS NULL ORDER BY created_at, id").all(s(goal.id)) as Row[]) {
      if (l.change === "parked") parked.add(s(l.claim_id));
      if (l.change === "unparked") parked.delete(s(l.claim_id));
    }
    const premises = db.prepare("SELECT premise_id FROM edges WHERE claim_id = ? AND job_id IS NULL ORDER BY premise_id");
    const evidence = db.prepare(
      "SELECT type, confidence, card_kind, created_at FROM evidence WHERE claim_id = ? AND job_id IS NULL AND revoked_at IS NULL ORDER BY created_at DESC, id DESC",
    );
    out.push("", `### Plan (${plan.length} ideas; "rests on" lists premises in this plan)`, "");
    for (const p of plan) {
      const id = s(p.claim_id);
      const all = evidence.all(id) as Row[];
      const last = all[0];
      const restsOn = (premises.all(id) as Row[]).map((r) => s(r.premise_id)).filter((pid) => inPlan.has(pid));
      const status = [
        p.job_id ? "pending" : "",
        parked.has(id) ? "set aside" : "",
        last ? `last evidence: ${s(last.type)}${conf(last.confidence)}${last.card_kind ? ` (${s(last.card_kind)})` : ""}, ${time(last.created_at)}; ${all.length} in all` : "no evidence",
        p.proposed_for ? `added for: ${nameOf(s(p.proposed_for))}` : "",
        restsOn.length > 0 ? `rests on: ${restsOn.map(nameOf).join("; ")}` : "",
      ]
        .filter(Boolean)
        .join("; ");
      out.push(`- [${s(p.role)} d${s(p.depth)}] ${nameOf(id)} (${id}): ${s(p.statement)}`, `  ${status}`);
    }
  }

  // Messages, tutor jobs and plan changes on one timeline: what the learner saw, which run produced it.
  const messages = db.prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id").all(chatId) as Row[];
  const jobs = db.prepare("SELECT * FROM jobs WHERE chat_id = ? ORDER BY id").all(chatId) as Row[];
  const changes = goal ? (db.prepare("SELECT * FROM goal_log WHERE goal_id = ? AND job_id IS NULL ORDER BY id").all(s(goal.id)) as Row[]) : [];
  // By time, then id: a job's plan changes take its commit time, later than their ids say.
  const timeline = [
    ...messages.map((r) => ({ r, line: () => renderMessage(r, nameOf) })),
    ...jobs.map((r) => ({ r, line: () => renderJob(r, maxText) })),
    ...changes.map((r) => ({ r, line: () => `[${time(r.created_at)}] PLAN ${s(r.change)}: ${nameOf(s(r.claim_id))}` })),
  ].toSorted((a, b) => Date.parse(s(a.r.created_at)) - Date.parse(s(b.r.created_at)) || (s(a.r.id) < s(b.r.id) ? -1 : s(a.r.id) > s(b.r.id) ? 1 : 0));
  out.push("", `## Timeline (${messages.length} messages, ${jobs.length} tutor jobs, ${changes.length} plan changes)`, "");
  for (const t of timeline) out.push(t.line());

  const evidence = db.prepare("SELECT * FROM evidence WHERE chat_id = ? ORDER BY created_at, id").all(chatId) as Row[];
  out.push("", `## Evidence recorded in this chat (${evidence.length})`, "");
  for (const e of evidence) {
    const flags = [e.job_id ? "pending" : "", e.revoked_at ? `revoked ${time(e.revoked_at)}` : ""].filter(Boolean).join(", ");
    out.push(
      `- ${time(e.created_at)} ${s(e.type)}${conf(e.confidence)}${e.card_kind ? ` (${s(e.card_kind)})` : ""}: ${nameOf(s(e.claim_id))}${flags ? ` [${flags}]` : ""}${e.note ? `\n  note: ${indent(clip(s(e.note), maxText), "  ")}` : ""}`,
    );
  }
  return { text: out.join("\n"), sessionId: s(chat.provider_session_id), jobs };
}

function renderJob(j: Row, maxText: number): string {
  const json = (v: unknown): string => {
    try {
      return JSON.stringify(JSON.parse(s(v)));
    } catch {
      return s(v);
    }
  };
  const input = json(j.input);
  const versions = json(j.prompt_versions);
  // Jobs record when they were queued and their last update, not when they started: a finished job's span includes
  // any wait behind earlier jobs, and a job still marked running or queued hasn't ended (or the app stopped mid-run).
  const finished = j.status === "done" || j.status === "failed" || j.status === "cancelled";
  const span = duration(j.created_at, j.updated_at);
  const when = finished ? (span ? `, finished ${time(j.updated_at)} (${span} after it was queued)` : "") : `, still ${s(j.status)}: last update ${time(j.updated_at)}`;
  const lines = [`[${time(j.created_at)}] JOB ${s(j.kind)} → ${s(j.status)}, ${s(j.turns)} turns${when}, id ${s(j.id)}${j.error ? `\n    error: ${indent(s(j.error))}` : ""}`];
  if (input !== "{}") lines.push(`    input: ${clip(input, maxText)}`);
  // What the learner may have glimpsed is no longer in the chat.
  if (j.error === "superseded") lines.push("    (superseded: the learner moved on, and all it wrote was taken out of the chat; the tutor transcript has it)");
  else if (j.error === "retired") lines.push("    (retired: a failed, stopped or (in older data) superseded step, no longer offered for Retry)");
  else if (j.status === "failed" || j.status === "cancelled") lines.push("    (any cards it asked were taken out of the chat when it stopped; the tutor transcript has them)");
  if (versions !== "{}") lines.push(`    prompts: ${versions}`);
  return lines.join("\n");
}

interface CardLike {
  id?: string;
  kind?: string;
  claimIds?: string[];
  material?: string;
  question?: string;
  choices?: string[] | null;
  answer?: { text?: string; choice?: string | null; confidence?: number | null; reasoning?: string; dontKnow?: boolean; reveal?: boolean } | null;
  verdict?: string | null;
  feedback?: string | null;
  modelSolution?: string | null;
  unconfirmed?: boolean;
}

function renderMessage(m: Row, nameOf: (id: string) => string): string {
  const head = `[${time(m.created_at)}] ${s(m.role).toUpperCase()}${m.job_id ? ` (job ${s(m.job_id)})` : ""}`;
  let parts: { type: string; text?: string; tone?: string; card?: CardLike }[] = [];
  try {
    parts = JSON.parse(s(m.parts)) as typeof parts;
  } catch {
    return `${head}\n    (unreadable parts)`;
  }
  const body = parts.map((p) => {
    if (p.type === "text") return `    ${indent(s(p.text))}`;
    if (p.type === "notice") return `    (notice, ${s(p.tone)}) ${indent(s(p.text))}`;
    if (p.type === "card" && p.card) return renderCard(p.card, nameOf);
    return `    (${p.type})`;
  });
  return [head, ...body].join("\n");
}

function renderCard(c: CardLike, nameOf: (id: string) => string): string {
  const bar = "    │    ";
  const on = (c.claimIds ?? []).map((id) => `${nameOf(id)} (${id})`).join("; ") || "no idea linked";
  const lines = [`    ┌ CARD ${s(c.kind)} ${s(c.id)} on: ${on}`];
  if (c.material) lines.push(`    │ material: ${indent(s(c.material), bar)}`);
  lines.push(`    │ Q: ${indent(s(c.question), bar)}`);
  (c.choices ?? []).forEach((choice, i) => lines.push(`    │ ${String.fromCharCode(65 + i)}) ${indent(choice, bar)}`));
  if (c.modelSolution) lines.push(`    │ model solution: ${indent(c.modelSolution, bar)}`);
  const a = c.answer;
  if (!a) lines.push("    │ (not answered)");
  else {
    const how = [a.dontKnow ? (c.kind === "problem" ? "asked for a hint" : c.kind === "predict" ? "skipped: just explain it" : "I don't know") : "", a.reveal ? "showed the solution" : ""].filter(Boolean);
    if (how.length > 0) lines.push(`    │ learner: ${how.join(", ")}`);
    if (a.choice) lines.push(`    │ picked: ${indent(a.choice, bar)}`);
    if (a.text) lines.push(`    │ answer: ${indent(a.text, bar)}`);
    if (a.reasoning) lines.push(`    │ reasoning: ${indent(a.reasoning, bar)}`);
    if (a.confidence !== null && a.confidence !== undefined) lines.push(`    │ confidence: ${a.confidence}/5${a.confidence <= 2 ? " (a guess: a right answer doesn't count as known)" : ""}`);
    // A problem card keeps only the latest attempt; each retry also leaves a USER message after the card.
    if (c.kind === "problem") lines.push("    │ (the latest attempt; earlier ones are only in the tutor transcript)");
  }
  if (c.verdict) lines.push(`    │ verdict: ${c.verdict}${c.unconfirmed ? " (not counted yet: a lucky pick on a big idea)" : ""}`);
  if (c.feedback) lines.push(`    │ feedback: ${indent(c.feedback, bar)}`);
  lines.push("    └");
  return lines.join("\n");
}

/**
 * Where the tutor ran for a chat, in every spelling Claude Code may have filed it under: it sees the real path
 * (/tmp is /private/tmp on macOS), and the folder itself may be gone (the chat was deleted), so the data folder is
 * resolved rather than the session folder.
 */
export function tutorFolders(dataDir: string, chatId: string): string[] {
  const given = path.resolve(dataDir);
  let real = given;
  try {
    real = realpathSync(given);
  } catch {
    // The data folder is gone too; the spelling as given is all there is.
  }
  return [...new Set([real, given])].map((d) => path.join(d, "sessions", chatId));
}

/** Claude Code names a project folder after its working folder, with every character but [A-Za-z0-9] as "-". */
export function claudeProjectDir(claudeDir: string, cwds: string[]): string | null {
  const projects = path.join(claudeDir, "projects");
  for (const dir of cwds) {
    const name = dir.replace(/[^a-zA-Z0-9]/g, "-");
    if (existsSync(path.join(projects, name))) return path.join(projects, name);
    // Long paths are cut and given a hash suffix.
    // Only when exactly one folder matches: guessing could print another chat's transcript.
    if (name.length > 200 && existsSync(projects)) {
      const hits = readdirSync(projects).filter((d) => d.startsWith(name.slice(0, 200)));
      if (hits.length === 1) return path.join(projects, hits[0]!);
    }
  }
  return null;
}

/**
 * The job a moment of the transcript belongs to. A chat runs its jobs one at a time, oldest first, so it's the
 * oldest job queued by then that hadn't finished; jobs queued behind it wait, and ones dropped before running
 * ("not sent") never ran.
 */
function jobAt(queue: Row[], at: string): Row | undefined {
  const t = Date.parse(at);
  for (const j of queue) {
    if (Date.parse(s(j.created_at)) > t) return undefined;
    if (j.error === "not sent") continue;
    const open = j.status === "running" || j.status === "queued";
    if (open || Date.parse(s(j.updated_at)) >= t) return j;
  }
  return undefined;
}

/** A web search or fetch result block: the pages a search found, the text a fetch read, or the error either hit. */
function webResult(b: Row): string {
  const c = b.content as unknown;
  if (c && typeof c === "object" && !Array.isArray(c)) {
    const o = c as Row;
    if (s(o.type).endsWith("_error") || o.error_code) return `ERROR ${s(o.error_code) || s(o.type)}`;
    // A fetch: its URL, then the document the tutor read (text, or a note for anything else).
    const doc = o.content && typeof o.content === "object" ? (o.content as Row) : null;
    const source = doc?.source && typeof doc.source === "object" ? (doc.source as Row) : null;
    const text = source && typeof source.data === "string" && source.type === "text" ? source.data : source ? `(${s(source.media_type || source.type)} document)` : "";
    return [s(o.url), s(doc?.title), text].filter(Boolean).join("\n");
  }
  if (Array.isArray(c)) return (c as Row[]).map((r) => `${s(r.title)}${r.url ? ` <${s(r.url)}>` : ""}`).join("\n");
  return JSON.stringify(c ?? "");
}

/** What a system entry says, from whichever fields it uses (API errors keep theirs in `error`, retries in counters). */
function systemDetail(entry: Row): string {
  if (typeof entry.content === "string" && entry.content) return entry.content;
  const skip = new Set(["type", "subtype", "level", "timestamp", "uuid", "parentUuid", "logicalParentUuid", "sessionId", "cwd", "version", "gitBranch", "userType", "isSidechain", "isMeta", "entrypoint"]);
  return JSON.stringify(Object.fromEntries(Object.entries(entry).filter(([k, v]) => !skip.has(k) && v !== undefined && v !== null && v !== "")));
}

type Entry = {
  type?: string;
  subtype?: string;
  level?: string;
  content?: unknown;
  timestamp?: string;
  isMeta?: boolean;
  error?: unknown;
  message?: { role?: string; model?: string; stop_reason?: string | null; content?: unknown };
};

function transcriptSection(claudeDir: string, cwds: string[], currentSession: string, jobs: Row[], maxText: number): string {
  const dir = claudeProjectDir(claudeDir, cwds);
  // Queue order: when each job was queued.
  const queue = jobs.toSorted((a, b) => Date.parse(s(a.created_at)) - Date.parse(s(b.created_at)) || (s(a.id) < s(b.id) ? -1 : s(a.id) > s(b.id) ? 1 : 0));
  const out = ["## Tutor transcripts (Claude Code sessions)", ""];
  // Claude Code deletes old transcripts (cleanupPeriodDays, 30 days by default), so an old chat may have none.
  const gone = "Claude Code removes transcripts after cleanupPeriodDays (30 days by default), so older chats may have none.";
  if (!dir) {
    out.push(`None found for ${cwds[0]} under ${path.join(claudeDir, "projects")}. ${gone}`);
    return out.join("\n");
  }
  // A redraft starts a fresh session; older ones stay, oldest first.
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => ({ f, at: statSync(path.join(dir, f)).mtimeMs }))
    .toSorted((a, b) => a.at - b.at);
  for (const { f } of files) {
    const id = f.slice(0, -".jsonl".length);
    out.push(`### Session ${id}${id === currentSession ? " (current)" : ""}`, "");
    const session = { toolNames: new Map<string, string>(), model: "" };
    let lastJob = "";
    for (const line of readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let entry: Entry;
      try {
        entry = JSON.parse(line) as Entry;
      } catch {
        continue;
      }
      const lines = renderEntry(entry, session, maxText);
      if (lines.length === 0) continue;
      // Which Lati job this belongs to, said once each time it changes (and only before something it said).
      const job = entry.timestamp ? jobAt(queue, entry.timestamp) : undefined;
      if (job && s(job.id) !== lastJob) {
        lastJob = s(job.id);
        out.push(`── job ${s(job.kind)} ${lastJob} (${s(job.status)}) ──`);
      }
      out.push(...lines);
    }
    out.push("");
  }
  if (files.length === 0) out.push(`No session files in ${dir}. ${gone}`);
  return out.join("\n");
}

/** One transcript entry as report lines; none for bookkeeping entries. */
function renderEntry(entry: Entry, session: { toolNames: Map<string, string>; model: string }, maxText: number): string[] {
  const at = time(entry.timestamp);
  const out: string[] = [];
  // System entries carry API errors and retries: what explains a stall.
  if (entry.type === "system") {
    if (entry.level === "error" || entry.level === "warning" || /error|retry/i.test(s(entry.subtype))) {
      out.push(`[${at}] SYSTEM ${s(entry.subtype || entry.level)}: ${indent(clip(systemDetail(entry as Row), maxText))}`);
    }
    return out;
  }
  if ((entry.type !== "user" && entry.type !== "assistant") || entry.isMeta) return out;
  // A turn that ended on an API error (rate limit, overload) says so on the entry itself.
  if (entry.type === "assistant" && entry.error) out.push(`[${at}] API ERROR: ${indent(clip(typeof entry.error === "string" ? entry.error : JSON.stringify(entry.error), maxText))}`);
  if (entry.type === "assistant" && entry.message?.model && entry.message.model !== session.model) {
    session.model = entry.message.model;
    out.push(`[${at}] (model: ${session.model})`);
  }
  const content = entry.message?.content;
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Row[]) : [];
  for (const b of blocks) {
    if (b.type === "text" && s(b.text).trim()) out.push(`[${at}] ${entry.type === "user" ? "LATI → TUTOR" : "TUTOR"}:\n    ${indent(clip(s(b.text), entry.type === "user" ? maxText : 0))}`);
    else if (b.type === "thinking" && s(b.thinking).trim()) out.push(`[${at}] TUTOR THINKING:\n    ${indent(clip(s(b.thinking), maxText))}`);
    else if (b.type === "server_tool_use") {
      session.toolNames.set(s(b.id), s(b.name));
      out.push(`[${at}] WEB TOOL ${s(b.name)}: ${indent(clip(JSON.stringify(b.input), maxText))}`);
    } else if (s(b.type).endsWith("_tool_result") && b.type !== "tool_result") {
      // What a web search or fetch came back with: the pages behind a tutor's answer, or why it failed.
      out.push(`[${at}] WEB RESULT (${session.toolNames.get(s(b.tool_use_id)) ?? s(b.type)}): ${indent(clip(webResult(b), maxText))}`);
    } else if (b.type === "tool_use") {
      session.toolNames.set(s(b.id), s(b.name));
      out.push(`[${at}] TOOL CALL ${s(b.name)}: ${indent(clip(JSON.stringify(b.input), maxText))}`);
    } else if (b.type === "tool_result") {
      const text = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? (b.content as Row[]).map((c) => s(c.text)).join("\n") : "";
      const name = session.toolNames.get(s(b.tool_use_id));
      out.push(`[${at}] TOOL ${b.is_error ? "ERROR" : "RESULT"}${name ? ` (${name})` : ""}: ${indent(clip(text, maxText))}`);
    }
  }
  const stop = entry.message?.stop_reason;
  if (entry.type === "assistant" && stop && stop !== "end_turn" && stop !== "tool_use") out.push(`[${at}] (stopped: ${stop})`);
  return out;
}
