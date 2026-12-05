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

import { Option, Schema } from "effect";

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

// The ledgers' lines, as far as Lati reads them. LearnHarness wrote them, so they're decoded, not trusted: a line that
// isn't JSON, or lacks what a node or chain needs, is skipped (and counted); optional fields that don't fit are dropped.
const JsonLine = Schema.fromJsonString(Schema.Unknown);
const Provenance = Schema.Struct({ chatId: Schema.String, messageId: Schema.String });
// Only what a node can't do without is required; the rest is read field by field, so one odd field (aliases: null, a
// single provenance object) drops that field, never the node.
const NodeLine = Schema.Struct({
  id: Schema.String,
  statement: Schema.String,
  name: Schema.optional(Schema.Unknown),
  aliases: Schema.optional(Schema.Unknown),
  createdAt: Schema.optional(Schema.Unknown),
  provenance: Schema.optional(Schema.Unknown),
});
const UnknownArray = Schema.Array(Schema.Unknown);
/** The field's array items that are `item`; anything else (missing, not an array) is none. */
const itemsOf = <A>(value: unknown, item: (v: unknown) => v is A): A[] => {
  const array = Schema.decodeUnknownOption(UnknownArray)(value);
  return Option.isSome(array) ? array.value.filter(item) : [];
};
const ChainLine = Schema.Struct({ id: Schema.optional(Schema.Unknown), premises: Schema.NonEmptyArray(Schema.String), conclusion: Schema.String });
const FormatStamp = Schema.Struct({ version: Schema.optional(Schema.Unknown) });
const isString = Schema.is(Schema.String);
const isProvenance = Schema.is(Provenance);

function parseLines(text: string, label: string, warnings: string[]): unknown[] {
  const out: unknown[] = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const value = Schema.decodeUnknownOption(JsonLine)(trimmed);
    if (Option.isSome(value)) out.push(value.value);
    else bad++;
  }
  if (bad > 0) warnings.push(`${label}: skipped ${bad} unreadable line${bad === 1 ? "" : "s"}.`);
  return out;
}

export function checkLhFormat(formatJson: string | null): void {
  if (formatJson === null) return;
  // LearnHarness itself reads a corrupt stamp as v1.
  const stamp = Schema.decodeUnknownOption(Schema.fromJsonString(FormatStamp))(formatJson);
  const version = Option.isSome(stamp) ? stamp.value.version : undefined;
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
  for (const line of parseLines(input.nodesJsonl, "nodes.jsonl", warnings)) {
    const decoded = Schema.decodeUnknownOption(NodeLine)(line);
    if (Option.isNone(decoded) || decoded.value.statement.trim() === "") {
      invalidNodes++;
      continue;
    }
    const raw = decoded.value;
    const aliases = itemsOf(raw.aliases, isString);
    const provenance = itemsOf(raw.provenance, isProvenance);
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
    for (const line of parseLines(input.chainsJsonl, "chains.jsonl", warnings)) {
      const decoded = Schema.decodeUnknownOption(ChainLine)(line);
      if (Option.isNone(decoded)) continue;
      const raw = decoded.value;
      const premises = [...new Set(raw.premises)].toSorted();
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
