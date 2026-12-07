import type { BurndownView, Card, ChatView, ClaimDetail, ClaimStatus, Goal, GoalOutcome, GoalView, GraphTopicView, GraphView, MilestoneView, PlanItem, TreeIdea, TreeView } from "@lati/contracts";
import { MAX_MEASURE_QUESTIONS, assignTopics, bracket, burndown, byCreated, isKnown, isMeasureClick, isVerdict, neededClaims, premisesFirst, setAsideCount } from "@lati/learning-core";
import { nowIso } from "./db.ts";
import type { Engine } from "./engine.ts";
import { deriveGoal, measureAsked, measureCards, reachedHow, skillsAtClose, teachingStart, type DerivedGoal } from "./goal-state.ts";
import { isTreeGoal, type Repo } from "./repo.ts";

/** Most nodes the graph view draws at once; beyond this it shows the most connected. */
export const GRAPH_NODE_LIMIT = 600;

export function goalView(repo: Repo, goalId: string, capstoneMisses: (goal: Goal) => number = () => 0): GoalView | null {
  // Committed rows only: a running step's writes show once it commits (a failed one leaves nothing). The whole goal;
  // a tree goal's measuring is its current milestone's.
  const d = deriveGoal(repo, goalId, null, undefined, { whole: true });
  if (!d) return null;
  const { goal, ids, edges, states } = d;
  const rows = repo.goalClaims(goalId);
  const pending = repo.pendingClaimIds();
  const selfReported = repo.selfReportedSet(ids, null);
  const claims = new Map(repo.claims(ids).map((c) => [c.id, c]));
  const roles = new Map(rows.map((r) => [r.claimId, r.role]));
  const rowById = new Map(rows.map((r) => [r.claimId, r]));
  const byId = new Map(states.map((s) => [s.claimId, s]));
  // Known and parked as the engine and the burndown see them: an idea parked here but known (say, checked in another
  // goal) counts as known, not as still to crack; a goal's target is known only once reached in writing.
  const status = (id: string): ClaimStatus => (pending.has(id) ? "pending" : byId.get(id)!.known ? "known" : byId.get(id)!.parked ? "parked" : "unknown");
  const needed = neededClaims(states, edges);
  const neededIfUnparked = neededClaims(
    states.map((s) => ({ ...s, parked: false })),
    edges,
  );
  const { covered } = bracket(states, edges);
  const plan: PlanItem[] = premisesFirst(ids, edges)
    .filter((id) => claims.has(id))
    .map((id) => {
      const s = byId.get(id)!;
      return {
        claim: claims.get(id)!,
        status: status(id),
        role: roles.get(id) ?? "draft",
        selfReported: selfReported.has(id),
        // A placed idea stops the plan's descent but isn't taught: not "needed" on the path.
        needed: needed.has(id) && !s.placed,
        setAside: !s.known && !s.placed && (s.parked || (neededIfUnparked.has(id) && !needed.has(id))),
        // Placed on a branch still being worked on (one whose target is settled no longer needs it).
        placed: s.placed === true && needed.has(id),
        covered: covered.has(id),
        ...(roles.get(id) === "target" ? { area: rowById.get(id)?.area ?? null, canDo: rowById.get(id)?.canDo ?? null } : {}),
        premiseIds: edges.filter((e) => e.claimId === id).map((e) => e.premiseId),
      };
    });
  const counts = { known: 0, unknown: 0, parked: 0, total: plan.length };
  for (const p of plan) {
    if (p.status === "known") counts.known++;
    else if (p.status === "parked") counts.parked++;
    else counts.unknown++;
  }
  // "Still to crack" counts what setting aside took off the pile, the same way the chart's band and the notices do.
  counts.parked = setAsideCount(states, edges);
  const tree = isTreeGoal(goal);
  return {
    goal,
    name: repo.chat(goal.chatId)?.title ?? goal.title,
    plan,
    counts,
    // A tree goal shows milestones reached, not a burndown.
    burndown: goal.startDate && !tree ? goalBurndown(repo, goal) : null,
    measure: goal.stage === "measure" ? measureProgress(repo, tree ? deriveGoal(repo, goalId, null)! : d) : null,
    practicable: countIn(repo.practicableSet(), ids),
    outcome: goal.stage === "done" ? (tree ? treeOutcome(repo, d) : goalOutcome(repo, goal)) : null,
    tree: tree ? treeView(repo, d, capstoneMisses(goal)) : null,
  };
}

/** A finished goal: each target's skill and how it was shown (as of the close). */
function goalOutcome(repo: Repo, goal: Goal): GoalOutcome {
  const skills = skillsAtClose(repo, goal);
  return {
    allAside: skills.length > 0 && skills.every((s) => !reachedHow(s.how)),
    skills: skills.map(({ claimId, skill, how }) => ({ claimId, skill, how })),
  };
}

/** A finished tree goal: how it closed, each kept milestone and when it was reached in writing, and the final task. */
function treeOutcome(repo: Repo, d: DerivedGoal): GoalOutcome {
  const goal = d.goal;
  const rows = new Map(repo.goalClaims(goal.id).map((r) => [r.claimId, r]));
  const milestones = goal
    .outline!.milestones.filter((m) => !m.dropped && m.claimId && rows.has(m.claimId))
    .map((m) => ({ key: m.key, name: m.name, skill: m.canDo, reachedAt: rows.get(m.claimId!)!.reachedAt }));
  const cap = goal.outline!.capstone;
  const capRow = goal.capstoneClaimId ? rows.get(goal.capstoneClaimId) : undefined;
  const reached = milestones.filter((m) => m.reachedAt);
  return {
    allAside: reached.length === 0,
    skills: milestones.map((m) => ({ claimId: goal.outline!.milestones.find((x) => x.key === m.key)!.claimId!, skill: m.skill, how: m.reachedAt ? ("written" as const) : ("aside" as const) })),
    tree: {
      closedReason: goal.closedReason ?? "reached",
      milestones,
      capstone: cap && capRow ? { name: cap.name, skill: cap.canDo, passed: !!capRow.reachedAt } : null,
      // Ideas learned along the way: known, and not a milestone or the final task.
      ideas: d.states.filter((s) => s.known && !s.target).length,
      startedAt: goal.outline!.startedAt,
      closedAt: goal.closedAt,
    },
  };
}

/**
 * A started tree goal as the Plan tab draws it: each milestone's state and step, each started milestone's branch
 * (its own ideas, plus what it rests on from other branches, down to what's known), and the final task.
 */
export function treeView(repo: Repo, d: DerivedGoal, capstoneMisses: number): TreeView {
  const goal = d.goal;
  const outline = goal.outline!;
  const rows = new Map(repo.goalClaims(goal.id).map((r) => [r.claimId, r]));
  const claims = new Map(repo.claims(d.ids).map((c) => [c.id, c]));
  const selfReported = repo.selfReportedSet(d.ids, null);
  const kept = outline.milestones.filter((m) => !m.dropped && m.claimId && rows.has(m.claimId));
  const keptKeys = new Set(kept.map((m) => m.key));
  const reachedKeys = new Set(kept.filter((m) => rows.get(m.claimId!)!.reachedAt).map((m) => m.key));
  // Which milestone a claim's branch is, by key (dropped ones too: a borrowed idea still says where it's from).
  const keyOfBranch = new Map(outline.milestones.filter((m) => m.claimId).map((m) => [m.claimId!, m.key]));
  const current = goal.currentMilestoneId;
  const stage = goal.stage;
  // Each branch exactly as the engine sees it when that milestone is the one being learned: its own ideas and what they
  // rest on from other branches (down to what's known), its own clicks and its own measuring.
  const branchOf = new Map(kept.filter((m) => rows.get(m.claimId!)!.expanded).map((m) => [m.key, deriveGoal(repo, goal.id, null, undefined, { milestoneId: m.claimId! })!]));
  // While a milestone's questions are asked, the statements they could give away are hidden in every branch.
  const measuringKey = stage === "measure" ? kept.find((m) => m.claimId === current)?.key : undefined;
  const hidden = new Set(measuringKey ? (branchOf.get(measuringKey)?.ids ?? []).filter((id) => id !== current) : []);
  const branches: Record<string, TreeIdea[]> = {};
  const milestones: MilestoneView[] = outline.milestones.map((m, order) => {
    const row = m.claimId ? rows.get(m.claimId) : undefined;
    const waitsOn = m.after.filter((a) => keptKeys.has(a) && !reachedKeys.has(a));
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
      after: m.after.filter((a) => keptKeys.has(a)),
      // A closed goal promises no next step: nothing waits.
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
  const allReached = kept.length > 0 && reachedKeys.size === kept.length;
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
          misses: capstoneMisses,
        }
      : null;
  return { subject: outline.subject, capstone, milestones, branches, paused: stage === "paused", reached: reachedKeys.size, kept: kept.length };
}

function countIn(set: Set<string>, ids: string[]): number {
  let n = 0;
  for (const id of ids) if (set.has(id)) n++;
  return n;
}

/**
 * "Question 2 · at most 3 more": clicks asked so far (the open one included) and an upper bound on how many more.
 * Every click settles at least one open idea, so the bound is the open ideas, within the question budget.
 */
function measureProgress(repo: Repo, d: DerivedGoal): { asked: number; more: number } {
  // A tree goal's milestone counts only its own questions.
  const asked = measureAsked(repo, measureCards(repo, d.goal, d.milestone?.id ?? null));
  const open = repo.openCard(d.goal.chatId);
  const unresolved = bracket(d.states, d.edges).unresolved;
  const onCard = open?.kind === "measure" && open.answer === null ? open.claimIds.filter((id) => unresolved.has(id)).length : 0;
  return { asked, more: Math.max(0, Math.min(unresolved.size - onCard, MAX_MEASURE_QUESTIONS - asked)) };
}

/**
 * The goal's burndown, cached per goal: chats.get runs on every streamed message part, and the burndown only
 * changes when the goal's committed rows do (or as time passes, so at most a minute stale; the target is
 * continuous). The key counts committed rows only: a job's commit just clears job_id, which changes that count.
 */
const burndownCache = new Map<string, { key: string; view: BurndownView }>();
function goalBurndown(repo: Repo, goal: Goal): BurndownView {
  const version = repo.db
    .prepare(
      `SELECT (SELECT coalesce(max(CASE WHEN job_id IS NULL THEN updated_at END), '') || ':' || coalesce(sum(job_id IS NULL), 0) FROM goal_claims WHERE goal_id = ?1) || '|' ||
              (SELECT coalesce(max(CASE WHEN job_id IS NULL THEN updated_at END), '') || ':' || coalesce(sum(job_id IS NULL), 0) FROM goal_log WHERE goal_id = ?1) || '|' ||
              (SELECT coalesce(max(CASE WHEN job_id IS NULL THEN updated_at END), '') || ':' || coalesce(sum(job_id IS NULL), 0) || ':' || coalesce(sum(revoked_at IS NOT NULL), 0) FROM evidence) || '|' ||
              (SELECT coalesce(max(CASE WHEN job_id IS NULL THEN updated_at END), '') || ':' || coalesce(sum(job_id IS NULL), 0) FROM edges) AS v`,
    )
    .get(goal.id) as { v: string | null };
  const key = [goal.stage, goal.startDate, goal.endDate, goal.measureFrom, version.v, Math.floor(Date.now() / 60_000), new Date().getTimezoneOffset()].join("|");
  const hit = burndownCache.get(goal.id);
  if (hit && hit.key === key) return hit.view;
  const view = computeBurndown(repo, goal);
  burndownCache.set(goal.id, { key, view });
  return view;
}

/** The goal's burndown from the evidence log and plan-change log (committed rows only). */
function computeBurndown(repo: Repo, goal: Goal): BurndownView {
  const rows = repo.db.prepare("SELECT claim_id, role, created_at FROM goal_claims WHERE goal_id = ? AND job_id IS NULL").all(goal.id) as {
    claim_id: string;
    role: string;
    created_at: string;
  }[];
  const claims = rows.map((r) => ({ id: r.claim_id, addedAt: r.created_at, target: r.role === "target", found: r.role === "remediation" }));
  const ids = new Set(claims.map((c) => c.id));
  // With their dates, so a link made later never changes an earlier day.
  const edges = repo.allEdges(null).filter((e) => ids.has(e.premiseId) && ids.has(e.claimId));
  const evidence = repo
    .evidenceHistory([...ids])
    .map((e) => ({ claimId: e.claimId, type: e.type, confidence: e.confidence, createdAt: e.createdAt, revokedAt: e.revokedAt, cardKind: e.cardKind ?? null, written: e.written ?? null, goalId: e.goalId }));
  const parkLog = (
    repo.db.prepare("SELECT claim_id, change, created_at FROM goal_log WHERE goal_id = ? AND job_id IS NULL AND change IN ('parked', 'unparked') ORDER BY created_at, id").all(goal.id) as {
      claim_id: string;
      change: "parked" | "unparked";
      created_at: string;
    }[]
  ).map((r) => ({ claimId: r.claim_id, change: r.change, at: r.created_at }));
  // A finished goal keeps its line honest: a miss on an idea the goal still needs raises it until relearned (per
  // the spec). Misses on ideas it no longer needs (premises of a known target) are listed to refresh instead.
  // "Reached" marks when it was completed, and the card stays "Goal reached".
  const reached = goal.stage === "done" ? (repo.goalReachedAt(goal.chatId) ?? goal.updatedAt) : null;
  // Lati's clock never goes back, so rows stamped a moment ago aren't "in the future" for this view.
  const now = nowIso();
  // Review: ideas known when the goal was reached that Practice has since shown are slipping.
  const reviewIds: string[] = [];
  if (reached) {
    const inForce = (e: (typeof evidence)[number], iso: string) => e.createdAt <= iso && !(e.revokedAt && e.revokedAt <= iso);
    for (const id of ids) {
      const ev = evidence.filter((e) => e.claimId === id);
      // Slipped through a real miss since (not an undone "I know this", which Practice doesn't bring round).
      // Any graded result since that leaves it unknown: a miss, a wrong check, or a right answer given as a guess.
      const missedSince = ev.some((e) => e.createdAt > reached && e.type !== "self_reported" && !isMeasureClick(e) && isVerdict(e.type) && !isKnown([e]));
      if (missedSince && isKnown(ev.filter((e) => inForce(e, reached))) && !isKnown(ev.filter((e) => inForce(e, now)))) reviewIds.push(id);
    }
  }
  return {
    ...burndown({ start: teachingStart(repo, goal), end: goal.endDate, now, claims, edges, evidence, parkLog, goalId: goal.id, measureFrom: goal.measureFrom, reachedAt: reached }),
    review: reviewIds.length,
    reviewIds,
    reachedAt: reached,
  };
}

/**
 * A card as the renderer may see it. What would give an answer away stays on the server until the card is graded: the
 * model solution and the criteria (the flag `gradedByCriteria` tells the renderer how to treat confidence meanwhile).
 * Server-only bookkeeping (`knownTap`) never leaves.
 */
export function cardForView(repo: Repo, engine: Engine, chatId: string, card: Card): Card {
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
  const goal = chat.goalId ? goalView(repo, chat.goalId, (g) => engine.capstoneMisses(g)) : null;
  return {
    chat,
    // A step the learner moved on from leaves nothing visible (even if deleting its text failed).
    messages: repo.visibleMessages(chatId).map((m) => ({
      ...m,
      parts: m.parts.map((p) => (p.type === "card" ? { ...p, card: cardForView(repo, engine, chatId, p.card) } : p)),
    })),
    // The final task's criteria are graded hidden: they never reach the renderer.
    goal: goal ? { ...goal, goal: { ...goal.goal, capstoneRubric: null } } : null,
    job: engine.jobState(chatId),
    queued: engine.queued(chatId),
    resume: engine.resumable(chatId)?.kind ?? null,
    openCardId: engine.openCardId(chatId),
    ended: engine.practiceEnded(chatId),
    undone: [...repo.undoneUserMessageIds(chatId)],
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
  const practicable = repo.practicableSet();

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
      t = { id: k, name: def?.name ?? "Other ideas", kind: def?.kind ?? "other", subtopics: [], claims: 0, known: 0, due: 0, dueKnown: 0, parked: 0, practicable: 0 };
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
    if (practicable.has(id)) t.practicable++;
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
  const goal = goalRow ? { id: goalRow.id, title: repo.chat(goalRow.chatId)?.title ?? goalRow.title, claims: goalIds.size } : null;
  return { topics: sorted, nodes, edges: shownEdges, focusTopicId, goal, totalClaims: total, truncated };
}

/** Status as the map and claim panel show it: parking is per goal, so a claim is still to crack if any goal parked it. */
function mapStatus(repo: Repo, ids: string[]): Map<string, ClaimStatus> {
  const status = repo.status(ids, null);
  const parked = new Set<string>();
  // Only while the idea is still in that goal: one that left it (say, cut off by a delete) isn't its to crack.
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

/** Topic id for claims no goal or session brought in. */
export const OTHER_TOPIC = "other";

/** Every claim whose island is `topicId`, over the whole graph (the map may draw only some of them). */
export function topicClaimIds(repo: Repo, topicId: string): string[] {
  const allIds = (repo.db.prepare("SELECT id FROM claims WHERE job_id IS NULL ORDER BY created_at").all() as { id: string }[]).map((r) => r.id);
  const { topics: defs, memberships } = repo.topicMemberships();
  const { home } = assignTopics(defs, memberships, repo.edgesWithPending());
  return allIds.filter((id) => (home.get(id) ?? OTHER_TOPIC) === topicId);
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
