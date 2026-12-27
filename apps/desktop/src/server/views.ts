import type { Card, ChatSummary, ChatView, ClaimDetail, ClaimStatus, GoalOutcome, GoalView, GraphTopicView, GraphView, MilestoneView, TreeIdea, TreeView } from "@lati/contracts";
import { bracket, MAX_ASKS, MAX_MEASURE_QUESTIONS, type Island } from "@lati/learning-core";
import type { Engine } from "./engine.ts";
import { GoalSnapshot, measurePlan, milestoneProgress, type GoalState } from "./goal-snapshot.ts";
import { isStarted, type Repo } from "./repo.ts";

const GRAPH_NODE_LIMIT = 600;

export function goalView(repo: Repo, goalId: string): GoalView | null {
  const snapshot = GoalSnapshot.load(repo, goalId);
  if (!snapshot) return null;
  const { goal } = snapshot;
  const ids = [...snapshot.rows.keys()];
  return {
    goal,
    name: repo.chat(goal.chatId)?.title ?? goal.title,
    claimIds: ids,
    measure: goal.stage === "measure" ? measureProgress(repo, snapshot.current()) : null,
    practicable: countIn(repo.practicableSet(), ids),
    outcome: goal.stage === "done" ? goalOutcome(snapshot) : null,
    tree: isStarted(goal) ? treeView(repo, snapshot) : null,
  };
}

/** Every chat for the sidebar, with where its goal stands. */
export function chatSummaries(repo: Repo): ChatSummary[] {
  return repo.listChats().map((chat) => {
    const goal = chat.goalId ? repo.goal(chat.goalId) : null;
    if (!goal || !isStarted(goal)) return { ...chat, stage: goal?.stage ?? null, milestones: null };
    const { kept, reached } = milestoneProgress(goal.outline!, new Map(repo.goalClaims(goal.id).map((r) => [r.claimId, r])));
    const current = goal.stage === "paused" || goal.stage === "done" ? null : goal.currentMilestoneId;
    return {
      ...chat,
      stage: goal.stage,
      milestones: { reached: reached.size, kept: kept.length, states: kept.map((m) => (reached.has(m.key) ? "reached" : m.claimId === current ? "current" : "open")) },
    };
  });
}

function goalOutcome(snapshot: GoalSnapshot): GoalOutcome {
  const { goal, rows, progress } = snapshot;
  const milestones = progress.kept.map((m) => {
    const { name, canDo } = goal.outline!.milestones.find((x) => x.key === m.key)!;
    return { key: m.key, name, skill: canDo, reachedAt: m.row.reachedAt };
  });
  const cap = goal.outline!.capstone;
  const capRow = goal.capstoneClaimId ? rows.get(goal.capstoneClaimId) : undefined;
  return {
    closedReason: goal.closedReason ?? "reached",
    milestones,
    capstone: cap && capRow ? { name: cap.name, skill: cap.canDo, passed: !!capRow.reachedAt } : null,
    ideas: snapshot.whole().states.filter((s) => s.known && !s.target).length,
    startedAt: goal.outline!.startedAt,
    closedAt: goal.closedAt,
  };
}

function treeView(repo: Repo, snapshot: GoalSnapshot): TreeView {
  const { goal, rows, progress: { kept, reached } } = snapshot;
  const outline = goal.outline!;
  const ids = [...rows.keys()];
  const claims = new Map(repo.claims(ids).map((c) => [c.id, c]));
  const selfReported = repo.selfReportedSet(ids, null);
  const keptKeys = new Set(kept.map((m) => m.key));
  const keyOfBranch = new Map(outline.milestones.filter((m) => m.claimId).map((m) => [m.claimId!, m.key]));
  const current = goal.currentMilestoneId;
  const stage = goal.stage;
  const branchOf = new Map(kept.filter((m) => m.row.expanded).map((m) => [m.key, snapshot.milestone(m.claimId)]));
  const measuringKey = stage === "measure" ? kept.find((m) => m.claimId === current)?.key : undefined;
  const hidden = new Set(measuringKey ? (branchOf.get(measuringKey)?.ids ?? []).filter((id) => id !== current) : []);
  const branches: Record<string, TreeIdea[]> = {};
  const milestones: MilestoneView[] = outline.milestones.map((m, order) => {
    const row = m.claimId ? rows.get(m.claimId) : undefined;
    const after = m.after.filter((a) => keptKeys.has(a));
    const waitsOn = after.filter((a) => !reached.has(a));
    const isCurrent = !!row && current === m.claimId;
    const state: MilestoneView["state"] =
      m.dropped || !row ? "dropped" : row.reachedAt ? "reached" : stage === "done" ? "unreached" : waitsOn.length > 0 ? "waiting" : row.stuck ? "stuck" : isCurrent ? "current" : "ready";
    const own = row ? [...rows.values()].filter((r) => r.branch === m.claimId && r.claimId !== m.claimId) : [];
    const bd = branchOf.get(m.key);
    const byId = new Map((bd?.states ?? []).map((s) => [s.claimId, s]));
    const holds = (id: string) => {
      const s = byId.get(id);
      return !!s && (s.known || !!s.placed);
    };
    if (bd && !m.dropped) {
      branches[m.key] = bd.ids
        .filter((id) => claims.has(id))
        .map((id) => {
          const s = byId.get(id)!;
          const r = rows.get(id);
          const premiseIds = bd.edges.filter((e) => e.claimId === id).map((e) => e.premiseId);
          const ideaState: TreeIdea["state"] = s.known
            ? "known"
            : s.placed
              ? "placed"
              : s.parked
                ? "aside"
                : isCurrent && goal.currentClaimId === id
                  ? "now"
                  : premiseIds.every(holds)
                    ? "ready"
                    : "locked";
          return {
            id,
            name: claims.get(id)!.name,
            statement: hidden.has(id) ? "" : claims.get(id)!.statement,
            state: ideaState,
            from: r?.branch && r.branch !== m.claimId ? (keyOfBranch.get(r.branch) ?? null) : null,
            ...(r?.proposedFor ? { backgroundFor: r.proposedFor } : {}),
            milestone: id === m.claimId,
            premiseIds,
            selfReported: selfReported.has(id),
          };
        });
    }
    return {
      key: m.key,
      claimId: m.claimId ?? null,
      name: m.name,
      statement: m.statement,
      canDo: m.canDo,
      preview: m.preview,
      after,
      waitsOn: stage === "done" ? [] : waitsOn,
      state,
      step: isCurrent ? (stage === "draft" ? "expand" : stage === "measure" ? "measure" : stage === "teach" ? "teach" : null) : null,
      ideas: own.length,
      known: own.filter((r) => holds(r.claimId)).length,
      reachedAt: row?.reachedAt ?? null,
      order,
    };
  });
  const capRow = goal.capstoneClaimId ? rows.get(goal.capstoneClaimId) : undefined;
  const allReached = kept.length > 0 && reached.size === kept.length;
  const capstone =
    outline.capstone && capRow
      ? {
          claimId: capRow.claimId,
          name: outline.capstone.name,
          canDo: outline.capstone.canDo,
          state: capRow.reachedAt
            ? ("reached" as const)
            : stage === "done"
              ? ("unreached" as const)
              : current === capRow.claimId
                ? ("current" as const)
                : allReached
                  ? ("open" as const)
                  : ("locked" as const),
          misses: snapshot.capstoneMisses(),
        }
      : null;
  return { subject: outline.subject, capstone, milestones, branches, paused: stage === "paused", reached: reached.size, kept: kept.length };
}

function countIn(set: Set<string>, ids: string[]): number {
  let n = 0;
  for (const id of ids) if (set.has(id)) n++;
  return n;
}

function measureProgress(repo: Repo, d: GoalState): { asked: number; more: number } {
  const { asked, probe } = measurePlan(repo, d);
  if (probe || bracket(d.states, d.edges).unresolved.size === 0) return { asked, more: 0 };
  const onScreen = repo.openCard(d.goal.chatId)?.kind === "measure" ? 1 : 0;
  const askable = d.states.filter((s) => !s.known).reduce((n, s) => n + Math.max(0, MAX_ASKS - (d.placements.get(s.claimId)?.asked ?? MAX_ASKS)), 0);
  return { asked, more: Math.max(0, Math.min(askable - onScreen, MAX_MEASURE_QUESTIONS - asked)) };
}

// The solution and criteria stay on the server until the card is graded.
function cardForView(repo: Repo, engine: Engine, chatId: string, card: Card): Card {
  const { knownTap, ...rest } = card;
  const graded = card.verdict !== null;
  const flags = engine.cardFlags(chatId, card);
  return {
    ...rest,
    modelSolution: graded ? card.modelSolution : null,
    ...(card.rubric ? { rubric: graded ? card.rubric : undefined } : {}),
    gradedByCriteria: !!card.rubric,
    isTarget: flags.isTarget,
    isFinalTask: flags.isFinalTask,
    ...(card.answer?.knownAlready ? { knownUndone: !!knownTap && !repo.evidenceStands(knownTap.evidenceId), canUndoKnown: flags.canUndoKnown } : {}),
  };
}

export function chatView(repo: Repo, engine: Engine, chatId: string): ChatView {
  const chat = repo.chat(chatId);
  if (!chat) throw new Error("Chat not found.");
  const goal = chat.goalId ? goalView(repo, chat.goalId) : null;
  return {
    chat,
    messages: repo.visibleMessages(chatId).map((m) => ({
      ...m,
      parts: m.parts.map((p) => (p.type === "card" ? { ...p, card: cardForView(repo, engine, chatId, p.card) } : p)),
    })),
    goal: goal ? { ...goal, goal: { ...goal.goal, capstoneRubric: null } } : null,
    job: engine.jobState(chatId),
    queued: engine.queued(chatId),
    resume: engine.resumable(chatId)?.kind ?? null,
    openCardId: engine.openCardId(chatId),
    ended: engine.practiceEnded(chatId),
    undone: [...repo.undoneUserMessageIds(chatId)],
  };
}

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

  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.premiseId, (degree.get(e.premiseId) ?? 0) + 1);
    degree.set(e.claimId, (degree.get(e.claimId) ?? 0) + 1);
  }
  const truncated = ids.length > GRAPH_NODE_LIMIT;
  if (truncated) {
    const inGoal = (id: string) => (id === keepId ? 2 : goalIds.has(id) ? 1 : 0);
    ids = ids.toSorted((a, b) => inGoal(b) - inGoal(a) || (degree.get(b) ?? 0) - (degree.get(a) ?? 0)).slice(0, GRAPH_NODE_LIMIT);
  }
  const idSet = new Set(ids);
  const shownEdges = edges.filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId));

  const islands = repo.islands();
  const status = mapStatus(repo, allIds);
  const due = repo.dueSet(new Date().toISOString());
  const practicable = repo.practicableSet();

  const nodes = repo.claims(ids).map((c) => {
    const s = status.get(c.id) ?? "unknown";
    return {
      id: c.id,
      name: c.name,
      statement: c.statement,
      status: s,
      due: due.has(c.id),
      links: degree.get(c.id) ?? 0,
      topicId: islands.homeOf(c.id),
      inGoal: goalIds.has(c.id),
      target: targets.has(c.id),
    };
  });

  const counts = new Map<string, Omit<GraphTopicView, keyof Island>>();
  for (const id of allIds) {
    const home = islands.homeOf(id);
    const t = counts.get(home) ?? { claims: 0, known: 0, due: 0, dueKnown: 0, parked: 0, practicable: 0 };
    counts.set(home, t);
    const s = status.get(id);
    t.claims++;
    if (s === "known") t.known++;
    if (due.has(id)) t.due++;
    if (due.has(id) && s === "known") t.dueKnown++;
    if (practicable.has(id)) t.practicable++;
    if (s === "parked") t.parked++;
  }
  const topics = islands.all.flatMap((island) => {
    const t = counts.get(island.id);
    return t ? [{ ...island, ...t }] : [];
  });

  const goalIslands = new Set([...goalIds].map((id) => islands.homeOf(id)));
  const focusTopicId = goalId && goalIslands.size === 1 ? [...goalIslands][0]! : null;

  const goalRow = goalId ? repo.goal(goalId) : null;
  const goal = goalRow ? { id: goalRow.id, title: repo.chat(goalRow.chatId)?.title ?? goalRow.title, claims: goalIds.size } : null;
  return { topics, nodes, edges: shownEdges, focusTopicId, goal, totalClaims: total, truncated };
}

// Parking is per goal: on the map an idea is parked if any goal that still holds it parked it.
function mapStatus(repo: Repo, ids: string[]): Map<string, ClaimStatus> {
  const status = repo.status(ids, null);
  const parked = new Set<string>();
  for (const g of repo.goalIds()) {
    const members = new Set(repo.goalClaims(g).map((r) => r.claimId));
    for (const id of repo.parkedSet(g)) if (members.has(id)) parked.add(id);
  }
  for (const id of ids) {
    const s = status.get(id);
    if (s !== "pending" && s !== "known" && parked.has(id)) status.set(id, "parked");
  }
  return status;
}

export function topicClaimIds(repo: Repo, topicId: string): string[] {
  const islands = repo.islands();
  return repo.committedClaims().map((c) => c.id).filter((id) => islands.homeOf(id) === topicId);
}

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
    practicable: repo.practicableSet().has(claimId),
  };
}
