/**
 * Reads a LearnHarness data folder's graph ledgers into a neutral bundle.
 * Format (LearnHarness graph format v1, data/graph/):
 *   nodes.jsonl   one JSON object per line: { id, name, statement, aliases, createdAt, provenance }
 *                 A repeated id is a link-append: aliases and provenance merge, the first line defines it.
 *   chains.jsonl  { id, premises[], conclusion, provenance, createdAt }: premises jointly imply the conclusion.
 *   format.json   { version } — absent means v1.
 *   ../chats/<id>.json  chat records; only `title` is read, for provenance labels.
 * Only the format is used here; no LearnHarness code is copied.
 */

export const SUPPORTED_LH_GRAPH_VERSION = 1;

export interface LhProvenance {
  chatId: string;
  messageId: string;
}

export interface LhNode {
  id: string;
  name: string;
  statement: string;
  aliases: string[];
  createdAt: string;
  provenance: LhProvenance[];
}

export interface LhChain {
  id: string;
  premises: string[];
  conclusion: string;
}

export interface LhBundle {
  nodes: LhNode[];
  chains: LhChain[];
  sessionTitles: Record<string, string>;
  warnings: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isString = (v: unknown): v is string => typeof v === "string";
const isProvenance = (v: unknown): v is LhProvenance =>
  isRecord(v) && isString(v.chatId) && isString(v.messageId);

function parseLines(text: string, label: string, warnings: string[]): unknown[] {
  const out: unknown[] = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      out.push(JSON.parse(trimmed));
    } catch {
      bad++;
    }
  }
  if (bad > 0) warnings.push(`${label}: skipped ${bad} unreadable line${bad === 1 ? "" : "s"}.`);
  return out;
}

export function checkLhFormat(formatJson: string | null): void {
  if (formatJson === null) return;
  let version: unknown;
  try {
    version = (JSON.parse(formatJson) as { version?: unknown }).version;
  } catch {
    return; // LearnHarness itself reads a corrupt stamp as v1.
  }
  if (typeof version === "number" && version > SUPPORTED_LH_GRAPH_VERSION) {
    throw new Error(
      `This LearnHarness graph uses format version ${version}; Lati reads up to version ${SUPPORTED_LH_GRAPH_VERSION}.`,
    );
  }
}

export function parseLhGraph(input: {
  nodesJsonl: string;
  chainsJsonl: string | null;
  formatJson: string | null;
  chatTitles?: Record<string, string>;
}): LhBundle {
  checkLhFormat(input.formatJson);
  const warnings: string[] = [];

  const merged = new Map<string, LhNode>();
  let invalidNodes = 0;
  for (const raw of parseLines(input.nodesJsonl, "nodes.jsonl", warnings)) {
    if (
      !isRecord(raw) ||
      !isString(raw.id) ||
      !isString(raw.statement) ||
      raw.statement.trim() === ""
    ) {
      invalidNodes++;
      continue;
    }
    const aliases = Array.isArray(raw.aliases) ? raw.aliases.filter(isString) : [];
    const provenance = Array.isArray(raw.provenance) ? raw.provenance.filter(isProvenance) : [];
    const existing = merged.get(raw.id);
    if (existing) {
      for (const a of aliases) if (!existing.aliases.includes(a)) existing.aliases.push(a);
      for (const p of provenance) {
        if (!existing.provenance.some((q) => q.chatId === p.chatId && q.messageId === p.messageId)) {
          existing.provenance.push(p);
        }
      }
      continue;
    }
    merged.set(raw.id, {
      id: raw.id,
      name: isString(raw.name) && raw.name.trim() ? raw.name.trim() : raw.statement.trim().slice(0, 60),
      statement: raw.statement.trim(),
      aliases: [...new Set(aliases)],
      createdAt: isString(raw.createdAt) ? raw.createdAt : new Date(0).toISOString(),
      provenance,
    });
  }
  if (invalidNodes > 0) warnings.push(`nodes.jsonl: skipped ${invalidNodes} line(s) without an id and statement.`);

  const chains: LhChain[] = [];
  const seenChains = new Set<string>();
  let dangling = 0;
  if (input.chainsJsonl !== null) {
    for (const raw of parseLines(input.chainsJsonl, "chains.jsonl", warnings)) {
      if (
        !isRecord(raw) ||
        !Array.isArray(raw.premises) ||
        raw.premises.length === 0 ||
        !raw.premises.every(isString) ||
        !isString(raw.conclusion)
      ) {
        continue;
      }
      const premises = [...new Set(raw.premises as string[])].toSorted();
      const key = `${premises.join(",")}>${raw.conclusion}`;
      if (seenChains.has(key)) continue; // a repeated assertion of the same argument
      seenChains.add(key);
      if (!merged.has(raw.conclusion) || premises.some((p) => !merged.has(p))) {
        dangling++;
        continue;
      }
      chains.push({ id: isString(raw.id) ? raw.id : key, premises, conclusion: raw.conclusion });
    }
  }
  if (dangling > 0) warnings.push(`chains.jsonl: skipped ${dangling} chain(s) pointing at missing claims.`);

  return { nodes: [...merged.values()], chains, sessionTitles: input.chatTitles ?? {}, warnings };
}
