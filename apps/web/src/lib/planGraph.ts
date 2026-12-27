import type { MilestoneView, TreeIdea, TreeView } from "@lati/contracts";
import { deriveStates, edgeKey, keptMilestones, type IdeaState } from "./tree.ts";

export const ideaLabels: Record<IdeaState, string> = {
  known: "Known",
  placed: "Demonstrated",
  ready: "Ready now",
  now: "Learning now",
  locked: "Waiting",
  aside: "Set aside",
};

export const topic = (order: number) => `var(--color-topic-${order % 8})`;

export function milestoneStatus(m: MilestoneView) {
  switch (m.state) {
    case "current": return m.step === "measure" ? "Finding your level" : m.step === "expand" ? "Getting ready" : "Learning now";
    case "reached": return "Reached";
    case "ready": return m.ideas ? "Ready to continue" : "Ready to start";
    case "waiting": return "Waiting";
    case "stuck": return "Needs review";
    case "covered": return m.facts?.due ? `${m.facts.due} to recall now` : "Facts come back later";
    case "unreached": return "Not reached";
    case "dropped": return "Dropped";
  }
}

export function focusIdea(ideas: TreeIdea[], selected?: string) {
  const states = deriveStates(ideas);
  return ideas.find((i) => i.id === selected) ??
    ideas.find((i) => i.state === "now") ??
    ideas.find((i) => !i.milestone && states.get(i.id) === "ready") ??
    ideas.find((i) => i.milestone) ?? ideas[0];
}

export type PlanNode = {
  id: string;
  name: string;
  label: string;
  branch: string;
  state?: IdeaState;
  milestone?: MilestoneView;
  final?: boolean;
  /** A set of facts the idea in the middle uses. */
  facts?: boolean;
};
export type PlanGraph = { nodes: PlanNode[]; edges: [string, string][]; center: string };

function ideaNode(i: TreeIdea, m: MilestoneView, state: IdeaState): PlanNode {
  return { id: i.id, branch: m.key, name: i.name, state, label: i.milestone ? "Milestone check" : ideaLabels[state], milestone: i.milestone ? m : undefined };
}

/** One hop in either direction. A connection between two neighbours belongs on the full map. */
export function focusGraph(m: MilestoneView, ideas: TreeIdea[], center: string): PlanGraph {
  const states = deriveStates(ideas);
  const ids = new Set([center]);
  const edges: [string, string][] = [];
  for (const i of ideas) {
    for (const p of i.premiseIds) {
      if ((i.id === center || p === center) && states.has(p)) {
        ids.add(i.id);
        ids.add(p);
        edges.push([p, i.id]);
      }
    }
  }
  const nodes = ideas.filter((i) => ids.has(i.id)).map((i) => ideaNode(i, m, states.get(i.id)!));
  for (const set of m.factSets) {
    const used = set.facts.filter((f) => f.claimIds.includes(center));
    if (used.length === 0) continue;
    const id = `facts:${set.id}`;
    nodes.push({ id, branch: m.key, name: set.name, label: `${used.length} ${used.length === 1 ? "fact" : "facts"} used here`, facts: true });
    edges.push([id, center]);
  }
  return { center, edges, nodes };
}

/** Give borrowed ideas one address, preferring the owning branch. Milestone links exist
 * even before their lessons are mapped. The final task follows all terminal milestones. */
export function fullGraph(tree: TreeView, current: MilestoneView, center?: string): PlanGraph {
  const kept = keptMilestones(tree);
  const roots = new Map(kept.map((m) => [m.key, m.claimId ?? `milestone:${m.key}`]));
  const nodes = new Map<string, PlanNode>();
  const edges = new Map<string, [string, string]>();
  const add = (a: string, b: string) => {
    if (a !== b) edges.set(edgeKey(a, b), [a, b]);
  };
  for (const m of kept) {
    const ideas = tree.branches[m.key] ?? [];
    const states = deriveStates(ideas);
    for (const i of ideas) {
      if (!nodes.has(i.id) || !i.from) nodes.set(i.id, ideaNode(i, m, states.get(i.id)!));
      for (const p of i.premiseIds) add(p, i.id);
    }
  }
  const parents = new Set<string>();
  for (const m of kept) {
    const id = roots.get(m.key)!;
    nodes.set(id, { id, branch: m.key, name: m.name, label: milestoneStatus(m), milestone: m });
    for (const key of m.after) {
      const parent = roots.get(key);
      if (parent) {
        add(parent, id);
        parents.add(parent);
      }
    }
  }
  if (tree.capstone) {
    const { claimId, name } = tree.capstone;
    nodes.set(claimId, { id: claimId, name, label: "Final task", final: true, branch: "" });
    for (const id of roots.values()) if (!parents.has(id)) add(id, claimId);
  }
  return {
    center: center && nodes.has(center) ? center : roots.get(current.key)!,
    nodes: [...nodes.values()],
    edges: [...edges.values()].filter(([a,b]) => nodes.has(a) && nodes.has(b)),
  };
}

export function connectedPath(edges: [string, string][], start: string) {
  const lit = new Set<string>();
  for (const forward of [true, false]) {
    const neighbours = new Map<string, string[]>();
    for (const [a, b] of edges) {
      const key = forward ? a : b;
      if (!neighbours.has(key)) neighbours.set(key, []);
      neighbours.get(key)!.push(forward ? b : a);
    }
    const seen = new Set([start]);
    for (const at of seen) {
      for (const next of neighbours.get(at) ?? []) {
        seen.add(next);
        lit.add(forward ? edgeKey(at, next) : edgeKey(next, at));
      }
    }
  }
  return lit;
}
