/**
 * "Where you are": a binary search for the learner's edge on the goal's drafted tree.
 *
 * A click never makes an idea known. A right one *places* the edge there (the floor: the plan stops descending, as it
 * does at a known idea); a miss marks where reasoning runs out (the ceiling), and what rests on it is past the edge.
 * Code picks every question: the one whose worse outcome still settles the most (exact bisection on a chain).
 * A target is never asked by click; it gets one written "put it together" probe once a part directly under it is
 * placed, and a pass settles its whole branch.
 */
import type { EdgeLike } from "./graph.ts";
import { neededClaims, type GoalClaimState } from "./learning.ts";

export interface Bracket {
  /** Reachable from a target through claims not known, parked or placed. */
  needed: Set<string>;
  /** Past the edge: rests (through claims not known, parked or placed) on a claim missed here. Never measured. */
  above: Set<string>;
  /** Below the floor: needed only through a placed claim. Not on the plan, not asked. */
  covered: Set<string>;
  /** Still open: needed, not a target, and not known, parked, placed, missed or above. */
  unresolved: Set<string>;
}

function index(edges: readonly EdgeLike[], ids: Set<string>) {
  const premises = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const e of edges) {
    if (!ids.has(e.premiseId) || !ids.has(e.claimId)) continue;
    (premises.get(e.claimId) ?? premises.set(e.claimId, []).get(e.claimId)!).push(e.premiseId);
    (dependents.get(e.premiseId) ?? dependents.set(e.premiseId, []).get(e.premiseId)!).push(e.claimId);
  }
  return { premises, dependents };
}

export function bracket(claims: readonly GoalClaimState[], edges: readonly EdgeLike[]): Bracket {
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const { dependents } = index(edges, new Set(byId.keys()));
  const needed = neededClaims(claims, edges);
  const reachable = neededClaims(
    claims.map((c) => ({ ...c, placed: false })),
    edges,
  );
  const covered = new Set([...reachable].filter((id) => !needed.has(id) && !byId.get(id)!.known && !byId.get(id)!.parked));
  const settled = (c: GoalClaimState) => c.known || c.parked || c.placed;
  const above = new Set<string>();
  const stack = claims.filter((c) => c.missed && !settled(c)).map((c) => c.claimId);
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of dependents.get(id) ?? []) {
      const c = byId.get(d)!;
      if (settled(c)) continue;
      if (!c.missed) above.add(d);
      stack.push(d);
    }
  }
  const unresolved = new Set(
    claims.filter((c) => needed.has(c.claimId) && !c.target && !settled(c) && !c.missed && !above.has(c.claimId)).map((c) => c.claimId),
  );
  return { needed, above, covered, unresolved };
}

/** The same claims with one hypothetical answer recorded. */
export function withAnswer(claims: readonly GoalClaimState[], claimId: string, pass: boolean): GoalClaimState[] {
  return claims.map((c) => (c.claimId === claimId ? { ...c, placed: pass, missed: !pass, measured: true } : c));
}

/** Claims under a target, through claims still needed (the target's part of the open search). */
function underTarget(targetId: string, premises: Map<string, string[]>, needed: Set<string>, byId: Map<string, GoalClaimState>): Map<string, number> {
  const depth = new Map<string, number>([[targetId, 0]]);
  const queue = [targetId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const c = byId.get(id)!;
    if (id !== targetId && (c.known || c.parked || c.placed)) continue;
    for (const p of premises.get(id) ?? []) {
      if (depth.has(p) || !needed.has(p)) continue;
      depth.set(p, depth.get(id)! + 1);
      queue.push(p);
    }
  }
  depth.delete(targetId);
  return depth;
}

export interface MeasurePick {
  claimId: string;
  /** The target whose turn it was: the card counts towards it. */
  targetId: string;
}

/**
 * The next "Where you are" question, or null when nothing is open. Targets take turns (the one with the fewest cards
 * so far). A wide target's first card opens on its strongest direct part (the most a pass settles); after that, the
 * balanced cut: the claim whose worse outcome settles the most, ties broken towards where the evidence points (misses
 * outnumbering passes on this target: the larger miss side; otherwise the larger pass side), then nearest the
 * target, then draft order.
 */
export function pickMeasure(input: {
  claims: readonly GoalClaimState[];
  edges: readonly EdgeLike[];
  /** Cards asked so far per target, and how they went. */
  tally: ReadonlyMap<string, { cards: number; passes: number; misses: number }>;
}): MeasurePick | null {
  const { claims, edges, tally } = input;
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const order = new Map(claims.map((c, i) => [c.claimId, i]));
  const { premises } = index(edges, new Set(byId.keys()));
  const b = bracket(claims, edges);
  if (b.unresolved.size === 0) return null;
  const targets = claims.filter((c) => c.target && !c.known && !c.parked);
  const open = targets
    .map((t) => ({ t, under: underTarget(t.claimId, premises, b.needed, byId) }))
    .map(({ t, under }) => ({ t, cands: [...under].filter(([id]) => b.unresolved.has(id)) }))
    .filter((x) => x.cands.length > 0);
  if (open.length === 0) return null;
  const cardsOf = (id: string) => tally.get(id)?.cards ?? 0;
  open.sort((a, b2) => cardsOf(a.t.claimId) - cardsOf(b2.t.claimId) || order.get(a.t.claimId)! - order.get(b2.t.claimId)!);
  const { t, cands } = open[0]!;
  const before = b.unresolved.size;
  const settles = (id: string, pass: boolean) => before - bracket(withAnswer(claims, id, pass), edges).unresolved.size;
  const scored = cands.map(([id, depth]) => ({ id, depth, p: settles(id, true), m: settles(id, false), at: order.get(id)! }));
  const own = tally.get(t.claimId);
  // A wide target (several parts directly under it) opens on its strongest part; a chain is bisected from the start.
  if ((!own || own.cards === 0) && (premises.get(t.claimId)?.length ?? 0) >= 2) {
    const direct = scored.filter((s) => s.depth === 1);
    if (direct.length > 0) {
      direct.sort((a, b2) => b2.p - a.p || a.at - b2.at);
      return { claimId: direct[0]!.id, targetId: t.claimId };
    }
  }
  const narrowing = (own?.misses ?? 0) > (own?.passes ?? 0);
  scored.sort(
    (a, b2) =>
      Math.min(b2.p, b2.m) - Math.min(a.p, a.m) ||
      (narrowing ? b2.m - a.m : b2.p - a.p) ||
      a.depth - b2.depth ||
      a.at - b2.at,
  );
  return { claimId: scored[0]!.id, targetId: t.claimId };
}

/**
 * The target whose written probe is due, if any: not reached, not set aside, not probed yet, no part directly under
 * it missed, and either a part directly under it placed here or every part directly under it already known or set
 * aside. A placement deeper down doesn't count, so a beginner who passes one leaf isn't sent a cold question on the
 * goal itself.
 */
export function probeDue(
  claims: readonly GoalClaimState[],
  edges: readonly EdgeLike[],
  probed: ReadonlySet<string>,
  /** Parts the learner said they already know during this measuring ("I know this already" on its card): a part
   * reported, and still known, counts like a placed one. */
  reported: ReadonlySet<string> = new Set(),
): string | null {
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const { premises } = index(edges, new Set(byId.keys()));
  for (const t of claims) {
    if (!t.target || t.known || t.parked || probed.has(t.claimId)) continue;
    const direct = (premises.get(t.claimId) ?? []).map((id) => byId.get(id)!);
    if (direct.length === 0 || direct.some((c) => c.missed && !c.known && !c.parked)) continue;
    if (direct.some((c) => c.placed || (c.known && reported.has(c.claimId))) || direct.every((c) => c.known || c.parked)) return t.claimId;
  }
  return null;
}
