import type { GraphFactView, GraphView } from "@lati/contracts";

/** Up to this many facts of a set are drawn one by one; a bigger set is a single node that opens. */
export const FACTS_DRAWN_APART = 4;

export interface FactNode {
  /** `fact:<id>` or `set:<id>`. */
  id: string;
  name: string;
  topicId: string;
  facts: GraphFactView[];
  /** The ideas on the map that use any of them. */
  claimIds: string[];
  held: number;
  due: boolean;
}

export interface FactEdge {
  factNode: string;
  claimId: string;
}

export const isFactNode = (id: string): boolean => id.startsWith("fact:") || id.startsWith("set:");

export function factNodes(view: Pick<GraphView, "facts" | "collections" | "nodes">): FactNode[] {
  const onMap = new Set(view.nodes.map((n) => n.id));
  const bySet = new Map<string, GraphFactView[]>();
  for (const f of view.facts) {
    const list = bySet.get(f.collectionId);
    if (list) list.push(f);
    else bySet.set(f.collectionId, [f]);
  }
  const node = (id: string, name: string, topicId: string, facts: GraphFactView[]): FactNode => ({
    id,
    name,
    topicId,
    facts,
    claimIds: [...new Set(facts.flatMap((f) => f.claimIds))].filter((c) => onMap.has(c)),
    held: facts.filter((f) => f.state === "held").length,
    due: facts.some((f) => f.due),
  });
  return view.collections.flatMap((c) => {
    const facts = bySet.get(c.id) ?? [];
    const topicId = c.topicId ?? "other";
    if (facts.length === 0) return [];
    if (facts.length > FACTS_DRAWN_APART) return [node(`set:${c.id}`, c.name, topicId, facts)];
    return facts.map((f) => node(`fact:${f.id}`, `${f.cue} · ${f.answer}`, topicId, [f]));
  });
}

export const factEdges = (nodes: readonly FactNode[]): FactEdge[] => nodes.flatMap((n) => n.claimIds.map((claimId) => ({ factNode: n.id, claimId })));

/** The node a fact is drawn in: its own, or its set's. */
export const nodeOfFact = (nodes: readonly FactNode[], factId: string): FactNode | null => nodes.find((n) => n.facts.some((f) => f.id === factId)) ?? null;

/** What lights up with a chosen fact or set. A single fact in a big set lights only the ideas that use that one. */
export function factTrail(node: FactNode, factId: string | null): Set<string> {
  const fact = factId ? node.facts.find((f) => f.id === factId) : undefined;
  return new Set([node.id, ...(fact ? node.claimIds.filter((c) => fact.claimIds.includes(c)) : node.claimIds)]);
}
