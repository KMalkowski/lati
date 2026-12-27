import type { Card, ChatSummary, ChatView, ClaimDetail, ClaimStatus, FactDetail, FactSetView, GoalOutcome, GoalView, GraphCollectionView, GraphFactView, GraphTopicView, GraphView, MilestoneView, TreeIdea, TreeView } from "@lati/contracts";
import { bracket, isFactsOnly, MAX_ASKS, MAX_MEASURE_QUESTIONS, OTHER_ISLAND, scoreOf, type Island } from "@lati/learning-core";
import type { Engine } from "./engine.ts";
import { itemKey } from "./fact-store.ts";
import { GoalSnapshot, measurePlan, milestoneProgress, type GoalState } from "./goal-snapshot.ts";
import { roundForView } from "./recall.ts";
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
    factIds: [...new Set(repo.facts.sets(goalId).flatMap((s) => s.factIds))],
    outcome: goal.stage === "done" ? goalOutcome(repo, snapshot) : null,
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

function milestoneFacts(repo: Repo, goalId: string, claimId: string) {
  const items = repo.facts.itemsOf(repo.facts.sets(goalId, claimId));
  return items.length > 0 ? repo.facts.progress(items) : null;
}

function factSets(repo: Repo, goalId: string, claimId: string): FactSetView[] {
  return repo.facts.sets(goalId, claimId).map(({ id, name, source, both, factIds }) => {
    const ideas = repo.facts.ideasOf(factIds);
    return { id, name, source, both, facts: repo.facts.lines(factIds).map((f) => ({ ...f, claimIds: ideas.get(f.id) ?? [] })) };
  });
}

function goalOutcome(repo: Repo, snapshot: GoalSnapshot): GoalOutcome {
  const { goal, rows, progress } = snapshot;
  const milestones = progress.kept.map((m) => {
    const outlined = goal.outline!.milestones.find((x) => x.key === m.key)!;
    return { key: m.key, name: outlined.name, skill: outlined.canDo, reachedAt: m.row.reachedAt, factsOnly: isFactsOnly(outlined), facts: milestoneFacts(repo, goal.id, m.claimId) };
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
  const { goal, rows, progress: { kept, reached, waiting } } = snapshot;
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
    const waitsOn = after.filter((a) => waiting.has(a));
    const isCurrent = !!row && current === m.claimId;
    const state: MilestoneView["state"] =
      m.dropped || !row ? "dropped" : row.reachedAt ? "reached" : stage === "done" ? "unreached" : waitsOn.length > 0 ? "waiting" : row.stuck ? "stuck" : isCurrent ? "current" : row.coveredAt ? "covered" : "ready";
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
      factsPlanned: m.facts?.name ?? null,
      factsOnly: isFactsOnly(m),
      facts: row ? milestoneFacts(repo, goal.id, row.claimId) : null,
      factSets: row ? factSets(repo, goal.id, row.claimId) : [],
      reachedAt: row?.reachedAt ?? null,
      order,
    };
  });
  const capRow = goal.capstoneClaimId ? rows.get(goal.capstoneClaimId) : undefined;
  const allReached = kept.length > 0 && waiting.size === 0;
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
      parts: m.parts.map((p) => (p.type === "card" ? { ...p, card: cardForView(repo, engine, chatId, p.card) } : p.type === "recall" ? { ...p, round: roundForView(p.round) } : p)),
    })),
    goal: goal ? { ...goal, goal: { ...goal.goal, capstoneRubric: null } } : null,
    job: engine.jobState(chatId),
    queued: engine.queued(chatId),
    resume: engine.resumable(chatId)?.kind ?? null,
    openCardId: engine.openCardId(chatId),
    openRoundId: engine.openRoundId(chatId),
    ended: engine.practiceEnded(chatId),
    undone: [...repo.undoneUserMessageIds(chatId)],
  };
}

export function graphView(repo: Repo, goalId: string | null, keepId: string | null = null): GraphView {
  const edges = repo.edgesWithPending();
  const allIds = (repo.db.prepare("SELECT id FROM claims ORDER BY created_at").all() as { id: string }[]).map((r) => r.id);
  let ids = allIds;
  const factsOnly = factsOnlyClaims(repo);
  const total = ids.filter((id) => !factsOnly.has(id)).length;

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
      factsOnly: factsOnly.has(c.id),
    };
  });

  const { facts, collections } = factsOnMap(repo, (id) => islands.homeOf(id));
  const counts = new Map<string, Omit<GraphTopicView, keyof Island>>();
  const countFor = (home: string) => {
    const t = counts.get(home) ?? { claims: 0, known: 0, due: 0, dueKnown: 0, parked: 0, practicable: 0, facts: 0, factsHeld: 0, factsDue: 0 };
    counts.set(home, t);
    return t;
  };
  const topicOf = new Map(collections.map((c) => [c.id, c.topicId!]));
  for (const f of facts) {
    const t = countFor(topicOf.get(f.collectionId)!);
    t.facts++;
    if (f.state === "held") t.factsHeld++;
    if (f.due) t.factsDue++;
  }
  for (const id of allIds) {
    const t = countFor(islands.homeOf(id));
    if (factsOnly.has(id)) continue;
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
  return { topics, nodes, edges: shownEdges, facts, collections, focusTopicId, goal, totalClaims: total, truncated };
}

/** Milestones that are only a set of facts. They're on the map to hang the facts on, not as ideas to understand. */
function factsOnlyClaims(repo: Repo): Set<string> {
  const ids = repo.goalIds().flatMap((g) => (repo.goal(g)?.outline?.milestones ?? []).flatMap((m) => (m.claimId && isFactsOnly(m) ? [m.claimId] : [])));
  const evidence = repo.evidenceFor(ids, null);
  return new Set(ids.filter((id) => evidence.get(id)!.length === 0));
}

/** Every fact once, in the set it came with first, at home with the ideas that use most of that set. */
function factsOnMap(repo: Repo, homeOf: (claimId: string) => string): { facts: GraphFactView[]; collections: GraphCollectionView[] } {
  const lines = repo.facts.lines(repo.facts.allIds());
  const ideas = repo.facts.ideasOf(lines.map((f) => f.id));
  const setOf = new Map<string, { id: string; name: string; claimId: string }>();
  for (const s of repo.facts.allSets()) for (const id of s.factIds) if (!setOf.has(id)) setOf.set(id, s);
  const homes = new Map<string, Map<string, number>>();
  const names = new Map<string, string>();
  const facts = lines.map((f) => {
    const set = setOf.get(f.id);
    const collectionId = set?.id ?? `ask:${f.ask}`;
    names.set(collectionId, set?.name ?? f.ask);
    const claimIds = ideas.get(f.id) ?? [];
    const votes = homes.get(collectionId) ?? new Map<string, number>();
    homes.set(collectionId, votes);
    for (const c of claimIds.length > 0 ? claimIds : set ? [set.claimId] : []) votes.set(homeOf(c), (votes.get(homeOf(c)) ?? 0) + 1);
    return { ...f, collectionId, claimIds };
  });
  const collections = [...names].map(([id, name]) => ({ id, name, topicId: [...homes.get(id)!].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? OTHER_ISLAND }));
  return { facts, collections };
}

export function topicFactIds(repo: Repo, topicId: string): string[] {
  const islands = repo.islands();
  const { facts, collections } = factsOnMap(repo, (id) => islands.homeOf(id));
  const here = new Set(collections.filter((c) => c.topicId === topicId).map((c) => c.id));
  return facts.filter((f) => here.has(f.collectionId)).map((f) => f.id);
}

export function factDetail(repo: Repo, factId: string): FactDetail {
  const fact = repo.facts.fact(factId);
  if (!fact) throw new Error("That fact isn't saved any more.");
  const attempts = repo.facts.attempts([factId]);
  const directions = repo.facts.itemsFor([factId]).map((item) => {
    const forward = item.direction === "forward";
    return {
      direction: item.direction,
      ask: forward ? fact.ask : (fact.askBack ?? "The other way round"),
      from: forward ? fact.cue : fact.answer,
      to: forward ? fact.answer : fact.cue,
      score: scoreOf(attempts.get(itemKey(item)) ?? []),
      nextReview: repo.facts.schedule(item)?.dueAt ?? null,
    };
  });
  return {
    fact,
    state: repo.facts.lines([factId])[0]!.state,
    directions,
    history: [...attempts.values()]
      .flat()
      .toSorted((a, b) => (a.at < b.at ? 1 : -1))
      .map(({ id, at, direction, kind, outcome, form, response, disputed }) => ({ id, at, direction, kind, outcome, form, response, disputed })),
    ideas: repo.claims(repo.facts.ideasOf([factId]).get(factId) ?? []),
    sets: repo.facts.setsWith(factId).flatMap((s) => {
      const goal = repo.goal(s.goalId);
      return goal ? [{ id: s.id, name: s.name, goal: repo.chat(goal.chatId)?.title ?? goal.title, chatId: goal.chatId }] : [];
    }),
  };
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
  const factsOnly = factsOnlyClaims(repo);
  for (const id of ids) if (factsOnly.has(id) && repo.reachedAnywhere(id)) status.set(id, "known");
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
    facts: repo.facts.lines(repo.facts.usedIn([claimId])),
    factsOnly: factsOnlyClaims(repo).has(claimId),
  };
}
