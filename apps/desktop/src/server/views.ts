import type { ChatView, ClaimDetail, GoalView, GraphView, PlanItem } from "@lati/contracts";
import { neededClaims, premisesFirst } from "@lati/learning-core";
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

export function graphView(repo: Repo, goalId: string | null): GraphView {
  const edges = repo.edgesWithPending();
  let ids: string[];
  const goalIds = new Set<string>();
  const targets = new Set<string>();
  if (goalId) {
    for (const r of repo.goalClaims(goalId)) {
      goalIds.add(r.claimId);
      if (r.role === "target") targets.add(r.claimId);
    }
    ids = [...goalIds];
  } else {
    ids = (repo.db.prepare("SELECT id FROM claims ORDER BY created_at").all() as { id: string }[]).map((r) => r.id);
  }
  const total = ids.length;
  let truncated = false;
  if (ids.length > GRAPH_NODE_LIMIT) {
    // Keep the most connected claims so the structure stays readable.
    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.premiseId, (degree.get(e.premiseId) ?? 0) + 1);
      degree.set(e.claimId, (degree.get(e.claimId) ?? 0) + 1);
    }
    ids = ids.toSorted((a, b) => (degree.get(b) ?? 0) - (degree.get(a) ?? 0)).slice(0, GRAPH_NODE_LIMIT);
    truncated = true;
  }
  const idSet = new Set(ids);
  const status = repo.status(ids, goalId);
  const claims = repo.claims(ids);
  return {
    nodes: claims.map((c) => ({
      id: c.id,
      name: c.name,
      statement: c.statement,
      status: status.get(c.id) ?? "unknown",
      inGoal: goalIds.has(c.id),
      target: targets.has(c.id),
    })),
    edges: edges.filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId)),
    totalClaims: total,
    truncated,
  };
}

export function claimDetail(repo: Repo, claimId: string): ClaimDetail {
  const claim = repo.claim(claimId);
  if (!claim) throw new Error("Claim not found.");
  return {
    claim,
    status: repo.status([claimId], null).get(claimId) ?? "unknown",
    premises: repo.premisesOf(claimId),
    dependents: repo.dependentsOf(claimId),
    evidence: repo.evidence(claimId).toReversed(),
    sources: repo.sources(claimId),
    nextReview: repo.schedule(claimId)?.dueAt ?? null,
  };
}
