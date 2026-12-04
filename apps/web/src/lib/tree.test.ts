import type { MilestoneView, OutlineMilestone, TreeIdea, TreeView } from "@lati/contracts";
import { describe, expect, it } from "vitest";
import {
  defaultMilestone,
  deriveStates,
  furtherOn,
  joinNames,
  litEdges,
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
import { composePlan, layoutBranch, milestoneArc, overlaps, type Rect } from "./treeLayout.ts";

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

  it("the strip is the ready ideas, without the one being learned or the milestone", () => {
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

  it("chips, node states and the sheet agree", () => {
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
    const lit = litEdges(branch, "xh");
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

  it.each([6, 10])("keeps %i milestones, the capstone and the panel apart", (n) => {
    const milestones = Array.from({ length: n }, (_, i) => ({ key: `m${i}`, size: box(110 + (i % 3) * 30, 48 + (i % 2) * 20) }));
    const plan = composePlan({ capstone: box(420, 64), milestones, dropped: box(200, 18), panel: box(700, 400) });
    const rects: Rect[] = [plan.cap!, ...plan.milestones.values(), plan.dropped!, plan.panel];
    noOverlaps(rects);
    expect(new Set([...plan.milestones.values()].map((m) => m.row)).size).toBe(Math.ceil(n / 6));
    for (const r of rects) {
      expect(r.x - r.w / 2).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w / 2).toBeLessThanOrEqual(plan.width);
      expect(r.y + r.h / 2).toBeLessThanOrEqual(plan.height);
    }
    // The stem meets the first row above it, below the capstone.
    expect(plan.lineY).toBeGreaterThan(plan.cap!.y + plan.cap!.h / 2);
  });

  it("draws same-row arcs under the stem's bar, never across it", () => {
    const milestones = Array.from({ length: 6 }, (_, i) => ({ key: `m${i}`, size: box(110 + (i % 3) * 60, 40 + (i % 2) * 30) }));
    for (const capstone of [box(420, 64), null]) {
      const plan = composePlan({ capstone, milestones, dropped: null, panel: box(700, 400) });
      const row = [...plan.milestones.values()].filter((m) => m.row === 0);
      let peak = Infinity;
      for (const a of row)
        for (const b of row) {
          if (a === b) continue;
          // "M x0,y0 C x1,y1 x2,y2 x3,y3": sample the cubic's y.
          const ys = milestoneArc(a, b).match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2 === 1);
          for (let t = 0; t <= 1; t += 0.05) {
            const u = 1 - t;
            peak = Math.min(peak, u ** 3 * ys[0]! + 3 * u * u * t * ys[1]! + 3 * u * t * t * ys[2]! + t ** 3 * ys[3]!);
          }
        }
      expect(peak).toBeGreaterThan(plan.lineY);
      if (plan.cap) expect(plan.lineY).toBeGreaterThan(plan.cap.y + plan.cap.h / 2);
      expect(peak).toBeGreaterThan(0);
    }
  });

  it("lays out a 25-idea branch with no overlaps, premises below", () => {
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
    // Bottom to top: every premise sits below what rests on it.
    for (const [a, b] of edges) expect(lay.pos.get(a)!.y).toBeGreaterThan(lay.pos.get(b)!.y);
    expect(lay.edges).toHaveLength(edges.length);
  });
});
