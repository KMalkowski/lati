import type { GraphFactView, GraphNodeView } from "@lati/contracts";
import { describe, expect, it } from "vitest";
import { factEdges, factNodes, factTrail, nodeOfFact } from "./factMap.ts";
import { layoutIslands } from "./islands.ts";

const idea = (id: string): GraphNodeView => ({ id, name: id, statement: "", status: "unknown", due: false, links: 0, topicId: "t", inGoal: false, target: false, factsOnly: false });
const fact = (id: string, collectionId: string, claimIds: string[]): GraphFactView => ({
  id, collectionId, claimIds, ask: "?", cue: id, answer: id.toUpperCase(), state: "new", due: false, score: { recalled: 0, attempts: 0, recognized: 0, choiceAttempts: 0 },
});
const view = {
  nodes: [idea("a"), idea("b")],
  collections: [{ id: "small", name: "Charges", topicId: "t" }, { id: "big", name: "Symbols", topicId: "t" }],
  facts: [fact("s1", "small", ["a"]), fact("s2", "small", ["b"]), ...["x1", "x2", "x3", "x4", "x5"].map((id, i) => fact(id, "big", i === 0 ? ["a", "b", "elsewhere"] : ["b"]))],
};

describe("facts on the map", () => {
  const nodes = factNodes(view);

  it("draws a small set fact by fact and a big one as a single node", () => {
    expect(nodes.map((n) => n.id)).toEqual(["fact:s1", "fact:s2", "set:big"]);
    expect(nodes[2]).toMatchObject({ name: "Symbols", claimIds: ["a", "b"] });
    expect(nodeOfFact(nodes, "x3")!.id).toBe("set:big");
  });

  it("lights only the ideas that use the chosen fact", () => {
    expect(factTrail(nodes[2]!, null)).toEqual(new Set(["set:big", "a", "b"]));
    expect(factTrail(nodes[2]!, "x2")).toEqual(new Set(["set:big", "b"]));
  });

  it("hangs facts outside the ideas that use them, leaving every idea on its ring", () => {
    const edges = [{ premiseId: "a", claimId: "b" }];
    const topics = [{ id: "t" }];
    const plain = layoutIslands(topics, view.nodes.map((n) => ({ id: n.id, topicId: "t" })), edges);
    const withFacts = layoutIslands(topics, [...view.nodes, ...nodes].map((n) => ({ id: n.id, topicId: "t" })), [...edges, ...factEdges(nodes).map((e) => ({ premiseId: e.claimId, claimId: e.factNode }))]);
    for (const id of ["a", "b"]) expect(withFacts.nodes.get(id)!.depth).toBe(plain.nodes.get(id)!.depth);
    expect(withFacts.nodes.get("fact:s1")!.depth).toBe(1);
    expect(withFacts.nodes.get("set:big")!.depth).toBe(2);
  });
});
