import type { EdgeLike } from "./graph.ts";
import { neededClaims, type GoalClaimState } from "./learning.ts";

interface Bracket {
  needed: Set<string>;
  above: Set<string>;
  covered: Set<string>;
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

// The search allows for luck and slips: a single answer shifts the odds, it doesn't settle them.
const SLIP = 0.1;
const SLIP_DONT_KNOW = 0.01;
const LUCKY = 0.2;
const LUCKY_UNSURE = 0.55;
const KNOWN_WEIGHT = 50;
/** Before any answer: the chance an idea is held by someone who holds everything it rests on. */
const NEXT_STEP = 0.7;
const HELD = 0.8;
const HELD_UNASKED = 0.9;
const NOT_HELD = 0.15;
export const MAX_ASKS = 2;

export interface Click {
  pass: boolean;
  /** null: "I don't know". */
  confidence: number | null;
}

/** How much likelier these answers are from someone who holds the idea than from someone who doesn't. */
function clickOdds(clicks: readonly Click[]): number {
  return clicks.reduce((odds, c) => {
    if (!c.pass) return (odds * (c.confidence === null ? SLIP_DONT_KNOW : SLIP)) / (1 - LUCKY);
    return (odds * (1 - SLIP)) / (c.confidence !== null && c.confidence >= 4 ? LUCKY : LUCKY_UNSURE);
  }, 1);
}

/**
 * The chance each idea is held, over every state of knowledge where holding an idea means holding what it rests on.
 * Exact: total(S) sums the odds of all such states of S, given that everything under S is held.
 */
export function beliefs(odds: ReadonlyMap<string, number>, edges: readonly EdgeLike[]): Map<string, number> {
  const ids = [...odds.keys()];
  const { premises, dependents } = index(edges, new Set(ids));
  const bit = new Map(ids.map((id, i) => [id, 1n << BigInt(i)]));
  const closure = (next: Map<string, string[]>) =>
    ids.map((id) => {
      let mask = 0n;
      const stack = [id];
      while (stack.length > 0) {
        const at = stack.pop()!;
        if (mask & bit.get(at)!) continue;
        mask |= bit.get(at)!;
        stack.push(...(next.get(at) ?? []));
      }
      return mask;
    });
  const under = closure(premises);
  const over = closure(dependents);
  const members = (mask: bigint) => ids.flatMap((_, i) => (mask & (1n << BigInt(i)) ? [i] : []));
  const weigh = (mask: bigint) => members(mask).reduce((w, i) => w * NEXT_STEP * odds.get(ids[i]!)!, 1);
  const memo = new Map<bigint, number>([[0n, 1]]);
  const total = (mask: bigint): number => {
    const seen = memo.get(mask);
    if (seen !== undefined) return seen;
    const left = members(mask);
    let part = 0n;
    for (let grown = 1n << BigInt(left[0]!); grown !== part; ) {
      part = grown;
      for (const i of members(part)) grown |= (under[i]! | over[i]!) & mask;
    }
    let sum: number;
    if (part !== mask) sum = total(part) * total(mask & ~part);
    else {
      const reach = (i: number) => members(over[i]! & mask).length;
      const bases = left.filter((i) => (under[i]! & mask) === 1n << BigInt(i));
      const base = bases.reduce((best, i) => (reach(i) > reach(best) ? i : best));
      const itself = 1n << BigInt(base);
      sum = (1 - NEXT_STEP) * total(mask & ~over[base]!) + weigh(itself) * total(mask & ~itself);
    }
    memo.set(mask, sum);
    return sum;
  };
  const all = (1n << BigInt(ids.length)) - 1n;
  return new Map(ids.map((id, i) => [id, (weigh(under[i]!) * total(all & ~under[i]!)) / total(all)]));
}

export interface Placement {
  belief: number;
  asked: number;
  /** Sure enough to build on, along with everything it rests on. */
  held: boolean;
  /** Asked, and sure enough they don't hold it. */
  missed: boolean;
}

const sureOf = (belief: number, asked: number) => belief >= (asked > 0 ? HELD : HELD_UNASKED);

/** What the "Where you are" answers say about a milestone's ideas. Leave its target and parked ideas out. */
export function placeIdeas(ideas: readonly { claimId: string; known: boolean; clicks: readonly Click[] }[], edges: readonly EdgeLike[]): Map<string, Placement> {
  const { premises } = index(edges, new Set(ideas.map((i) => i.claimId)));
  const belief = beliefs(new Map(ideas.map((i) => [i.claimId, i.known ? KNOWN_WEIGHT : clickOdds(i.clicks)])), edges);
  const byId = new Map(ideas.map((i) => [i.claimId, i]));
  const memo = new Map<string, boolean>();
  const held = (id: string): boolean => {
    const seen = memo.get(id);
    if (seen !== undefined) return seen;
    const i = byId.get(id)!;
    const ok = i.known || (sureOf(belief.get(id)!, i.clicks.length) && (premises.get(id) ?? []).every(held));
    memo.set(id, ok);
    return ok;
  };
  return new Map(
    ideas.map(({ claimId, clicks }) => {
      const b = belief.get(claimId)!;
      const ruledOut = clicks.length > 0 && !clicks.at(-1)!.pass && !sureOf(b, clicks.length) && (b <= NOT_HELD || clicks.length >= MAX_ASKS);
      return [claimId, { belief: b, asked: clicks.length, held: held(claimId), missed: ruledOut }];
    }),
  );
}

/** The open idea whose answer is least certain: a halving search that lucky picks and slips can't derail. */
export function pickMeasure(claims: readonly GoalClaimState[], edges: readonly EdgeLike[], placed: ReadonlyMap<string, Placement>): string | null {
  const { unresolved } = bracket(claims, edges);
  const open = claims.flatMap((c) => {
    const p = placed.get(c.claimId);
    return p && unresolved.has(c.claimId) && p.asked < MAX_ASKS && !sureOf(p.belief, p.asked) ? [{ id: c.claimId, off: Math.abs(p.belief - 0.5), asked: p.asked }] : [];
  });
  open.sort((a, b) => (Math.abs(a.off - b.off) > 1e-9 ? a.off - b.off : a.asked - b.asked));
  return open[0]?.id ?? null;
}

// Half the target's direct parts must be held and none missed, so one good answer never brings a cold question on the target.
export function probeDue(
  claims: readonly GoalClaimState[],
  edges: readonly EdgeLike[],
  probed: ReadonlySet<string>,
  reported: ReadonlySet<string> = new Set(),
): string | null {
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const { premises } = index(edges, new Set(byId.keys()));
  for (const t of claims) {
    if (!t.target || t.known || t.parked || probed.has(t.claimId)) continue;
    const direct = (premises.get(t.claimId) ?? []).map((id) => byId.get(id)!);
    if (direct.length === 0 || direct.some((c) => c.missed && !c.known && !c.parked)) continue;
    const held = direct.filter((c) => c.placed || c.known || c.parked).length;
    const shown = direct.some((c) => c.placed || (c.known && reported.has(c.claimId)));
    if (held === direct.length || (shown && held * 2 >= direct.length)) return t.claimId;
  }
  return null;
}
