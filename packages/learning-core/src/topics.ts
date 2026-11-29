/**
 * Groups claims into topics: the islands of the graph view.
 *
 * A topic is a Lati goal or a LearnHarness session. A claim's home is the first
 * topic that brought it in. A goal that mostly builds on an earlier topic is a
 * subtopic: it joins that topic instead of standing alone.
 */
import type { EdgeLike } from "./graph.ts";

export interface TopicDef {
  key: string;
  name: string;
  kind: "goal" | "session";
  createdAt: string;
}

export interface TopicMembership {
  claimId: string;
  topicKey: string;
  /** When the claim joined this topic. */
  at: string;
}

export interface TopicAssignment {
  /** Claim id → the topic it is drawn in. Claims in no topic are absent. */
  home: Map<string, string>;
  /** Subtopic key → the topic it joined. */
  parent: Map<string, string>;
}

/** A goal joins an earlier topic when at least this share of its claims tie into it (and at least 2). */
export const SUBTOPIC_SHARE = 0.25;

export function assignTopics(
  topics: readonly TopicDef[],
  memberships: readonly TopicMembership[],
  edges: readonly EdgeLike[],
): TopicAssignment {
  const order = new Map([...topics].toSorted(byCreated).map((t, i) => [t.key, i]));
  const rank = (key: string) => order.get(key) ?? Number.MAX_SAFE_INTEGER;

  // First topic to bring the claim in wins; ties go to the older topic.
  const home = new Map<string, string>();
  const firstAt = new Map<string, string>();
  for (const m of memberships) {
    if (!order.has(m.topicKey)) continue;
    const at = firstAt.get(m.claimId);
    const cur = home.get(m.claimId);
    if (at === undefined || m.at < at || (m.at === at && cur !== undefined && rank(m.topicKey) < rank(cur))) {
      home.set(m.claimId, m.topicKey);
      firstAt.set(m.claimId, m.at);
    }
  }

  const members = new Map<string, Set<string>>();
  for (const m of memberships) {
    if (!order.has(m.topicKey)) continue;
    let set = members.get(m.topicKey);
    if (!set) members.set(m.topicKey, (set = new Set()));
    set.add(m.claimId);
  }

  const parent = new Map<string, string>();
  const root = (key: string): string => {
    let k = key;
    for (let p = parent.get(k); p !== undefined; p = parent.get(k)) k = p;
    return k;
  };

  // Oldest first, so a goal can only join a topic that existed before it.
  for (const t of [...topics].toSorted(byCreated)) {
    if (t.kind !== "goal") continue;
    const own = members.get(t.key) ?? new Set<string>();
    if (own.size === 0) continue;
    // Count distinct claims of this goal that tie into each earlier topic: reused from it, or linked to it.
    const ties = new Map<string, Set<string>>();
    const tie = (key: string, claimId: string) => {
      const r = root(key);
      if (r === t.key || rank(r) >= rank(t.key)) return;
      let set = ties.get(r);
      if (!set) ties.set(r, (set = new Set()));
      set.add(claimId);
    };
    for (const id of own) {
      const h = home.get(id);
      if (h !== undefined && h !== t.key) tie(h, id);
    }
    // Links from any of its claims (new or reused) into another topic.
    for (const e of edges) {
      const a = home.get(e.premiseId);
      const b = home.get(e.claimId);
      if (own.has(e.claimId) && a !== undefined && a !== t.key) tie(a, e.claimId);
      if (own.has(e.premiseId) && b !== undefined && b !== t.key) tie(b, e.premiseId);
    }
    let best: string | null = null;
    let bestScore = 0;
    for (const [key, claims] of ties) {
      const score = claims.size;
      if (score > bestScore || (score === bestScore && best !== null && rank(key) < rank(best))) {
        best = key;
        bestScore = score;
      }
    }
    if (best !== null && bestScore >= Math.max(2, Math.ceil(own.size * SUBTOPIC_SHARE))) parent.set(t.key, best);
  }

  for (const [id, key] of home) home.set(id, root(key));
  return { home, parent };
}

/** Oldest first. On a tie, imported sessions come before goals (a goal can't predate what it reused), then by key. */
export function byCreated(a: TopicDef, b: TopicDef): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.kind !== b.kind) return a.kind === "session" ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}
