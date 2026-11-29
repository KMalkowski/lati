/** Pure graph rules over "rests on" edges (premise → claim). */

export interface EdgeLike {
  premiseId: string;
  claimId: string;
}

function premisesIndex(edges: readonly EdgeLike[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const e of edges) {
    const list = index.get(e.claimId);
    if (list) list.push(e.premiseId);
    else index.set(e.claimId, [e.premiseId]);
  }
  return index;
}

/** True if adding premise → claim would close a loop (or is a self-edge). */
export function wouldCreateCycle(edges: readonly EdgeLike[], premiseId: string, claimId: string): boolean {
  if (premiseId === claimId) return true;
  // A loop exists if `claimId` is already (transitively) a premise of `premiseId`.
  const premises = premisesIndex(edges);
  const stack = [premiseId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (id === claimId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of premises.get(id) ?? []) stack.push(p);
  }
  return false;
}

/**
 * Orders `ids` so every premise comes before the claims resting on it.
 * Only edges between members of `ids` count. Ties keep the input order,
 * so the result is stable. Members of a loop (which the write path
 * rejects) are appended in input order rather than dropped.
 */
export function premisesFirst(ids: readonly string[], edges: readonly EdgeLike[]): string[] {
  const members = new Set(ids);
  const position = new Map(ids.map((id, i) => [id, i]));
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  const dependents = new Map<string, string[]>();
  for (const e of edges) {
    if (!members.has(e.premiseId) || !members.has(e.claimId)) continue;
    indegree.set(e.claimId, (indegree.get(e.claimId) ?? 0) + 1);
    const list = dependents.get(e.premiseId);
    if (list) list.push(e.claimId);
    else dependents.set(e.premiseId, [e.claimId]);
  }
  const ready = ids.filter((id) => indegree.get(id) === 0);
  const out: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => position.get(a)! - position.get(b)!);
    const id = ready.shift()!;
    out.push(id);
    for (const d of dependents.get(id) ?? []) {
      const n = indegree.get(d)! - 1;
      indegree.set(d, n);
      if (n === 0) ready.push(d);
    }
  }
  if (out.length < ids.length) {
    const placed = new Set(out);
    for (const id of ids) if (!placed.has(id)) out.push(id);
  }
  return out;
}

/**
 * Depth of each claim below the targets (targets are 0), within `ids`: the
 * LONGEST premise path from any target, so a shortcut edge can't hide a deep
 * branch from the depth cap. Unreachable claims are absent.
 */
export function depthsFromTargets(
  targets: readonly string[],
  ids: readonly string[],
  edges: readonly EdgeLike[],
): Map<string, number> {
  const members = new Set(ids);
  const premises = premisesIndex(edges.filter((e) => members.has(e.premiseId) && members.has(e.claimId)));
  const depth = new Map<string, number>();
  // Relax in topological order from the targets down (the graph has no loops).
  const order = premisesFirst(ids, edges).toReversed();
  for (const t of targets) if (members.has(t)) depth.set(t, 0);
  for (const id of order) {
    const d = depth.get(id);
    if (d === undefined) continue;
    for (const p of premises.get(id) ?? []) depth.set(p, Math.max(depth.get(p) ?? 0, d + 1));
  }
  return depth;
}

/**
 * Key for "the same statement": case, spacing, quotes and sentence-ending
 * punctuation don't matter. Everything that can carry meaning stays: symbols
 * (< > = + − × / ^ %), grouping brackets, and punctuation inside numbers.
 */
export function normalizeStatement(statement: string): string {
  return statement
    .toLowerCase()
    // A quoted phrase ('chain rule', ‘chain rule’) loses its quotes as a pair, so a prime like f'(x) is never mistaken for one.
    .replace(/(^|\s)['\u2018]([^'\u2018\u2019]+?)['\u2019](?=\s|$|[.,;:!?])/g, "$1$2")
    // Quotes only at word edges; an apostrophe or prime after a letter, digit or ")" (f'(x), x'', don't) stays.
    .replace(/(^|\s)["'`\u2018\u201c]+/g, "$1")
    .replace(/(?<![\p{L}\p{N})])["'`\u2019\u201d]+(?=\s|$)/gu, "")
    .replace(/["\u201c\u201d`]/g, "")
    .replace(/[.,;:!?]+(?=\s|$)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
