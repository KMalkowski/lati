import type { EdgeLike } from "./graph.ts";

export interface TopicDef {
  key: string;
  name: string;
  kind: "goal" | "session";
  createdAt: string;
}

interface TopicMembership {
  claimId: string;
  topicKey: string;
  at: string;
}

/** A part of the map: a topic, with the goals that build on it. */
export interface Island {
  id: string;
  name: string;
  kind: TopicDef["kind"] | "other";
  subtopics: string[];
}

export const OTHER_ISLAND = "other";

const SUBTOPIC_SHARE = 0.25;

function assignTopics(
  topics: readonly TopicDef[],
  memberships: readonly TopicMembership[],
  edges: readonly EdgeLike[],
): { home: Map<string, string>; island: Map<string, string> } {
  const order = new Map([...topics].toSorted(byCreated).map((t, i) => [t.key, i]));
  const rank = (key: string) => order.get(key) ?? Number.MAX_SAFE_INTEGER;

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

  for (const t of [...topics].toSorted(byCreated)) {
    if (t.kind !== "goal") continue;
    const own = members.get(t.key) ?? new Set<string>();
    if (own.size === 0) continue;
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
  return { home, island: new Map(topics.map((t) => [t.key, root(t.key)])) };
}

/** Which island each idea lives on, over the whole graph. */
export class Islands {
  /** Oldest first. */
  readonly all: Island[];
  private readonly home: ReadonlyMap<string, string>;
  private readonly island: ReadonlyMap<string, string>;

  constructor(
    topics: readonly TopicDef[],
    private readonly memberships: readonly TopicMembership[],
    edges: readonly EdgeLike[],
  ) {
    const { home, island } = assignTopics(topics, memberships, edges);
    this.home = home;
    this.island = island;
    const byAge = topics.toSorted(byCreated);
    this.all = byAge
      .filter((t) => island.get(t.key) === t.key)
      .map((t) => ({ id: t.key, name: t.name, kind: t.kind, subtopics: [...new Set(byAge.filter((s) => s !== t && island.get(s.key) === t.key).map((s) => s.name))] }));
    this.all.push({ id: OTHER_ISLAND, name: "Other ideas", kind: "other", subtopics: [] });
  }

  homeOf(claimId: string): string {
    return this.home.get(claimId) ?? OTHER_ISLAND;
  }

  /** The goals and sessions that make up an island. */
  topicsOn(islandId: string): Set<string> {
    return new Set([...this.island].filter(([, id]) => id === islandId).map(([key]) => key));
  }

  /** What an island's topics brought in, and whether a topic on another island uses the idea too. */
  membersOf(islandId: string): { claimId: string; topicKey: string; usedElsewhere: boolean }[] {
    const own = this.topicsOn(islandId);
    const elsewhere = new Set(this.memberships.filter((m) => !own.has(m.topicKey)).map((m) => m.claimId));
    return this.memberships.filter((m) => own.has(m.topicKey)).map(({ claimId, topicKey }) => ({ claimId, topicKey, usedElsewhere: elsewhere.has(claimId) }));
  }
}

function byCreated(a: TopicDef, b: TopicDef): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.kind !== b.kind) return a.kind === "session" ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}
