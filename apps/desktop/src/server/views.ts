import type { BurndownView, ChatView, ClaimDetail, ClaimStatus, Goal, GoalView, GraphTopicView, GraphView, PlanItem } from "@lati/contracts";
import { MAX_MEASURE_QUESTIONS, assignTopics, burndown, byCreated, isKnown, isVerdict, neededClaims, premisesFirst, setAsideCount } from "@lati/learning-core";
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
  // Known and parked separately, as the engine and the burndown see them: an idea parked here but known
  // (say, checked in another goal) counts as known, not as still to crack.
  const knownNow = repo.knownSet(ids, null);
  const parkedHere = repo.parkedSet(goalId, null);
  const states = ids.map((id) => ({
    claimId: id,
    target: roles.get(id) === "target",
    known: knownNow.has(id),
    parked: parkedHere.has(id),
    measured: false,
  }));
  const needed = neededClaims(states, edges);
  const neededIfUnparked = neededClaims(
    states.map((s) => ({ ...s, parked: false })),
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
      setAside: !knownNow.has(id) && (parkedHere.has(id) || (neededIfUnparked.has(id) && !needed.has(id))),
      premiseIds: edges.filter((e) => e.claimId === id).map((e) => e.premiseId),
    }));
  const counts = { known: 0, unknown: 0, parked: 0, total: plan.length };
  for (const p of plan) {
    if (p.status === "known") counts.known++;
    else if (p.status === "parked") counts.parked++;
    else counts.unknown++;
  }
  // "Still to crack" counts what setting aside took off the pile, the same way the chart's band and the notices do.
  counts.parked = setAsideCount(states, edges);
  return { goal, plan, counts, burndown: goal.startDate ? goalBurndown(repo, goal) : null, measure: goal.stage === "measure" ? measureProgress(repo, goal, states, edges) : null, practicable: countIn(repo.practicableSet(), ids) };
}

function countIn(set: Set<string>, ids: string[]): number {
  let n = 0;
  for (const id of ids) if (set.has(id)) n++;
  return n;
}

/**
 * "Question 2 · at most 3 more": questions asked so far (the open one included) and an upper bound on how many more.
 * Every question settles at least one idea, so the bound is the ideas still needed and unmeasured (not just the next
 * layer: a miss opens up the ideas under it), within the question budget.
 */
function measureProgress(repo: Repo, goal: Goal, states: { claimId: string; target: boolean; known: boolean; parked: boolean }[], edges: { premiseId: string; claimId: string }[]): { asked: number; more: number } {
  const asked = repo.countCards(goal.chatId, "measure", goal.measureFrom);
  const measured = repo.measuredSet(goal.id);
  const open = repo.openCard(goal.chatId);
  const onCard = new Set(open?.kind === "measure" ? open.claimIds : []);
  const needed = neededClaims(states.map((s) => ({ ...s, measured: false })), edges);
  const unsettled = states.filter((s) => needed.has(s.claimId) && !s.known && !s.parked && !measured.has(s.claimId));
  // A big idea (a target, or one with 3+ ideas under it) can take a second, confirming question.
  const premises = new Map<string, string[]>();
  for (const e of edges) premises.set(e.claimId, [...(premises.get(e.claimId) ?? []), e.premiseId]);
  const below = (id: string) => {
    const seen = new Set<string>();
    const stack = [...(premises.get(id) ?? [])];
    while (stack.length > 0) {
      const p = stack.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      stack.push(...(premises.get(p) ?? []));
    }
    return seen.size;
  };
  let bound = 0;
  // A confirming question never needs confirming itself: an idea already picked right once adds no second question.
  const pickedRight = repo.rightMeasureClaims(goal.chatId, goal.measureFrom);
  const mayConfirm = (id: string, target: boolean) => (target || below(id) >= 3) && !pickedRight.has(id);
  for (const s of unsettled) bound += (onCard.has(s.claimId) ? 0 : 1) + (mayConfirm(s.claimId, s.target) ? 1 : 0);
  return { asked, more: Math.max(0, Math.min(bound, MAX_MEASURE_QUESTIONS - asked)) };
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
  const key = [goal.stage, goal.startDate, goal.endDate, version.v, Math.floor(Date.now() / 60_000), new Date().getTimezoneOffset()].join("|");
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
  const evidence = repo.evidenceHistory([...ids]).map((e) => ({ claimId: e.claimId, type: e.type, confidence: e.confidence, createdAt: e.createdAt, revokedAt: e.revokedAt }));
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
  const reached = goal.stage === "done" ? reachedAt(repo, goal) : null;
  const now = new Date().toISOString();
  // Review: ideas known when the goal was reached that Practice has since shown are slipping.
  const reviewIds: string[] = [];
  if (reached) {
    const nowIso = new Date().toISOString();
    const inForce = (e: (typeof evidence)[number], iso: string) => e.createdAt <= iso && !(e.revokedAt && e.revokedAt <= iso);
    for (const id of ids) {
      const ev = evidence.filter((e) => e.claimId === id);
      // Slipped through a real miss since (not an undone "I know this", which Practice doesn't bring round).
      // Any graded result since that leaves it unknown: a miss, a wrong check, or a right answer given as a guess.
      const missedSince = ev.some((e) => e.createdAt > reached && e.type !== "self_reported" && isVerdict(e.type) && !isKnown([e]));
      if (missedSince && isKnown(ev.filter((e) => inForce(e, reached))) && !isKnown(ev.filter((e) => inForce(e, nowIso)))) reviewIds.push(id);
    }
  }
  return { ...burndown({ start: teachingStart(repo, goal), end: goal.endDate, now, claims, edges, evidence, parkLog }), review: reviewIds.length, reviewIds, reachedAt: reached };
}

/** When a finished goal was reached: its "Goal reached" notice in the chat. */
function reachedAt(repo: Repo, goal: Goal): string | null {
  const row = repo.db
    .prepare("SELECT created_at FROM messages WHERE chat_id = ? AND role = 'system' AND parts LIKE '%Goal reached%' ORDER BY created_at DESC LIMIT 1")
    .get(goal.chatId) as { created_at: string } | undefined;
  return row?.created_at ?? null;
}

/**
 * When teaching started. Goals started before the exact time was stored have only a day; for those, use the
 * "Plan confirmed" notice in the chat, or the end of that day, so the starting count includes the whole plan.
 */
function teachingStart(repo: Repo, goal: Goal): string {
  const start = goal.startDate!;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return start;
  const notice = repo.db
    .prepare("SELECT created_at FROM messages WHERE chat_id = ? AND role = 'system' AND parts LIKE '%Plan confirmed%' ORDER BY created_at LIMIT 1")
    .get(goal.chatId) as { created_at: string } | undefined;
  if (notice) return notice.created_at;
  // Stored as the UTC day; its last moment.
  return new Date(`${start}T23:59:59.999Z`).toISOString();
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
