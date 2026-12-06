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
import { isTreeGoal, type Repo } from "./repo.ts";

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
  /**
   * A tree goal's current milestone (or the final task), when this is narrowed to it: its row's steps. `goal.measureFrom`
   * is then the milestone's own.
   */
  milestone: { id: string; measureFrom: string | null; measuredAt: string | null; attemptFrom: string | null } | null;
}

/** A right answer that isn't a guess (or "I know this"). */
const passes = (e: Evidence) => isKnown([{ ...e, cardKind: null }]);

/**
 * `jobId`: undefined = everything; null = committed only; string = committed plus that job's writes. `asOf`: only
 * evidence up to that time (for "untested when teaching started").
 *
 * A tree goal with a current milestone (or on its final task) is narrowed to it, so the engine's steps work on one
 * milestone at a time: its branch, plus whatever the branch rests on from other branches, followed down to what's
 * known (a known idea from another branch is a leaf; an unknown one comes along, with its own unknown premises). The
 * milestone is the only target. `whole` keeps every row (the Plan tab, the done card).
 */
export function deriveGoal(
  repo: Repo,
  goalId: string,
  jobId?: string | null,
  asOf?: string,
  /** `milestoneId`: narrow to that milestone rather than the current one (the Plan tab draws each branch). */
  opts: { whole?: boolean; milestoneId?: string } = {},
): DerivedGoal | null {
  const stored = repo.goal(goalId);
  if (!stored) return null;
  const allRows = repo.goalClaims(goalId);
  const tree = isTreeGoal(stored);
  const activeId = !opts.whole && tree ? (opts.milestoneId ?? stored.currentMilestoneId) : null;
  const activeRow = activeId ? allRows.find((r) => r.claimId === activeId) ?? null : null;
  // A milestone counts its own questions, from when it started (or was skipped and started over).
  const goal = activeRow ? { ...stored, measureFrom: activeRow.measureFrom } : stored;
  // Looking back, the goal as it was then: ideas added since (a proposed premise) weren't part of it.
  let rows = allRows.filter((r) => !asOf || r.createdAt <= asOf);
  let ids = rows.map((r) => r.claimId);
  let idSet = new Set(ids);
  // Looking back, only links made by then (another goal may have linked these ideas since).
  // A tree goal's milestones follow each other in order only: a link in the graph from one (or from the final claim)
  // is no premise here.
  const roots = tree ? new Set(allRows.filter((r) => r.role === "target").map((r) => r.claimId)) : null;
  let edges = repo
    .allEdges(jobId)
    .filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId) && (!asOf || e.createdAt <= asOf) && !roots?.has(e.premiseId));
  // Looking back (say, at when teaching started): the evidence in force then, including taps undone since.
  const all = asOf ? historyAsOf(repo, ids, asOf) : repo.evidenceFor(ids, jobId);
  const parked = repo.parkedSet(goalId, jobId, asOf);
  if (activeRow) {
    // The final task stands alone; a milestone takes its branch and what it rests on, down to what's known.
    const scope = new Set<string>([activeRow.claimId]);
    if (activeRow.claimId !== stored.capstoneClaimId) {
      const known = (id: string) => {
        const row = rows.find((r) => r.claimId === id);
        if (row?.reachedAt) return true;
        const ev = all.get(id) ?? [];
        return row?.role === "target" ? isReached(ev.filter((e) => e.goalId === goalId && (e.cardKind === "check" || e.cardKind === "probe"))) : isKnown(ev);
      };
      const stack = rows.filter((r) => r.branch === activeRow.claimId).map((r) => r.claimId);
      for (const id of stack) scope.add(id);
      while (stack.length > 0) {
        const id = stack.pop()!;
        // Another branch's idea that's known (or set aside) is where the walk stops; this branch's are always followed.
        const own = rows.find((r) => r.claimId === id)?.branch === activeRow.claimId;
        if (!own && (known(id) || parked.has(id))) continue;
        for (const e of edges) {
          if (e.claimId !== id || scope.has(e.premiseId)) continue;
          scope.add(e.premiseId);
          stack.push(e.premiseId);
        }
      }
    }
    rows = rows.filter((r) => scope.has(r.claimId));
    ids = rows.map((r) => r.claimId);
    idSet = new Set(ids);
    edges = edges.filter((e) => idSet.has(e.premiseId) && idSet.has(e.claimId));
  }
  const from = goal.measureFrom;
  const evidence = new Map<string, Evidence[]>();
  const probed = new Set<string>();
  const states: GoalClaimState[] = rows.map((r) => {
    const id = r.claimId;
    const ev = all.get(id) ?? [];
    // Narrowed to a milestone, it's the only target (another milestone this branch rests on is just an idea here).
    const target = r.role === "target" && (!activeRow || id === activeRow.claimId);
    // Whether a goal was reached is settled when it closes: a finished goal's targets read as plainly known since. A
    // tree goal's milestone, once reached in writing, stays reached (a later slip shows in Practice, not here).
    // A tree goal's milestone or final task counts only what was written for it here (a probe or check, graded against
    // its criteria): an "I know this" or a pass in another goal on the same claim doesn't reach it.
    const known =
      r.reachedAt && (!asOf || r.reachedAt <= asOf)
        ? true
        : tree && r.role === "target"
          ? isReached(ev.filter((e) => e.goalId === goalId && (e.cardKind === "check" || e.cardKind === "probe")))
          : r.role === "target" && goal.stage !== "done"
            ? isReached(ev)
            : isKnown(ev);
    // Clicks count only within the current measuring (a skip or a rescope starts it over), and in a tree goal only
    // for the milestone they were asked for (its own measuring, never another's).
    const click = (e: Evidence) =>
      isMeasureClick(e) && e.goalId === goalId && !(from !== null && e.createdAt <= from) && (!tree || !e.targetId || (!!activeRow && e.targetId === activeRow.claimId));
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
  return {
    goal,
    ids,
    targets: rows.filter((r) => r.role === "target" && (!activeRow || r.claimId === activeRow.claimId)).map((r) => r.claimId),
    states,
    edges,
    evidence,
    probed,
    milestone: activeRow ? { id: activeRow.claimId, measureFrom: activeRow.measureFrom, measuredAt: activeRow.measuredAt, attemptFrom: activeRow.attemptFrom } : null,
  };
}

export interface MeasurePlan {
  /** "Where you are" clicks so far in this measuring (the open one included), plus standing "I know this" taps. */
  asked: number;
  /** The due probe came from a part the learner reported knowing (no click placed one): the probe job says so. */
  probeByReport: boolean;
  /** A target whose written probe is due now (asked before any more clicks). */
  probe: string | null;
  /** The next click, within the budget. */
  next: MeasurePick | null;
  /** Nothing left to ask: measuring ends. */
  done: boolean;
}

/** This measuring's cards, oldest first (a tree goal's milestone: only its own). */
export function measureCards(repo: Repo, goal: Goal, milestoneId: string | null = null): Card[] {
  const cards = repo.cards(goal.chatId, "measure", goal.measureFrom);
  return milestoneId ? cards.filter((c) => c.targetId === milestoneId) : cards;
}

/** A measure card closed by "I know this already" whose tap still stands (undone taps free their question). */
const standingTap = (repo: Repo, c: Card) => !!c.answer?.knownAlready && !!c.knownTap && repo.evidenceStands(c.knownTap.evidenceId);

/** Questions this measuring has used: its cards, less those closed by a tap that was undone. The header shares it. */
export function measureAsked(repo: Repo, cards: readonly Card[]): number {
  return cards.filter((c) => !c.answer?.knownAlready || standingTap(repo, c)).length;
}

/** What Measure asks next: a due target probe first, then the balanced-cut click, until the budget is spent. */
export function measurePlan(repo: Repo, d: DerivedGoal): MeasurePlan {
  const all = measureCards(repo, d.goal, d.milestone?.id ?? null);
  // Claims the learner said they know during this measuring (taps that still stand).
  const reported = new Set(all.filter((c) => standingTap(repo, c)).map((c) => c.claimIds[0]!));
  // A card closed by "I know this already" is no click: it's out of the turn tally and the click index.
  const cards = all.filter((c) => !c.answer?.knownAlready);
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
  const asked = measureAsked(repo, all);
  const probe = probeDue(d.states, d.edges, d.probed, reported);
  const probeByReport = probe !== null && probeDue(d.states, d.edges, d.probed) === null;
  const next = asked < MAX_MEASURE_QUESTIONS ? pickMeasure({ claims: d.states, edges: d.edges, tally }) : null;
  return { asked, probeByReport, probe, next, done: !probe && !next };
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
export function skillsAtClose(repo: Repo, goal: Goal): { claimId: string; skill: string; how: SkillHow }[] {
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
    return { claimId: r.claimId, skill: r.canDo ?? names.get(r.claimId) ?? "", how };
  });
}

/** A target that counts as reached at close (in writing, by "I know this", or already held). */
export const reachedHow = (how: SkillHow) => how === "written" || how === "self" || how === "already";
