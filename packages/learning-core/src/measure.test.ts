import { describe, expect, it } from "vitest";
import { MAX_MEASURE_QUESTIONS, type GoalClaimState } from "./learning.ts";
import { beliefs, bracket, pickMeasure, placeIdeas, probeDue, type Click } from "./measure.ts";

const e = (premiseId: string, claimId: string) => ({ premiseId, claimId });

/** The milestone of the chat that was placed by two unsure clicks. */
const RESTS: Record<string, string[]> = {
  milestone: ["manual", "gc", "rust", "views", "origins", "linear"],
  manual: ["dangling"],
  gc: ["dangling"],
  rust: ["ownership", "aliasing"],
  views: ["ownership", "aliasing"],
  origins: ["dangling", "ownership"],
  linear: ["ownership"],
  ownership: ["stack"],
  aliasing: ["dangling", "race"],
  dangling: ["stack"],
  race: [],
  stack: [],
};
const graph = { ids: Object.keys(RESTS), edges: Object.entries(RESTS).flatMap(([c, ps]) => ps.map((p) => e(p, c))), targets: new Set(["milestone"]) };

const fresh = (ids: string[], targets: Set<string>): GoalClaimState[] =>
  ids.map((claimId) => ({ claimId, target: targets.has(claimId), known: false, parked: false }));

function measure(over: { ids: string[]; edges: ReturnType<typeof e>[]; targets: Set<string> }, answer: (id: string, nth: number) => Click, cap = MAX_MEASURE_QUESTIONS) {
  const clicks = new Map<string, Click[]>();
  const asked: string[] = [];
  for (;;) {
    const placed = placeIdeas(over.ids.filter((id) => !over.targets.has(id)).map((claimId) => ({ claimId, known: false, clicks: clicks.get(claimId) ?? [] })), over.edges);
    const claims = fresh(over.ids, over.targets).map((c) => ({ ...c, placed: !!placed.get(c.claimId)?.held, missed: !!placed.get(c.claimId)?.missed }));
    const next = asked.length < cap ? pickMeasure(claims, over.edges, placed) : null;
    if (!next) {
      const { covered, unresolved } = bracket(claims, over.edges);
      return { asked, unresolved, reliedOn: new Set([...claims.filter((c) => c.placed).map((c) => c.claimId), ...covered]) };
    }
    const before = clicks.get(next) ?? [];
    clicks.set(next, [...before, answer(next, before.length)]);
    asked.push(next);
  }
}

const honest = (holds: ReadonlySet<string>) => (id: string): Click => ({ pass: holds.has(id), confidence: 5 });

function allStates(): Set<string>[] {
  const out: Set<string>[] = [];
  const order = graph.ids.slice(1).toReversed();
  const walk = (i: number, held: Set<string>) => {
    if (i === order.length) return void out.push(new Set(held));
    const id = order[i]!;
    walk(i + 1, held);
    if (RESTS[id]!.every((p) => held.has(p))) {
      held.add(id);
      walk(i + 1, held);
      held.delete(id);
    }
  };
  walk(0, new Set());
  return out;
}

describe("bracketing the learner's edge", () => {
  it("finds the edge of a chain wherever it is, without asking about everything", () => {
    const ids = ["T", ...Array.from({ length: 8 }, (_, i) => `c${i + 1}`)];
    const chain = { ids, edges: ids.slice(1).map((id, i) => e(id, ids[i]!)), targets: new Set(["T"]) };
    let total = 0;
    for (let edge = 0; edge <= 8; edge++) {
      const holds = new Set(ids.slice(edge + 1));
      const found = measure(chain, honest(holds));
      expect(found.reliedOn).toEqual(holds);
      total += found.asked.length;
    }
    expect(total / 9).toBeLessThan(6);
  });

  it("reads each idea exactly as a count over every possible state of knowledge would", () => {
    const edges = [e("a", "b"), e("a", "c"), e("b", "d"), e("c", "d"), e("x", "d")];
    const odds = new Map([["a", 1], ["b", 4.5], ["c", 0.125], ["d", 2], ["x", 1]]);
    const ids = [...odds.keys()];
    let all = 0;
    const held = new Map(ids.map((id) => [id, 0]));
    for (let mask = 0; mask < 2 ** ids.length; mask++) {
      const has = (id: string) => (mask & (1 << ids.indexOf(id))) !== 0;
      const ready = (id: string) => edges.every((l) => l.claimId !== id || has(l.premiseId));
      if (ids.some((id) => has(id) && !ready(id))) continue;
      const w = ids.reduce((p, id) => p * (has(id) ? 0.7 * odds.get(id)! : ready(id) ? 0.3 : 1), 1);
      all += w;
      for (const id of ids) if (has(id)) held.set(id, held.get(id)! + w);
    }
    for (const [id, p] of beliefs(odds, edges)) expect(p).toBeCloseTo(held.get(id)! / all, 10);
  });

  it("never asks about a target, and a miss marks what rests on it as past the edge", () => {
    const claims = fresh(["T", "A", "B"], new Set(["T"])).map((c) => (c.claimId === "B" ? { ...c, missed: true } : c));
    const edges = [e("A", "T"), e("B", "A")];
    const b = bracket(claims, edges);
    expect(b.above).toEqual(new Set(["A", "T"]));
    expect(b.unresolved.size).toBe(0);
    expect(pickMeasure(claims, edges, new Map())).toBeNull();
  });

  it("stops at a placed claim: what's under it is covered, not asked, not planned", () => {
    const claims = fresh(["T", "A", "B"], new Set(["T"])).map((c) => (c.claimId === "A" ? { ...c, placed: true } : c));
    const b = bracket(claims, [e("A", "T"), e("B", "A")]);
    expect(b.covered).toEqual(new Set(["B"]));
    expect(b.unresolved.size).toBe(0);
  });

  it("is due to probe a target only once half its direct parts are held, never on a leaf pass or with a direct miss", () => {
    const edges = [e("A", "T"), e("B", "A")];
    const base = fresh(["T", "A", "B"], new Set(["T"]));
    expect(probeDue(base, edges, new Set())).toBeNull();
    expect(probeDue(base.map((c) => (c.claimId === "B" ? { ...c, placed: true } : c)), edges, new Set())).toBeNull();
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, placed: true } : c)), edges, new Set())).toBe("T");
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, placed: true } : c)), edges, new Set(["T"]))).toBeNull();
    expect(probeDue(base.map((c) => (c.claimId === "A" ? { ...c, known: true } : c)), edges, new Set())).toBe("T");
    expect(probeDue(fresh(["T"], new Set(["T"])), [], new Set())).toBeNull();
    const wide = [e("A", "T"), e("B", "T"), e("C", "T")];
    const held = (...ids: string[]) => fresh(["T", "A", "B", "C"], new Set(["T"])).map((c) => (ids.includes(c.claimId) ? { ...c, placed: true } : c));
    expect(probeDue(held("A"), wide, new Set())).toBeNull();
    expect(probeDue(held("A", "B"), wide, new Set())).toBe("T");
  });

  it("never relies on an idea they don't hold when every answer is honest, and leaves little unasked", () => {
    const states = allStates();
    let unasked = 0;
    for (const holds of states) {
      const found = measure(graph, honest(holds));
      expect([...found.reliedOn].filter((id) => !holds.has(id))).toEqual([]);
      unasked += found.unresolved.size;
    }
    expect(unasked / states.length).toBeLessThan(2);
  });

  describe("on the chat that was placed by two unsure clicks", () => {
    it("two right but unsure clicks near the top don't stand in for the basics", () => {
      const right: Click[] = [{ pass: true, confidence: 3 }];
      const placed = placeIdeas(
        graph.ids.slice(1).map((claimId) => ({ claimId, known: false, clicks: claimId === "manual" || claimId === "aliasing" ? right : [] })),
        graph.edges,
      );
      expect([...placed].filter(([, p]) => p.held)).toEqual([]);
    });

    it("finds the missing base under someone who gets the famous parts right", () => {
      const found = measure(graph, (id) => ({ pass: ["manual", "aliasing", "gc", "race"].includes(id), confidence: 3 }));
      expect(found.asked).toContain("stack");
      expect(found.reliedOn.has("stack")).toBe(false);
      expect(found.reliedOn.has("dangling")).toBe(false);
    });

    it("recovers from one slip by an expert", () => {
      const found = measure(graph, (id, nth) => ({ pass: !(id === "ownership" && nth === 0), confidence: 5 }));
      expect(found.asked.filter((id) => id === "ownership")).toHaveLength(2);
      expect(found.reliedOn.has("stack")).toBe(true);
    });

    it("takes \"I don't know\" at its word, and a wrong pick on a basic idea twice", () => {
      const asked = (confidence: number | null) => measure(graph, () => ({ pass: false, confidence })).asked;
      expect(new Set(asked(null)).size).toBe(asked(null).length);
      expect(asked(5).length).toBeGreaterThan(asked(null).length);
    });
  });
});
