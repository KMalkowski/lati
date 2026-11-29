import { describe, expect, it } from "vitest";
import { layoutIslands, onTrail, pathThrough, trailOf } from "./islands.ts";

const topics = [{ id: "a" }, { id: "b" }, { id: "c" }];
// a: a chain a1 → a2 → a3 plus a fork a1 → a4, and two loose claims; b: a pair; c: one loose claim.
const nodes = [
  ...["a1", "a2", "a3", "a4", "a5", "a6"].map((id) => ({ id, topicId: "a" })),
  { id: "b1", topicId: "b" },
  { id: "b2", topicId: "b" },
  { id: "c1", topicId: "c" },
];
const edges = [
  { premiseId: "a1", claimId: "a2" },
  { premiseId: "a2", claimId: "a3" },
  { premiseId: "a1", claimId: "a4" },
  { premiseId: "b1", claimId: "b2" },
  { premiseId: "a3", claimId: "b2" },
];

describe("layoutIslands", () => {
  const layout = layoutIslands(topics, nodes, edges, 1.5);

  it("places every claim in its own topic's island", () => {
    expect(layout.nodes.size).toBe(nodes.length);
    for (const n of nodes) {
      const p = layout.nodes.get(n.id)!;
      const island = layout.islands.get(n.topicId)!;
      expect(p.topicId).toBe(n.topicId);
      expect(Math.hypot(p.x - island.x, p.y - island.y)).toBeLessThan(island.r);
    }
  });

  it("grows outward: foundations sit closer to the core than what builds on them", () => {
    const island = layout.islands.get("a")!;
    const dist = (id: string) => Math.hypot(layout.nodes.get(id)!.x - island.x, layout.nodes.get(id)!.y - island.y);
    expect(dist("a1")).toBeLessThan(dist("a2"));
    expect(dist("a2")).toBeLessThan(dist("a3"));
    expect(layout.nodes.get("a1")!.depth).toBe(0);
    expect(layout.nodes.get("a3")!.depth).toBe(2);
  });

  it("puts unlinked claims on the orbit outside the tree", () => {
    const island = layout.islands.get("a")!;
    expect(layout.nodes.get("a5")!.unlinked).toBe(true);
    expect(island.orbitR).toBeGreaterThan(island.rings.at(-1)!);
  });

  it("keeps islands apart", () => {
    const list = [...layout.islands.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [p, q] = [list[i]!, list[j]!];
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(p.r + q.r);
      }
    }
  });

  it("bundles links between topics into one bridge per pair", () => {
    expect(layout.bridges).toHaveLength(1);
    expect(layout.bridges[0]!.edges).toEqual([{ premiseId: "a3", claimId: "b2" }]);
  });

  it("is deterministic", () => {
    const again = layoutIslands(topics, nodes, edges, 1.5);
    expect([...again.nodes.values()]).toEqual([...layout.nodes.values()]);
  });

  it("handles an empty graph", () => {
    const empty = layoutIslands([], [], []);
    expect(empty.islands.size).toBe(0);
    expect(empty.bounds).toEqual({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });
});

describe("layoutIslands edge cases", () => {
  it("finishes with many separate branches", () => {
    const many = Array.from({ length: 120 }, (_, i) => [
      { id: `p${i}`, topicId: "t" },
      { id: `q${i}`, topicId: "t" },
    ]).flat();
    const pairs = Array.from({ length: 120 }, (_, i) => ({ premiseId: `p${i}`, claimId: `q${i}` }));
    const l = layoutIslands([{ id: "t" }], many, pairs);
    expect(l.nodes.size).toBe(240);
  });

  it("lays out hundreds of topics quickly and without overlap", () => {
    const n = 300;
    const ts = Array.from({ length: n }, (_, i) => ({ id: `t${i}` }));
    const ns = ts.map((t, i) => ({ id: `c${i}`, topicId: t.id }));
    const started = performance.now();
    const l = layoutIslands(ts, ns, []);
    expect(performance.now() - started).toBeLessThan(1000);
    const list = [...l.islands.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        expect(Math.hypot(list[i]!.x - list[j]!.x, list[i]!.y - list[j]!.y)).toBeGreaterThan(list[i]!.r + list[j]!.r);
      }
    }
  });

  it("keeps claims linked only to other topics on the tree, not the unlinked orbit", () => {
    const l = layoutIslands(
      [{ id: "x" }, { id: "y" }],
      [
        { id: "x1", topicId: "x" },
        { id: "y1", topicId: "y" },
        { id: "y2", topicId: "y" },
      ],
      [{ premiseId: "x1", claimId: "y1" }],
    );
    expect(l.nodes.get("x1")!.unlinked).toBe(false);
    expect(l.nodes.get("y1")!.unlinked).toBe(false);
    expect(l.nodes.get("y2")!.unlinked).toBe(true);
  });

  it("doesn't call a claim unlinked when its links were trimmed from view", () => {
    const l = layoutIslands([{ id: "x" }], [{ id: "x1", topicId: "x", hiddenLinks: true }, { id: "x2", topicId: "x" }], []);
    expect(l.nodes.get("x1")!.unlinked).toBe(false);
    expect(l.nodes.get("x2")!.unlinked).toBe(true);
  });

  it("keeps the bridge when a topic title contains a pipe", () => {
    const l = layoutIslands(
      [{ id: "s:A | B" }, { id: "s:C" }],
      [
        { id: "a", topicId: "s:A | B" },
        { id: "c", topicId: "s:C" },
      ],
      [{ premiseId: "a", claimId: "c" }],
    );
    expect(l.bridges).toHaveLength(1);
    expect([l.bridges[0]!.a, l.bridges[0]!.b].toSorted()).toEqual(["s:A | B", "s:C"]);
  });
});

describe("pathThrough", () => {
  it("collects everything upstream and downstream, across topics", () => {
    expect([...pathThrough("a2", edges)].toSorted()).toEqual(["a1", "a2", "a3", "b2"]);
    expect(pathThrough("a4", edges)).toEqual(new Set(["a4", "a1"]));
  });

  it("doesn't count a shortcut that skips the selected claim as part of its path", () => {
    const es = [
      { premiseId: "A", claimId: "B" },
      { premiseId: "B", claimId: "C" },
      { premiseId: "A", claimId: "C" },
    ];
    const t = trailOf("B", es);
    expect(es.map((e) => onTrail(t, e))).toEqual([true, true, false]);
    expect(t.direct).toEqual(new Set(["A", "C"]));
  });
});
