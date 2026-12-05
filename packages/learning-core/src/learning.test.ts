import { describe, expect, it } from "vitest";
import { depthsFromTargets, normalizeStatement, premisesFirst, wouldCreateCycle } from "./graph.ts";
import { choiceKey } from "./tools.ts";
import {
  decideAfterCheck,
  firstSchedule,
  goalDone,
  isKnown,
  isReached,
  nextSchedule,
  planOrder,
  type GoalClaimState,
  setAsideCount,
} from "./learning.ts";
import { parseLhGraph } from "./learnharness.ts";
import { DEFAULT_PROMPTS, promptHash } from "./prompts.ts";
import { parseToolInput } from "./tools.ts";

const e = (premiseId: string, claimId: string) => ({ premiseId, claimId });
const t = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();

describe("graph rules", () => {
  const edges = [e("a", "b"), e("b", "c")];

  it("rejects loops and self edges", () => {
    expect(wouldCreateCycle(edges, "c", "a")).toBe(true);
    expect(wouldCreateCycle(edges, "a", "a")).toBe(true);
    expect(wouldCreateCycle(edges, "a", "c")).toBe(false);
  });

  it("orders premises first, keeping input order for ties", () => {
    expect(premisesFirst(["c", "b", "a", "x"], edges)).toEqual(["a", "b", "c", "x"]);
  });

  it("keeps loop members instead of dropping them", () => {
    expect(premisesFirst(["a", "b"], [e("a", "b"), e("b", "a")]).toSorted()).toEqual(["a", "b"]);
  });

  it("measures depth from targets by the longest path", () => {
    const d = depthsFromTargets(["c"], ["a", "b", "c"], edges);
    expect(Object.fromEntries(d)).toEqual({ c: 0, b: 1, a: 2 });
    // A shortcut a → c doesn't make a shallower.
    expect(depthsFromTargets(["c"], ["a", "b", "c"], [...edges, e("a", "c")]).get("a")).toBe(2);
  });

  it("keeps meaning-bearing symbols in the duplicate key", () => {
    expect(normalizeStatement("x < 0")).not.toBe(normalizeStatement("x > 0"));
    expect(normalizeStatement("f(a + b) is linear.")).not.toBe(normalizeStatement("f(a) + b is linear."));
    expect(normalizeStatement("Pi is 3.14.")).toBe(normalizeStatement("pi is 3.14"));
    expect(normalizeStatement("f'(x) = 2x")).not.toBe(normalizeStatement("f(x) = 2x"));
    expect(normalizeStatement("x'' is the second derivative")).not.toBe(normalizeStatement("x is the second derivative"));
    expect(normalizeStatement('"Energy" is conserved.')).toBe(normalizeStatement("energy is conserved"));
    expect(normalizeStatement("The 'chain rule' composes.")).toBe(normalizeStatement("the chain rule composes"));
    expect(normalizeStatement("Light travels FAST.")).toBe(normalizeStatement("light  travels fast"));
  });
});

describe("known rule", () => {
  it("needs a positive verdict that isn't a guess", () => {
    expect(isKnown([{ type: "checked_correct", confidence: 5, createdAt: t(1) }])).toBe(true);
    expect(isKnown([{ type: "checked_correct", confidence: 1, createdAt: t(1) }])).toBe(false);
    // On the 1–5 scale, 1 and 2 are guesses; 3 and up count.
    expect(isKnown([{ type: "checked_correct", confidence: 2, createdAt: t(1) }])).toBe(false);
    expect(isKnown([{ type: "checked_correct", confidence: 3, createdAt: t(1) }])).toBe(true);
    expect(isKnown([{ type: "self_reported", confidence: null, createdAt: t(1) }])).toBe(true);
  });

  it("never counts a 'Where you are' click, and reaches a target only in writing", () => {
    expect(isKnown([{ type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "measure" }])).toBe(false);
    // A later click doesn't undo what a check showed either.
    expect(
      isKnown([
        { type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "check" },
        { type: "checked_wrong", confidence: 5, createdAt: t(2), cardKind: "measure" },
      ]),
    ).toBe(true);
    expect(isReached([{ type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "check", written: false }])).toBe(false);
    expect(isReached([{ type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "probe", written: true }])).toBe(true);
    expect(isReached([{ type: "self_reported", confidence: null, createdAt: t(1), written: false }])).toBe(true);
    // A pick can't reach it, but a picked miss still undoes a written pass.
    expect(
      isReached([
        { type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "probe", written: true },
        { type: "missed", confidence: 4, createdAt: t(2), cardKind: "problem", written: false },
      ]),
    ).toBe(false);
    // A right guess picked from choices still undoes it (it isn't known), like a miss.
    expect(
      isReached([
        { type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "probe", written: true },
        { type: "recalled", confidence: 1, createdAt: t(2), cardKind: "problem", written: false },
      ]),
    ).toBe(false);
    // An old answer no card could vouch for as written doesn't reach it.
    expect(isReached([{ type: "checked_correct", confidence: 5, createdAt: t(1), cardKind: "check", written: null }])).toBe(false);
  });

  it("uses the latest verdict and ignores later 'taught' entries", () => {
    expect(
      isKnown([
        { type: "checked_correct", confidence: 5, createdAt: t(1) },
        { type: "missed", confidence: 3, createdAt: t(2) },
      ]),
    ).toBe(false);
    expect(
      isKnown([
        { type: "taught", confidence: null, createdAt: t(3) },
        { type: "recalled", confidence: 3, createdAt: t(2) },
      ]),
    ).toBe(true);
  });
});

describe("goal flow", () => {
  const s = (claimId: string, o: Partial<GoalClaimState> = {}): GoalClaimState => ({
    claimId,
    target: false,
    parked: false,
    known: false,
    measured: false,
    ...o,
  });
  // target T rests on A and B; A rests on L.
  const edges = [e("A", "T"), e("B", "T"), e("L", "A")];

  it("plans unknown claims premises first", () => {
    const claims = [s("T", { target: true }), s("A"), s("B", { known: true }), s("L", { parked: true })];
    expect(planOrder(claims, edges)).toEqual(["A", "T"]);
  });

  it("stops at a placed claim like a known one, and doesn't plan or count it", () => {
    const claims = [s("T", { target: true }), s("A", { placed: true }), s("B"), s("L")];
    expect(planOrder(claims, edges)).toEqual(["B", "T"]);
    expect(setAsideCount(claims, edges)).toBe(0);
  });

  it("doesn't plan premises of known claims", () => {
    const claims = [s("T", { target: true }), s("A", { known: true }), s("B"), s("L")];
    expect(planOrder(claims, edges)).toEqual(["B", "T"]);
  });

  it("is done when every target is known or parked", () => {
    expect(goalDone([s("T", { target: true, parked: true }), s("A")])).toBe(true);
    expect(goalDone([s("T", { target: true })])).toBe(false);
  });

  it("follows the recheck → propose → park ladder", () => {
    const base = { known: false, proposals: 0, depth: 1, isProposedPremise: false };
    expect(decideAfterCheck({ ...base, known: true, checkAttempts: 1 })).toEqual({ type: "advance" });
    expect(decideAfterCheck({ ...base, checkAttempts: 1 })).toEqual({ type: "recheck", attempt: 2 });
    expect(decideAfterCheck({ ...base, checkAttempts: 2 })).toEqual({ type: "recheck", attempt: 3 });
    expect(decideAfterCheck({ ...base, checkAttempts: 3 })).toEqual({ type: "propose_premise" });
    expect(decideAfterCheck({ ...base, checkAttempts: 4, proposals: 2 })).toEqual({ type: "park", reason: "proposals" });
    expect(decideAfterCheck({ ...base, checkAttempts: 3, depth: 4 })).toEqual({ type: "park", reason: "depth" });
    expect(decideAfterCheck({ ...base, checkAttempts: 3, isProposedPremise: true })).toEqual({ type: "park", reason: "depth" });
  });
});

describe("schedule", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const days = (iso: string) => (new Date(iso).getTime() - now.getTime()) / 86_400_000;

  it("walks 1, 3, 7, 21, 60, 60 and resets on a miss", () => {
    let s = firstSchedule(now);
    const seen = [days(s.dueAt)];
    for (let i = 0; i < 5; i++) {
      s = nextSchedule(s, true, now);
      seen.push(days(s.dueAt));
    }
    expect(seen).toEqual([1, 3, 7, 21, 60, 60]);
    expect(days(nextSchedule(s, false, now).dueAt)).toBe(1);
  });
});

describe("LearnHarness import", () => {
  it("merges repeated node lines and drops dangling or repeated chains", () => {
    const nodes = [
      { id: "n_1", name: "Packets", statement: "All network data travels as packets.", aliases: ["a"], createdAt: t(1), provenance: [{ chatId: "c1", messageId: "m1" }] },
      { id: "n_2", name: "Routing", statement: "Routers forward packets hop by hop.", aliases: [], createdAt: t(2), provenance: [] },
      { id: "n_1", name: "ignored", statement: "ignored", aliases: ["b", "a"], createdAt: t(3), provenance: [{ chatId: "c2", messageId: "" }] },
      "not json",
    ]
      .map((n) => (typeof n === "string" ? n : JSON.stringify(n)))
      .join("\n");
    const chains = [
      { id: "arg_1", premises: ["n_1"], conclusion: "n_2", provenance: [], createdAt: t(4) },
      { id: "arg_2", premises: ["n_1"], conclusion: "n_2", provenance: [], createdAt: t(5) },
      { id: "arg_3", premises: ["n_9"], conclusion: "n_2", provenance: [], createdAt: t(6) },
    ]
      .map((c) => JSON.stringify(c))
      .join("\n");

    const bundle = parseLhGraph({ nodesJsonl: nodes, chainsJsonl: chains, formatJson: null });
    expect(bundle.nodes).toHaveLength(2);
    const n1 = bundle.nodes.find((n) => n.id === "n_1")!;
    expect(n1.name).toBe("Packets");
    expect(n1.aliases).toEqual(["a", "b"]);
    expect(n1.provenance).toHaveLength(2);
    expect(bundle.chains).toEqual([{ id: "arg_1", premises: ["n_1"], conclusion: "n_2" }]);
    expect(bundle.warnings.length).toBe(2);
  });

  it("refuses a newer graph format", () => {
    expect(() => parseLhGraph({ nodesJsonl: "", chainsJsonl: null, formatJson: '{"version":2}' })).toThrow(/version 2/);
    // An odd optional field drops that field, not the node (or the chains on it).
    const odd = [
      JSON.stringify({ id: "a", statement: "A holds.", aliases: null, provenance: { chatId: "c", messageId: "m" } }),
      JSON.stringify({ id: "b", statement: "B holds.", aliases: ["Bee", 3], provenance: [{ chatId: "c", messageId: "m" }, "x"] }),
      JSON.stringify({ id: 7, statement: "No id." }),
      "not json",
    ].join("\n");
    const kept = parseLhGraph({ nodesJsonl: odd, chainsJsonl: JSON.stringify({ premises: ["a"], conclusion: "b" }), formatJson: null });
    expect(kept.nodes.map((n) => [n.id, n.aliases, n.provenance.length])).toEqual([["a", [], 0], ["b", ["Bee"], 1]]);
    expect(kept.chains).toHaveLength(1);
    expect(kept.warnings).toEqual(["nodes.jsonl: skipped 1 unreadable line.", "nodes.jsonl: skipped 1 line(s) without an id and statement."]);
  });
});

describe("tools and prompts", () => {
  it("validates tool input", () => {
    expect(() => parseToolInput("ask", { kind: "check", question: "Why?", claimIds: [] })).toThrow();
    expect(parseToolInput("ask", { kind: "check", question: "Why?", claimIds: ["c"] }).kind).toBe("check");
  });

  it("has a stable hash per prompt", () => {
    expect(promptHash(DEFAULT_PROMPTS.core.body)).toBe(promptHash(DEFAULT_PROMPTS.core.body));
    expect(promptHash("a")).not.toBe(promptHash("b"));
  });
});

describe("setAsideCount", () => {
  const st = (claimId: string, o: Partial<{ target: boolean; known: boolean; parked: boolean }> = {}) => ({ claimId, target: false, known: false, parked: false, measured: false, ...o });
  const edges = [
    { premiseId: "m", claimId: "t" },
    { premiseId: "p", claimId: "m" },
  ];
  it("counts a parked claim and what's only needed through it", () => {
    expect(setAsideCount([st("t", { target: true }), st("m", { parked: true }), st("p")], edges)).toBe(2);
  });
  it("keeps a set-aside idea listed after the target it served is known (what's only behind it isn't needed)", () => {
    expect(setAsideCount([st("t", { target: true, known: true }), st("m", { parked: true }), st("p")], edges)).toBe(1);
  });
});

describe("choiceKey", () => {
  it("treats choices that read the same as repeats", () => {
    expect(choiceKey("Yes.")).toBe(choiceKey("Yes"));
    expect(choiceKey("Yes\\.")).toBe(choiceKey("Yes."));
    expect(choiceKey("a \\* b")).toBe(choiceKey("a * b"));
    expect(choiceKey("  Forwards  it ")).toBe(choiceKey("Forwards it."));
  });
  it("keeps signs and operators that change the answer", () => {
    const distinct = (xs: string[]) => new Set(xs.map(choiceKey)).size;
    expect(distinct(["-1", "1", "+1"])).toBe(3);
    expect(distinct(["C", "C++", "C#"])).toBe(3);
    expect(distinct(["$x < 0$", "$x > 0$", "$x = 0$"])).toBe(3);
    expect(distinct(["MB", "Mb", "mb"])).toBe(3);
    expect(distinct(["`\\n`", "`n`", "`\\\\n`"])).toBe(3);
  });
});
