import type { ChatView, ClaimDetail, ClaimStatus, GoalView, GraphTopicView, GraphView, PlanItem } from "@lati/contracts";
import { assignTopics, byCreated, neededClaims, premisesFirst } from "@lati/learning-core";
import type { Engine } from "./engine.ts";
import type { Repo } from "./repo.ts";

/** Most nodes the graph view draws at once; beyond this it shows the most connected. */
export const GRAPH_NODE_LIMIT = 600;

export function goalView(repo: Repo, goalId: string): GoalView | null {
  const goal = repo.goal(goalId);
  if (!goal) return null;
  const rows = repo.goalClaims(goalId);
  const ids = rows.map((r) => r.claimId);
  const idSet = new Set(ids);
  const edges = repo.allEdges().filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId));
  const status = repo.status(ids, goalId);
  const selfReported = repo.selfReportedSet(ids);
  const claims = new Map(repo.claims(ids).map((c) => [c.id, c]));
  const roles = new Map(rows.map((r) => [r.claimId, r.role]));
  const needed = neededClaims(
    ids.map((id) => ({
      claimId: id,
      target: roles.get(id) === "target",
      known: status.get(id) === "known",
      parked: status.get(id) === "parked",
      measured: false,
    })),
    edges,
  );
  const plan: PlanItem[] = premisesFirst(ids, edges)
    .filter((id) => claims.has(id))
    .map((id) => ({
      claim: claims.get(id)!,
      status: status.get(id) ?? "unknown",
      role: roles.get(id) ?? "draft",
      selfReported: selfReported.has(id),
      needed: needed.has(id),
      premiseIds: edges.filter((e) => e.claimId === id).map((e) => e.premiseId),
    }));
  const counts = { known: 0, unknown: 0, parked: 0, total: plan.length };
  for (const p of plan) {
    if (p.status === "known") counts.known++;
    else if (p.status === "parked") counts.parked++;
    else counts.unknown++;
  }
  return { goal, plan, counts };
}

export function chatView(repo: Repo, engine: Engine, chatId: string): ChatView {
  const chat = repo.chat(chatId);
  if (!chat) throw new Error("Chat not found.");
  return {
    chat,
    messages: repo.messages(chatId),
    goal: chat.goalId ? goalView(repo, chat.goalId) : null,
    job: engine.jobState(chatId),
    queued: engine.queued(chatId),
    resume: engine.resumable(chatId)?.kind ?? null,
    openCardId: engine.openCardId(chatId),
  };
}

/** `keepId`: a claim the user has open, kept even past the size cap so the map can show it. */
export function graphView(repo: Repo, goalId: string | null, keepId: string | null = null): GraphView {
  const edges = repo.edgesWithPending();
  const allIds = (repo.db.prepare("SELECT id FROM claims ORDER BY created_at").all() as { id: string }[]).map((r) => r.id);
  let ids = allIds;
  const total = ids.length;

  const goalIds = new Set<string>();
  const targets = new Set<string>();
  if (goalId) {
    for (const r of repo.goalClaims(goalId)) {
      goalIds.add(r.claimId);
      if (r.role === "target") targets.add(r.claimId);
    }
  }

  let truncated = false;
  if (ids.length > GRAPH_NODE_LIMIT) {
    // Keep the requested goal's claims, then the most connected, so the structure stays readable.
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.premiseId, (degree.get(e.premiseId) ?? 0) + 1);
      degree.set(e.claimId, (degree.get(e.claimId) ?? 0) + 1);
    }
    const inGoal = (id: string) => (id === keepId ? 2 : goalIds.has(id) ? 1 : 0);
    ids = ids.toSorted((a, b) => inGoal(b) - inGoal(a) || (degree.get(b) ?? 0) - (degree.get(a) ?? 0)).slice(0, GRAPH_NODE_LIMIT);
    truncated = true;
  }
  const idSet = new Set(ids);
  const shownEdges = edges.filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId));

  // Topics come from the whole graph, so trimming what's drawn never moves a claim to another island.
  const { topics: defs, memberships } = repo.topicMemberships();
  const { home, parent } = assignTopics(defs, memberships, edges);

  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.premiseId, (degree.get(e.premiseId) ?? 0) + 1);
    degree.set(e.claimId, (degree.get(e.claimId) ?? 0) + 1);
  }
  // Status over the whole graph, so island and header totals stay true past the size cap.
  const status = mapStatus(repo, allIds);
  const due = repo.dueSet(new Date().toISOString());

  const nodes = repo.claims(ids).map((c) => {
    const s = status.get(c.id) ?? "unknown";
    return {
      id: c.id,
      name: c.name,
      statement: c.statement,
      status: s,
      // Same rule as Practice: anything scheduled and due, including recent misses.
      due: due.has(c.id),
      links: degree.get(c.id) ?? 0,
      topicId: home.get(c.id) ?? null,
      inGoal: goalIds.has(c.id),
      target: targets.has(c.id),
    };
  });

  const byKey = new Map(defs.map((d) => [d.key, d]));
  const topics = new Map<string, GraphTopicView>();
  const topicOf = (key: string | null): GraphTopicView => {
    const k = key ?? OTHER_TOPIC;
    let t = topics.get(k);
    if (!t) {
      const def = byKey.get(k);
      t = { id: k, name: def?.name ?? "Other ideas", kind: def?.kind ?? "other", subtopics: [], claims: 0, known: 0, due: 0, dueKnown: 0, parked: 0 };
      topics.set(k, t);
    }
    return t;
  };
  for (const n of nodes) n.topicId ??= OTHER_TOPIC;
  for (const id of allIds) {
    const t = topicOf(home.get(id) ?? null);
    const s = status.get(id);
    t.claims++;
    if (s === "known") t.known++;
    if (due.has(id)) t.due++;
    if (due.has(id) && s === "known") t.dueKnown++;
    if (s === "parked") t.parked++;
  }
  for (const [child, root] of parent) {
    let r = root;
    for (let p = parent.get(r); p !== undefined; p = parent.get(r)) r = p;
    const t = topics.get(r);
    const name = byKey.get(child)?.name;
    if (t && name && !t.subtopics.includes(name)) t.subtopics.push(name);
  }
  // Stable order (and so stable colours): oldest first, ties broken the same way topics are assigned.
  const order = new Map(defs.toSorted(byCreated).map((d, i) => [d.key, i]));
  const sorted = [...topics.values()].toSorted((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));

  // A goal opens the island that holds its claims. One whose claims sit in several islands opens on the
  // overview, where all of them show.
  const goalIslands = new Set([...goalIds].map((id) => home.get(id) ?? OTHER_TOPIC).filter((h) => topics.has(h)));
  const focusTopicId = goalId && goalIslands.size === 1 ? [...goalIslands][0]! : null;

  const goalRow = goalId ? repo.goal(goalId) : null;
  const goal = goalRow ? { id: goalRow.id, title: goalRow.title, claims: goalIds.size } : null;
  return { topics: sorted, nodes, edges: shownEdges, focusTopicId, goal, totalClaims: total, truncated };
}

/** Status as the map and claim panel show it: parking is per goal, so a claim is still to crack if any goal parked it. */
function mapStatus(repo: Repo, ids: string[]): Map<string, ClaimStatus> {
  const status = repo.status(ids, null);
  const parked = new Set<string>();
  for (const g of repo.goalIds()) for (const id of repo.parkedSet(g)) parked.add(id);
  for (const id of ids) {
    const s = status.get(id);
    if (s !== "pending" && s !== "known" && parked.has(id)) status.set(id, "parked");
  }
  return status;
}

/** Topic id for claims no goal or session brought in. */
export const OTHER_TOPIC = "other";

export function claimDetail(repo: Repo, claimId: string): ClaimDetail {
  const claim = repo.claim(claimId);
  if (!claim) throw new Error("Claim not found.");
  return {
    claim,
    status: mapStatus(repo, [claimId]).get(claimId) ?? "unknown",
    premises: repo.premisesOf(claimId),
    dependents: repo.dependentsOf(claimId),
    evidence: repo.evidence(claimId).toReversed(),
    sources: repo.sources(claimId),
    nextReview: repo.schedule(claimId)?.dueAt ?? null,
  };
}
