import type { ChatView, MilestoneView, OutlineMilestone, TreeIdea, TreeView } from "@lati/contracts";
import { celebration } from "./celebration.ts";
import { describe, expect, it } from "vitest";
import {
  defaultMilestone,
  deriveStates,
  furtherOn,
  joinNames,
  moreToGo,
  nextUp,
  outlineDependents,
  outlineStart,
  readyNow,
  readySet,
  restsOn,
  selectedMilestone,
  unlockedBy,
  unlocks,
} from "./tree.ts";
import { connectedPath, focusGraph, focusIdea, fullGraph } from "./planGraph.ts";
import { layoutBranch, overlaps, type Rect } from "./treeLayout.ts";

const idea = (id: string, state: TreeIdea["state"], premiseIds: string[] = [], extra: Partial<TreeIdea> = {}): TreeIdea => ({
  id,
  name: id,
  statement: `${id} statement`,
  state,
  from: null,
  milestone: false,
  premiseIds,
  selfReported: false,
  ...extra,
});

// The Typography branch from the mockup: x-height unblocks Pairing and Leading; Line height also needs Line length.
const branch: TreeIdea[] = [
  idea("type", "locked", ["tscale", "lhl", "weight", "pairing"], { milestone: true }),
  idea("tscale", "locked", ["ratios", "roles"]),
  idea("lhl", "locked", ["length", "leading"]),
  idea("weight", "locked", ["vh"]),
  idea("pairing", "locked", ["xh"]),
  idea("ratios", "now", ["vh"]),
  idea("roles", "locked", ["vh"]),
  idea("length", "locked", ["read"]),
  idea("leading", "locked", ["xh"]),
  idea("xh", "ready"),
  idea("vh", "known", [], { from: "hier" }),
  idea("read", "known"),
];

describe("readiness", () => {
  it("is one rule: not held or aside, and everything under it held", () => {
    expect([...readySet(branch)].toSorted()).toEqual(["length", "ratios", "roles", "weight", "xh"]);
    const states = deriveStates(branch);
    // The server's "locked" is overridden where the rule says ready; "now" and known stay as they are.
    expect(states.get("weight")).toBe("ready");
    expect(states.get("ratios")).toBe("now");
    expect(states.get("vh")).toBe("known");
    expect(states.get("tscale")).toBe("locked");
  });

  it("counts placed ideas as held and never readies an aside one", () => {
    const ideas = [idea("a", "placed"), idea("b", "locked", ["a"]), idea("c", "aside"), idea("d", "locked", ["c"])];
    expect([...readySet(ideas)]).toEqual(["b"]);
  });

  it("the filter shows ready ideas, without the one being learned or the milestone", () => {
    expect(readyNow(branch).map((i) => i.id)).toEqual(["weight", "roles", "length", "xh"]);
    const done = [idea("m", "locked", ["a"], { milestone: true }), idea("a", "known")];
    expect(readyNow(done)).toEqual([]);
  });
});

describe("the sheet", () => {
  it("finds immediate unlocks by diffing the ready set", () => {
    expect(unlocks(branch, "xh").map((i) => i.id)).toEqual(["pairing", "leading"]);
    // Line length alone doesn't unblock Line height: Leading is still missing.
    expect(unlocks(branch, "length").map((i) => i.id)).toEqual([]);
  });

  it("keeps further-on apart from the unlocks, with what else each needs", () => {
    const further = furtherOn(branch, "xh");
    expect(further.map((f) => f.idea.id)).toEqual(["lhl"]);
    expect(further[0]!.alsoNeeds.map((i) => i.id)).toEqual(["length", "leading"]);
    // The milestone itself is "Towards", never "Further on".
    expect(furtherOn(branch, "weight").map((f) => f.idea.id)).toEqual([]);
  });

  it("the filter, node states and the sheet agree", () => {
    const states = deriveStates(branch);
    for (const i of readyNow(branch)) expect(states.get(i.id)).toBe("ready");
    for (const u of unlocks(branch, "xh")) expect(states.get(u.id)).toBe("locked");
  });

  it("says the milestone's check comes next when the last idea unlocks it", () => {
    const small = [idea("m", "locked", ["a", "b"], { milestone: true }), idea("a", "known"), idea("b", "ready")];
    expect(unlocks(small, "b").map((i) => i.id)).toEqual(["m"]);
    expect(moreToGo(small)).toBe(1);
  });

  it("lists what it rests on, and lights those edges and the way up", () => {
    expect(restsOn(branch, "lhl").map((i) => i.id)).toEqual(["length", "leading"]);
    const lit = connectedPath(branch.flatMap((i) => i.premiseIds.map((p): [string, string] => [p, i.id])), "xh");
    expect(lit.has("xh>pairing")).toBe(true);
    expect(lit.has("leading>lhl")).toBe(true);
    expect(lit.has("pairing>type")).toBe(true);
    expect(lit.has("read>length")).toBe(false);
  });
});

const ms = (key: string, state: MilestoneView["state"], after: string[] = [], waitsOn: string[] = [], order = 0): MilestoneView => ({
  key,
  claimId: null,
  name: key.toUpperCase(),
  statement: "",
  canDo: `do ${key}`,
  preview: [],
  after,
  waitsOn,
  state,
  step: null,
  ideas: 0,
  known: 0,
  factsPlanned: null,
  factsOnly: false,
  facts: null,
  factSets: [],
  reachedAt: null,
  order,
});

const tree = (milestones: MilestoneView[], capstone: TreeView["capstone"] = null): TreeView => ({
  subject: "S",
  capstone,
  milestones,
  branches: {},
  paused: true,
  reached: milestones.filter((m) => m.state === "reached").length,
  kept: milestones.filter((m) => m.state !== "dropped").length,
});

describe("lesson celebrations", () => {
  function view(step: "waiting" | "preview" | "saved", ideas = branch) {
    const learned = { name: "x-height", branch: "type" };
    const card = { id: "answer", claimIds: ["xh"], learned: step === "saved" ? learned : undefined };
    const plan = tree([{ ...ms("type", "current"), known: 2, ideas: 10 }]);
    plan.branches.type = ideas;
    return {
      chat: { id: "chat" },
      messages: [{ id: "lesson", parts: [{ type: "card", card }] }],
      goal: { goal: { stage: "teach" }, tree: plan },
      job: step === "preview" ? { preview: { cardId: card.id, learning: learned } } : null,
    } as ChatView;
  }

  it("uses the original branch for unlocks, once even if the tutor finishes immediately", () => {
    const saved = view("saved", branch.map((i) => i.id === "xh" ? { ...i, state: "known" } : i));
    const preview = view("preview");
    const event = celebration(view("waiting"), preview);
    expect(event).toMatchObject({ kind: "idea", next: "pairing", extra: 1, covered: 3 });
    expect(celebration(view("waiting"), saved)).toEqual(event);
    expect(celebration(preview, preview)).toBeNull();
    expect(celebration(preview, saved)).toBeNull();
    expect(celebration(saved, saved)).toBeNull();
    expect(celebration(preview, view("waiting"))).toBeNull();
  });

  it("does not inflate the count for a placed or borrowed idea or invent an unlock", () => {
    for (const i of [idea("xh", "placed"), idea("xh", "now", [], { from: "other" })]) {
      expect(celebration(view("waiting", [i]), view("saved"))).toMatchObject({ covered: 2, next: undefined });
    }
  });

  it("celebrates reaching a milestone or finishing a goal once, never wrapping up early", () => {
    const after = view("waiting");
    after.goal!.tree!.milestones[0] = { ...ms("type", "reached"), reachedAt: "today" };
    expect(celebration(view("waiting"), after)).toEqual({ kind: "milestone", key: "type" });
    expect(celebration(after, after)).toBeNull();
    after.goal!.goal.stage = "done";
    after.goal!.outcome = { closedReason: "wrapped", ideas: 1, milestones: [], capstone: null, startedAt: null, closedAt: null };
    expect(celebration(view("waiting"), after)).toBeNull();
    after.goal!.outcome.closedReason = "reached";
    expect(celebration(view("waiting"), after)).toEqual({ kind: "goal" });
    expect(celebration(after, after)).toBeNull();
  });
});

describe("Plan views", () => {
  const current = { ...ms("type", "current", ["hier"]), claimId: "type" };

  it("focuses the selection, then the current idea, then a ready idea or the milestone check", () => {
    expect(focusIdea(branch, "leading")?.id).toBe("leading");
    expect(focusIdea(branch, "gone")?.id).toBe("ratios");
    expect(focusIdea(branch.filter((i) => i.id !== "ratios"))?.id).toBe("weight");
    expect(focusIdea(branch.map((i) => ({ ...i, state: "known" })))?.id).toBe("type");
    expect(focusIdea([])).toBeUndefined();
  });

  it("shows only direct prerequisites and dependents without carrying lesson statements", () => {
    const graph = focusGraph(current, branch, "ratios");
    expect(graph.edges).toEqual([["ratios", "tscale"], ["vh", "ratios"]]);
    expect(graph.nodes.map((n) => n.id)).toEqual(["tscale", "ratios", "vh"]);
    expect(graph.nodes.find((n) => n.id === "ratios")).toMatchObject({ label: "Learning now" });
    expect(graph.nodes.every((n) => !("statement" in n))).toBe(true);
  });

  it("shares borrowed ideas, omits dropped branches and links terminal milestones to the final task", () => {
    const owner = { ...ms("hier", "reached"), claimId: "hier" };
    const plan = tree([current, owner, ms("later", "waiting", ["type"]), ms("extra", "ready"), ms("gone", "dropped")],
      { claimId: "final", name: "Final", canDo: "", state: "locked", misses: 0 });
    plan.branches = { type: branch, hier: [idea("vh", "known"), idea("hier", "known", ["vh"], { milestone: true })],
      gone: [idea("hidden", "locked")] };
    const graph = fullGraph(plan, current, "ratios");
    expect(graph.center).toBe("ratios");
    expect(graph.nodes.filter((n) => n.id === "vh").map((n) => n.branch)).toEqual(["hier"]);
    expect(graph.nodes.some((n) => n.branch === "gone")).toBe(false);
    expect(graph.edges).toContainEqual(["hier", "type"]);
    expect(graph.edges).toContainEqual(["type", "milestone:later"]);
    expect(graph.edges.filter(([, end]) => end === "final")).toEqual([["milestone:later", "final"], ["milestone:extra", "final"]]);
    expect(fullGraph(plan, current, "missing").center).toBe("type");
  });

  it("traces both directions without lighting sibling paths or looping on a cycle", () => {
    const lit = connectedPath([["a", "b"], ["b", "c"], ["b", "sibling"], ["c", "d"], ["d", "e"], ["e", "d"]], "c");
    expect(lit).toEqual(new Set(["a>b", "b>c", "c>d", "d>e", "e>d"]));
  });
});

describe("milestones", () => {
  const t = tree([
    ms("hier", "reached", [], [], 0),
    ms("type", "reached", ["hier"], [], 1),
    ms("color", "reached", ["hier"], [], 2),
    ms("comp", "ready", ["type", "color"], [], 3),
    ms("flow", "ready", [], [], 4),
    ms("a11y", "waiting", ["comp"], ["comp"], 5),
    ms("tok", "dropped", [], [], 6),
  ]);

  it("offers the first ready milestone, or the final task once it's open", () => {
    expect(nextUp(t)).toMatchObject({ kind: "milestone", milestone: { key: "comp" } });
    const done = tree([ms("a", "reached"), ms("b", "reached", [], [], 1)], { claimId: "c", name: "C", canDo: "", state: "open", misses: 0 });
    expect(nextUp(done)).toEqual({ kind: "capstone" });
    expect(nextUp(tree([ms("a", "stuck")]))).toBeNull();
  });

  it("names what reaching one unlocked", () => {
    expect(unlockedBy(t, "type").map((m) => m.key)).toEqual(["comp"]);
    expect(unlockedBy(t, "hier").map((m) => m.key)).toEqual([]);
  });

  it("keeps the picked milestone while it's kept, else falls back to the default", () => {
    expect(selectedMilestone(t, "flow")?.key).toBe("flow");
    expect(selectedMilestone(t, "tok")?.key).toBe("comp");
    expect(selectedMilestone(t, null)?.key).toBe("comp");
    expect(selectedMilestone(tree([ms("a", "dropped")]), "a")).toBeNull();
  });

  it("opens the plan on the current milestone, else a stuck one, else the next", () => {
    expect(defaultMilestone(t)).toBe("comp");
    expect(defaultMilestone(tree([ms("a", "ready"), ms("b", "stuck", [], [], 1)]))).toBe("b");
    expect(defaultMilestone(tree([ms("a", "reached"), ms("b", "current", [], [], 1)]))).toBe("b");
  });
});

describe("the outline card", () => {
  const om = (key: string, after: string[] = []): OutlineMilestone => ({ key, name: key, statement: "", canDo: "", preview: [], after });
  const outline = [om("hier"), om("type", ["hier"]), om("color", ["hier"]), om("comp", ["type", "color"]), om("flow")];

  it("names everything that comes after an unticked milestone, once", () => {
    const all = new Set(outline.map((m) => m.key));
    expect(outlineDependents(outline, "hier", all).map((m) => m.key)).toEqual(["type", "color", "comp"]);
    expect(outlineDependents(outline, "flow", all)).toEqual([]);
    expect(outlineDependents(outline, "hier", new Set(["hier", "color"])).map((m) => m.key)).toEqual(["color"]);
  });

  it("starts at the first ticked milestone that waits on nothing ticked", () => {
    expect(outlineStart(outline, new Set(outline.map((m) => m.key)))).toBe("hier");
    expect(outlineStart(outline, new Set(["type", "comp"]))).toBe("type");
  });
});

describe("words", () => {
  it("joins names", () => {
    expect(joinNames(["A"])).toBe("A");
    expect(joinNames(["A", "B"])).toBe("A and B");
    expect(joinNames(["A", "B", "C"])).toBe("A, B and C");
  });
});

describe("layout", () => {
  const box = (w: number, h: number) => ({ w, h });

  const noOverlaps = (rects: Rect[]) => {
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) expect(overlaps(rects[i]!, rects[j]!), `${i} and ${j}`).toBe(false);
  };

  it("keeps a branching seven-milestone map readable from left to right", () => {
    const plan = tree([ms("a", "current"), ms("b", "waiting", ["a"]), ms("c", "waiting", ["a"]), ms("d", "ready"),
      ms("e", "waiting", ["b"]), ms("f", "waiting", ["c", "e"]), ms("g", "waiting", ["a"])]);
    const graph = fullGraph(plan, plan.milestones[0]!);
    const ids = graph.nodes.map((n) => n.id);
    const size = (id: string) => box(224, id.endsWith("b") ? 130 : 90);
    const lay = layoutBranch(ids, graph.edges, size, { direction: "LR", ranksep: 95, nodesep: 32 });
    noOverlaps(ids.map((id) => ({ ...lay.pos.get(id)!, ...size(id) })));
    for (const [a, b] of graph.edges) expect(lay.pos.get(a)!.x).toBeLessThan(lay.pos.get(b)!.x);
  });

  it("lays out a 25-idea branch with no overlaps, premises above", () => {
    const ids = ["root", ...Array.from({ length: 25 }, (_, i) => `i${i}`)];
    const edges: [string, string][] = [];
    for (let i = 0; i < 25; i++) {
      edges.push([`i${i}`, i < 4 ? "root" : `i${Math.floor(i / 3)}`]);
      if (i > 6 && i % 4 === 0) edges.push([`i${i}`, `i${i - 5}`]);
    }
    const size = (id: string) => (id === "root" ? box(180, 60) : box(90 + (id.length % 3) * 20, 30 + (Number(id.slice(1)) % 2) * 16));
    const lay = layoutBranch(ids, edges, size);
    const rects = ids.map((id) => ({ ...lay.pos.get(id)!, ...size(id) }));
    noOverlaps(rects);
    // Top to bottom: every premise sits above what rests on it.
    for (const [a, b] of edges) expect(lay.pos.get(a)!.y).toBeLessThan(lay.pos.get(b)!.y);
    expect(lay.edges).toHaveLength(edges.length);
  });
});
