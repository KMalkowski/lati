import { describe, expect, it } from "vitest";
import type { GoalClaimState } from "./learning.ts";
import { bracket, pickMeasure, probeDue, type MeasurePick } from "./measure.ts";

const e = (premiseId: string, claimId: string) => ({ premiseId, claimId });

/** The graph from the reported chat (goal "design beautiful apps with great UX"), in draft order. */
const UX = (() => {
  const rests: Record<string, string[]> = {
    visual: ["hier", "space", "system", "type", "color"],
    ux: ["flow", "recog", "feedback", "errors", "observe"],
    type: ["hier", "system"],
    color: ["diff", "system"],
    recog: ["wm"],
    flow: ["tasks", "steps"],
    feedback: ["tasks"],
    errors: ["tasks", "wm"],
    observe: ["tasks"],
    hier: ["attn", "diff"],
    system: ["space", "expect"],
    steps: ["attn", "tasks", "wm"],
    diff: ["attn"],
    space: ["prox"],
    expect: [],
    tasks: [],
    wm: [],
    attn: [],
    prox: [],
  };
  const ids = Object.keys(rests);
  const edges = Object.entries(rests).flatMap(([c, ps]) => ps.map((p) => e(p, c)));
  return { ids, edges, targets: new Set(["visual", "ux"]), rests };
})();

const fresh = (ids: string[], targets: Set<string>): GoalClaimState[] =>
  ids.map((claimId) => ({ claimId, target: targets.has(claimId), known: false, parked: false, measured: false }));

type Picker = (input: Parameters<typeof pickMeasure>[0]) => MeasurePick | null;

/** Shallow-first under the same rules: the open claim nearest its target, in draft order. */
const shallowFirst: Picker = ({ claims, edges, tally }) => {
  const b = bracket(claims, edges);
  const targets = claims.filter((c) => c.target && !c.known && !c.parked);
  const order = new Map(claims.map((c, i) => [c.claimId, i]));
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const best: { id: string; t: string; d: number; cards: number; at: number; tAt: number }[] = [];
  for (const t of targets) {
    const depth = new Map<string, number>([[t.claimId, 0]]);
    const queue = [t.claimId];
    while (queue.length > 0) {
      const id = queue.shift()!;
      const c = byId.get(id)!;
      if (id !== t.claimId && (c.known || c.parked || c.placed)) continue;
      for (const ed of edges) if (ed.claimId === id && !depth.has(ed.premiseId) && b.needed.has(ed.premiseId)) {
        depth.set(ed.premiseId, depth.get(id)! + 1);
        queue.push(ed.premiseId);
      }
    }
    for (const [id, d] of depth) if (b.unresolved.has(id)) best.push({ id, t: t.claimId, d, cards: tally.get(t.claimId)?.cards ?? 0, at: order.get(id)!, tAt: order.get(t.claimId)! });
  }
  best.sort((a, b2) => a.cards - b2.cards || a.tAt - b2.tAt || a.d - b2.d || a.at - b2.at);
  return best[0] ? { claimId: best[0].id, targetId: best[0].t } : null;
};

/** Runs Measure for a learner who holds exactly `holds` (closed under premises), with written probes. */
function simulate(picker: Picker, holds: Set<string>, cap = 6) {
  let claims = fresh(UX.ids, UX.targets);
  const probed = new Set<string>();
  const tally = new Map<string, { cards: number; passes: number; misses: number }>();
  let clicks = 0;
  for (let guard = 0; guard < 50; guard++) {
    const due = probeDue(claims, UX.edges, probed);
    if (due) {
      probed.add(due);
      const pass = holds.has(due);
      claims = claims.map((c) => (c.claimId === due ? { ...c, known: pass, missed: !pass } : c));
      continue;
    }
    if (clicks >= cap) break;
    const next = picker({ claims, edges: UX.edges, tally });
    if (!next) break;
    clicks++;
    const pass = holds.has(next.claimId);
    const t = tally.get(next.targetId) ?? { cards: 0, passes: 0, misses: 0 };
    tally.set(next.targetId, { cards: t.cards + 1, passes: t.passes + (pass ? 1 : 0), misses: t.misses + (pass ? 0 : 1) });
    claims = claims.map((c) => (c.claimId === next.claimId ? { ...c, placed: pass, missed: !pass, measured: true } : c));
  }
  const b = bracket(claims, UX.edges);
  return { clicks, untested: b.unresolved.size, above: b.above.size, reached: [...UX.targets].filter((t) => claims.find((c) => c.claimId === t)!.known) };
}

/** Every set of ideas a learner could hold: closed under premises (holding an idea means holding what it rests on). */
function allStates(): Set<string>[] {
  const out: Set<string>[] = [];
  const order = UX.ids.toReversed(); // premises before what rests on them
  const walk = (i: number, held: Set<string>) => {
    if (i === order.length) return void out.push(new Set(held));
    const id = order[i]!;
    walk(i + 1, held);
    if (UX.rests[id]!.every((p) => held.has(p))) {
      held.add(id);
      walk(i + 1, held);
      held.delete(id);
    }
  };
  walk(0, new Set());
  return out;
}

describe("bracketing the learner's edge", () => {
  it("bisects a chain: at most ⌈log₂(n+1)⌉ clicks to find the edge wherever it is", () => {
    for (const n of [3, 4, 7]) {
      const ids = ["T", ...Array.from({ length: n }, (_, i) => `c${i + 1}`)];
      const edges = ids.slice(1).map((id, i) => e(id, ids[i]!));
      const bound = Math.ceil(Math.log2(n + 1));
      for (let edge = 0; edge <= n; edge++) {
        // Holds c(edge+1)…cn (the bottom of the chain), not above.
        const holds = new Set(ids.slice(edge + 1));
        let claims = fresh(ids, new Set(["T"]));
        const tally = new Map<string, { cards: number; passes: number; misses: number }>();
        let clicks = 0;
        for (let next = pickMeasure({ claims, edges, tally }); next; next = pickMeasure({ claims, edges, tally })) {
          clicks++;
          const pass = holds.has(next.claimId);
          const t = tally.get("T") ?? { cards: 0, passes: 0, misses: 0 };
          tally.set("T", { cards: t.cards + 1, passes: t.passes + (pass ? 1 : 0), misses: t.misses + (pass ? 0 : 1) });
          claims = claims.map((c) => (c.claimId === next.claimId ? { ...c, placed: pass, missed: !pass } : c));
        }
        expect(clicks).toBeLessThanOrEqual(bound);
        expect(bracket(claims, edges).unresolved.size).toBe(0);
      }
    }
  });

  it("never asks about a target, and a miss marks what rests on it as past the edge", () => {
    const claims = fresh(["T", "A", "B"], new Set(["T"])).map((c) => (c.claimId === "B" ? { ...c, missed: true } : c));
    const edges = [e("A", "T"), e("B", "A")];
    const b = bracket(claims, edges);
    expect(b.above).toEqual(new Set(["A", "T"]));
    expect(b.unresolved.size).toBe(0);
    expect(pickMeasure({ claims, edges, tally: new Map() })).toBeNull();
  });

  it("stops at a placed claim: what's under it is covered, not asked, not planned", () => {
    const claims = fresh(["T", "A", "B"], new Set(["T"])).map((c) => (c.claimId === "A" ? { ...c, placed: true } : c));
    const b = bracket(claims, [e("A", "T"), e("B", "A")]);
    expect(b.covered).toEqual(new Set(["B"]));
    expect(b.unresolved.size).toBe(0);
  });

  it("is due to probe a target only on a placed direct part, never on a leaf pass or with a direct miss", () => {
    const edges = [e("A", "T"), e("B", "A")];
    const base = fresh(["T", "A", "B"], new Set(["T"]));
    expect(probeDue(base, edges, new Set())).toBeNull();
    expect(probeDue(base.map((c) => (c.claimId === "B" ? { ...c, placed: true } : c)), edges, new Set())).toBeNull();
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, placed: true } : c)), edges, new Set())).toBe("T");
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, placed: true } : c)), edges, new Set(["T"]))).toBeNull();
    // All direct parts already known (a returning expert): due at once.
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, known: true } : c)), edges, new Set())).toBe("T");
    // A leaf target has nothing to vouch for it: it's taught, not probed cold.
    expect(probeDue(fresh(["T"], new Set(["T"])), [], new Set())).toBeNull();
  });

  it("on the reported chat's graph: the expert settles both targets in writing after a few clicks", () => {
    const expert = simulate(pickMeasure, new Set(UX.ids));
    expect(expert.reached).toEqual(["visual", "ux"]);
    expect(expert.clicks).toBeLessThanOrEqual(3);
  });

  it("on the reported chat's graph: fewer untested than shallow-first on average, never worse by more than 2, and strictly better at the bottom", () => {
    const states = allStates();
    // 1,536 ways to hold the parts, plus which of the targets on top of them are held too.
    expect(states.length).toBe(1617);
    let sumB = 0;
    let sumS = 0;
    const losses: { holds: string[]; bisect: number; shallow: number }[] = [];
    for (const holds of states) {
      const b = simulate(pickMeasure, holds).untested;
      const s = simulate(shallowFirst, holds).untested;
      sumB += b;
      sumS += s;
      if (b > s) losses.push({ holds: [...holds].toSorted(), bisect: b, shallow: s });
    }
    expect(sumB).toBeLessThan(sumS);
    // On this graph it's never worse in any state. A heuristic can beat a worst-case picker on some graph, so a
    // future loss would show here, listed, rather than slip through.
    expect(losses).toEqual([]);
    const knowsNothing = new Set<string>();
    const leavesOnly = new Set(["attn", "tasks", "wm", "prox", "expect"]);
    expect(simulate(pickMeasure, knowsNothing).untested).toBeLessThan(simulate(shallowFirst, knowsNothing).untested);
    expect(simulate(pickMeasure, leavesOnly).untested).toBeLessThan(simulate(shallowFirst, leavesOnly).untested);
  }, 20_000);
});
