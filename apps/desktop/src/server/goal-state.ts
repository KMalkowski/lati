import type { Card, Evidence, Goal, SkillHow } from "@lati/contracts";
import {
  MAX_MEASURE_QUESTIONS,
  isKnown,
  isMeasureClick,
  isReached,
  isVerdict,
  pickMeasure,
  probeDue,
  type GoalClaimState,
  type MeasurePick,
} from "@lati/learning-core";
import type { Repo } from "./repo.ts";

/**
 * A goal's claims as Lati reasons about them, derived from evidence alone (no stored state): known (an open goal's
 * target only when reached in writing or by "I know this"), set aside, placed by a click here, missed here. Shared by the engine, the
 * views and the burndown, so they never disagree.
 */
export interface DerivedGoal {
  goal: Goal;
  ids: string[];
  /** Targets in draft order. */
  targets: string[];
  states: GoalClaimState[];
  edges: { premiseId: string; claimId: string }[];
  /** This goal's evidence per claim (committed, plus the job's when asked for), oldest first. */
  evidence: Map<string, Evidence[]>;
  /** Targets given their written probe in this goal's current measuring. */
  probed: Set<string>;
}

/** A right answer that isn't a guess (or "I know this"). */
const passes = (e: Evidence) => isKnown([{ ...e, cardKind: null }]);

/**
 * `jobId`: undefined = everything; null = committed only; string = committed plus that job's writes. `asOf`: only
 * evidence up to that time (for "untested when teaching started").
 */
export function deriveGoal(repo: Repo, goalId: string, jobId?: string | null, asOf?: string): DerivedGoal | null {
  const goal = repo.goal(goalId);
  if (!goal) return null;
  // Looking back, the goal as it was then: ideas added since (a proposed premise) weren't part of it.
  const rows = repo.goalClaims(goalId).filter((r) => !asOf || r.createdAt <= asOf);
  const ids = rows.map((r) => r.claimId);
  const idSet = new Set(ids);
  // Looking back, only links made by then (another goal may have linked these ideas since).
  const edges = repo.allEdges(jobId).filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId) && (!asOf || e.createdAt <= asOf));
  // Looking back (say, at when teaching started): the evidence in force then, including taps undone since.
  const all = asOf ? historyAsOf(repo, ids, asOf) : repo.evidenceFor(ids, jobId);
  const parked = repo.parkedSet(goalId, jobId, asOf);
  const from = goal.measureFrom;
  const evidence = new Map<string, Evidence[]>();
  const probed = new Set<string>();
  const states: GoalClaimState[] = rows.map((r) => {
    const id = r.claimId;
    const ev = all.get(id) ?? [];
    const target = r.role === "target";
    // Whether a goal was reached is settled when it closes: a finished goal's targets read as plainly known since.
    const known = target && goal.stage !== "done" ? isReached(ev) : isKnown(ev);
    // Clicks count only within the current measuring (a skip or a rescope starts it over).
    const click = (e: Evidence) => isMeasureClick(e) && e.goalId === goalId && !(from !== null && e.createdAt <= from);
    const here = ev.filter((e) => isVerdict(e.type) && (isMeasureClick(e) ? click(e) : e.goalId === goalId));
    evidence.set(id, here);
    // A target already answered in writing in this measuring (its probe, or a check) gets no probe; one from before a
    // skip or rescope doesn't count: that measuring was set aside.
    if (target && here.some((e) => !isMeasureClick(e) && (from === null || e.createdAt > from))) probed.add(id);
    const latest = here.at(-1);
    // Placed only while that click is the latest word on it: a later answer anywhere (say, a written miss in
    // another goal) un-places it.
    const latestAnywhere = ev.filter((e) => isVerdict(e.type) && (!isMeasureClick(e) || click(e))).at(-1);
    const isParked = parked.has(id);
    return {
      claimId: id,
      target,
      known,
      parked: isParked,
      measured: here.length > 0,
      placed: !target && !known && !isParked && !!latestAnywhere && click(latestAnywhere) && passes(latestAnywhere),
      missed: !known && !!latest && !passes(latest),
    };
  });
  return { goal, ids, targets: rows.filter((r) => r.role === "target").map((r) => r.claimId), states, edges, evidence, probed };
}

export interface MeasurePlan {
  /** "Where you are" clicks so far in this measuring (the open one included). */
  asked: number;
  /** A target whose written probe is due now (asked before any more clicks). */
  probe: string | null;
  /** The next click, within the budget. */
  next: MeasurePick | null;
  /** Nothing left to ask: measuring ends. */
  done: boolean;
}

/** This measuring's cards, oldest first. */
export function measureCards(repo: Repo, goal: Goal): Card[] {
  return repo.cards(goal.chatId, "measure", goal.measureFrom);
}

/** What Measure asks next: a due target probe first, then the balanced-cut click, until the budget is spent. */
export function measurePlan(repo: Repo, d: DerivedGoal): MeasurePlan {
  const cards = measureCards(repo, d.goal);
  const tally = new Map<string, { cards: number; passes: number; misses: number }>();
  // How each click went, from the evidence (which includes a running job's grade, unlike the card's verdict).
  // The k-th graded click on a claim goes with its k-th click evidence (a claim can be asked again after a later answer
  // elsewhere un-placed it). A click left ungraded (an "I know this" won while it was graded) recorded nothing; the
  // newest card may be the one being graded now.
  const seen = new Map<string, number>();
  for (const [i, c] of cards.entries()) {
    if (c.verdict === null && i < cards.length - 1) continue;
    const claim = c.claimIds[0]!;
    const k = seen.get(claim) ?? 0;
    seen.set(claim, k + 1);
    if (!c.targetId) continue;
    const t = tally.get(c.targetId) ?? { cards: 0, passes: 0, misses: 0 };
    const click = (d.evidence.get(claim) ?? []).filter((e) => isMeasureClick(e))[k];
    tally.set(c.targetId, { cards: t.cards + 1, passes: t.passes + (click && passes(click) ? 1 : 0), misses: t.misses + (click && !passes(click) ? 1 : 0) });
  }
  const asked = cards.length;
  const probe = probeDue(d.states, d.edges, d.probed);
  const next = asked < MAX_MEASURE_QUESTIONS ? pickMeasure({ claims: d.states, edges: d.edges, tally }) : null;
  return { asked, probe, next, done: !probe && !next };
}

/** Committed evidence as it stood at `asOf`: made by then, and not revoked by then. */
function historyAsOf(repo: Repo, ids: string[], asOf: string): Map<string, Evidence[]> {
  const out = new Map<string, Evidence[]>(ids.map((id) => [id, []]));
  for (const e of repo.evidenceHistory(ids)) {
    if (e.createdAt <= asOf && !(e.revokedAt && e.revokedAt <= asOf)) out.get(e.claimId)!.push(e);
  }
  return out;
}

/**
 * When teaching started. Goals started before the exact time was stored have only a day; for those, use the
 * "Plan confirmed" notice in the chat, or the end of that day, so the starting count includes the whole plan.
 */
export function teachingStart(repo: Repo, goal: Goal): string {
  const start = goal.startDate!;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return start;
  const notice = repo.db
    .prepare("SELECT created_at FROM messages WHERE chat_id = ? AND role = 'system' AND parts LIKE '%Plan confirmed%' ORDER BY created_at LIMIT 1")
    .get(goal.chatId) as { created_at: string } | undefined;
  if (notice) return notice.created_at;
  // Stored as the UTC day; its last moment.
  return new Date(`${start}T23:59:59.999Z`).toISOString();
}

/**
 * How each of a finished goal's targets was shown, as of when the goal closed (a later miss in Practice doesn't change
 * it): reached in writing, by "I know this", already held before the goal, set aside, or (goals closed before clicks
 * stopped counting) checked with a quick answer.
 */
export function skillsAtClose(repo: Repo, goal: Goal): { claimId: string; area: string | null; skill: string; how: SkillHow }[] {
  const at = repo.goalReachedAt(goal.chatId) ?? goal.updatedAt;
  const rows = repo.goalClaims(goal.id).filter((r) => r.role === "target");
  const parked = repo.parkedSet(goal.id, null, at);
  const history = historyAsOf(repo, rows.map((r) => r.claimId), at);
  const names = new Map(repo.claims(rows.map((r) => r.claimId)).map((c) => [c.id, c.name]));
  return rows.map((r) => {
    const ev = history.get(r.claimId) ?? [];
    const verdicts = ev.filter((e) => isVerdict(e.type) && !isMeasureClick(e));
    let how: SkillHow;
    if (parked.has(r.claimId)) how = "aside";
    else if (isReached(ev)) {
      const before = ev.filter((e) => e.createdAt <= goal.createdAt);
      const missedSince = verdicts.some((e) => e.createdAt > goal.createdAt && !passes(e));
      const latest = verdicts.at(-1);
      how = isReached(before) && !missedSince ? "already" : latest?.type === "self_reported" ? "self" : "written";
    } else how = isKnown(ev) ? "quick" : "aside";
    return { claimId: r.claimId, area: r.area, skill: r.canDo ?? names.get(r.claimId) ?? "", how };
  });
}

/** A target that counts as reached at close (in writing, by "I know this", or already held). */
export const reachedHow = (how: SkillHow) => how === "written" || how === "self" || how === "already";

/** Areas reached by the other finished goals in `goal`'s line, with the skill that reached each. */
export function lineReached(repo: Repo, goal: Goal): Map<string, string> {
  const out = new Map<string, string>();
  for (const g of repo.goalsInLine(goal.lineId ?? goal.id)) {
    if (g.id === goal.id || g.stage !== "done") continue;
    for (const s of skillsAtClose(repo, g)) if (s.area && reachedHow(s.how) && !out.has(s.area)) out.set(s.area, s.skill);
  }
  return out;
}
