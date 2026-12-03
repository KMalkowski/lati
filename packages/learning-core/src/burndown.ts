/**
 * A goal's burndown: what's left to understand, against a target line that falls to zero
 * by the end of the end date. Computed from the evidence log, the plan-change log and dated
 * links; nothing is stored twice, and nothing about a past moment changes later, except that moving the end
 * date redraws the whole target line from the start (that's what a new date means).
 *
 * - Left at a moment: plan claims the goal needed then (reachable from a target through claims
 *   not yet known or parked, over the links that existed then), that are unknown and unparked.
 * - Target: from the starting count at the moment teaching started to zero at the end of the end
 *   date, measured continuously, so being on pace reads as "on the line" at any hour.
 * - Scope changes are fair both ways, by their real size: when a claim joining the plan (a found piece),
 *   a new link, a park (or unpark) or an "I know this" tap changes what's left by k, the target changes
 *   by k at that moment and that part falls to zero by the end date. A checked answer or a Practice miss
 *   moves your line by its own idea; any premises it brings into (or takes out of) what's needed are scope.
 *   Changes at the same instant are sized together. Finding a gap never puts you behind; parking or
 *   self-reporting never looks like progress. The target never goes below zero: setting aside more than
 *   the line still expects only takes it to zero. After the end date it stays at zero.
 * - Learned: needed ideas that checked evidence turned known during the day (self-reports don't count).
 */
import type { EdgeLike } from "./graph.ts";
import { isKnown, isMeasureClick, isReached, isVerdict, type EvidenceLike } from "./learning.ts";

export interface BurndownClaim {
  id: string;
  /** When the claim joined the goal's plan. */
  addedAt: string;
  target: boolean;
  /** Added by remediation: a missing piece found while teaching. */
  found: boolean;
}

export interface BurndownInput {
  /** When teaching started (an ISO time). */
  start: string;
  /** Target day, YYYY-MM-DD, or null for no target line. */
  end: string | null;
  /** Now (ISO). Today is its local day. */
  now: string;
  claims: readonly BurndownClaim[];
  /** Committed links among the goal's claims, with when each was made. */
  edges: readonly (EdgeLike & { createdAt: string })[];
  /** Committed evidence, including revoked "I know this" taps with when they were revoked. */
  evidence: readonly (EvidenceLike & { claimId: string; revokedAt?: string | null; goalId?: string | null })[];
  parkLog: readonly { claimId: string; change: "parked" | "unparked"; at: string }[];
  /** This goal: its "Where you are" clicks place ideas (counted after `measureFrom`), which the plan stops at. */
  goalId?: string;
  measureFrom?: string | null;
  /** When a finished goal closed: from then its targets read as plainly known (reaching it was settled then). */
  reachedAt?: string | null;
}

export interface BurndownDay {
  day: string;
  /** Left at the end of the day (now, for today); null for days after today. */
  left: number | null;
  /** Set aside, including what's only reachable through a parked claim. */
  parked: number | null;
  /** The target at the same moment; null without an end date. */
  target: number | null;
  /** Missing pieces found that day. */
  found: number;
  /** Ideas learned that day. */
  learned: number | null;
}

export interface Burndown {
  startCount: number;
  /** Set aside at the start (the parked band's first point). */
  startParked: number;
  /** When teaching started, and the moment this was computed (ISO), for placing points in time. */
  startedAt: string;
  now: string;
  days: BurndownDay[];
  /** Target minus left now: positive = ahead of the line. Null without an end date. */
  ahead: number | null;
  left: number;
  parked: number;
  /** Ideas learned today. */
  today: number;
  /** Checks that turned a needed idea known since teaching started (relearning counts again), whatever rows are plotted. */
  learnedTotal: number;
  /** Checked ideas forgotten since teaching started (a check or Practice miss turned them unknown). */
  forgottenTotal: number;
  /** Net progress for a pace: ideas known by checking now that weren't at the start, minus those that slipped. */
  netLearned: number;
  /** Found pieces at the moment the target stepped up for them. */
  foundMarks: { at: string; value: number; count: number }[];
  /** What's left at the start, at each moment it changed, and now: your line, exactly. */
  leftLine: { at: string; value: number }[];
  /** Still to crack at the start, at each moment it changed, and now: the band, exactly. */
  parkedLine: { at: string; value: number }[];
  /** The target as exact vertices (it's straight between changes and steps at them); null without an end date. */
  targetLine: { at: string; value: number }[] | null;
  /** Whole days from today to the end date (0 on the day). Null without one. */
  daysLeft: number | null;
  /** The end date has passed with work left. */
  overdue: boolean;
}

const DAY_MS = 86_400_000;
/** At most about this many rows are returned; longer spans are sampled (today and the end date always kept). */
export const MAX_BURNDOWN_ROWS = 400;

/** Local YYYY-MM-DD for a time. */
export function dayKey(time: Date): string {
  const y = time.getFullYear();
  const m = String(time.getMonth() + 1).padStart(2, "0");
  const d = String(time.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function dayStart(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

/** Whole local days from a to b (YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  return Math.round((dayStart(b).getTime() - dayStart(a).getTime()) / DAY_MS);
}

function addDays(day: string, n: number): string {
  const t = dayStart(day);
  t.setDate(t.getDate() + n);
  return dayKey(t);
}

const roundTarget = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);
const endOfDay = (day: string) => new Date(dayStart(addDays(day, 1)).getTime() - 1);

export function burndown(input: BurndownInput): Burndown {
  const startTime = new Date(input.start);
  const startDay = dayKey(startTime);
  const now = new Date(input.now);
  const today = dayKey(now);

  type Ev = EvidenceLike & { claimId: string; revokedAt?: string | null; goalId?: string | null };
  const evidenceBy = new Map<string, Ev[]>();
  for (const e of input.evidence) (evidenceBy.get(e.claimId) ?? evidenceBy.set(e.claimId, []).get(e.claimId)!).push(e);
  for (const list of evidenceBy.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const parkBy = new Map<string, { change: "parked" | "unparked"; at: string }[]>();
  for (const p of input.parkLog) (parkBy.get(p.claimId) ?? parkBy.set(p.claimId, []).get(p.claimId)!).push(p);
  for (const list of parkBy.values()) list.sort((a, b) => a.at.localeCompare(b.at));

  const startIso = startTime.toISOString();
  const nowIso = now.toISOString();
  /** After the start and not after now. */
  const inWindow = (iso: string) => iso > startIso && iso <= nowIso;

  /** Evidence in force at a moment: made by then, and not revoked by then. */
  const inForce = (e: Ev, iso: string) => e.createdAt <= iso && !(e.revokedAt && e.revokedAt <= iso);
  /** A state that changes only at known instants, looked up by binary search: the value at the last instant ≤ iso. */
  type Line = { at: string; value: boolean }[];
  const lookup = (line: Line | undefined, iso: string) => {
    if (!line) return false;
    let lo = 0;
    let hi = line.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (line[mid]!.at <= iso) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found >= 0 && line[found]!.value;
  };
  const instants = (list: Ev[]) => [...new Set(list.flatMap((e) => (e.revokedAt ? [e.createdAt, e.revokedAt] : [e.createdAt])))].toSorted();
  // Each idea's known state, and its known-by-checking state (an "I know this" tap is never learning).
  const knownLine = new Map<string, Line>();
  const verifiedLine = new Map<string, Line>();
  // A goal's target is known only once reached in writing (or by "I know this").
  const targets = new Set(input.claims.filter((c) => c.target).map((c) => c.id));
  // Placed: this goal's latest verdict on it is a click that passed (not a target, not known).
  const placedLine = new Map<string, Line>();
  const measuredFrom = input.measureFrom ?? null;
  const reachedAt = input.reachedAt ?? null;
  for (const [id, list] of evidenceBy) {
    const target = targets.has(id);
    const times = target && reachedAt ? [...new Set([...instants(list), reachedAt])].toSorted() : instants(list);
    // A target: reached in writing until the goal closed; plainly known from then on.
    const known = (ev: Ev[], t: string) => (target ? isReached(ev) || (reachedAt !== null && t >= reachedAt && isKnown(ev)) : isKnown(ev));
    knownLine.set(id, times.map((t) => ({ at: t, value: known(list.filter((e) => inForce(e, t)), t) })));
    verifiedLine.set(
      id,
      times.map((t) => ({ at: t, value: known(list.filter((e) => inForce(e, t) && e.type !== "self_reported"), t) })),
    );
    if (input.goalId && !targets.has(id)) {
      placedLine.set(
        id,
        times.map((t) => {
          // This goal's clicks (in the current measuring) and verdicts from anywhere else that aren't clicks.
          const here = list.filter(
            (e) => inForce(e, t) && isVerdict(e.type) && (isMeasureClick(e) ? e.goalId === input.goalId && !(measuredFrom !== null && e.createdAt <= measuredFrom) : true),
          );
          const latest = here.at(-1);
          return { at: t, value: !!latest && isMeasureClick(latest) && isKnown([{ ...latest, cardKind: null }]) && !isKnown(list.filter((e) => inForce(e, t))) };
        }),
      );
    }
  }
  const knownAt = (id: string, iso: string) => lookup(knownLine.get(id), iso);
  const verifiedAt = (id: string, iso: string) => lookup(verifiedLine.get(id), iso);
  const parkedAt = (id: string, iso: string) => (parkBy.get(id) ?? []).filter((p) => p.at <= iso).at(-1)?.change === "parked";
  const placedAt = (id: string, iso: string) => lookup(placedLine.get(id), iso) && !parkedAt(id, iso);

  // The plan only changes at these instants, so the state at any moment is the state at the last one before it.
  // That makes "just before a moment" the same as that moment with all its changes undone.
  const changeTimes = [
    ...new Set([
      ...input.claims.map((c) => c.addedAt),
      ...input.edges.map((e) => e.createdAt),
      ...input.parkLog.map((p) => p.at),
      ...input.evidence.flatMap((e) => (e.revokedAt ? [e.createdAt, e.revokedAt] : [e.createdAt])),
      ...(reachedAt ? [reachedAt] : []),
    ]),
  ].toSorted();
  const memo = new Map<number, ReturnType<typeof compute>>();
  /** The plan as it stood at a moment. */
  const at = (cutoff: Date) => {
    const iso = cutoff.toISOString();
    let lo = 0;
    let hi = changeTimes.length - 1;
    let k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (changeTimes[mid]! <= iso) {
        k = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    let s = memo.get(k);
    if (!s) memo.set(k, (s = compute(k < 0 ? "" : changeTimes[k]!)));
    return s;
  };
  // Premises of each claim with when each link was made, built once (the same walk as `neededClaims`).
  const premisesOf = new Map<string, { id: string; at: string }[]>();
  for (const e of input.edges) (premisesOf.get(e.claimId) ?? premisesOf.set(e.claimId, []).get(e.claimId)!).push({ id: e.premiseId, at: e.createdAt });
  function compute(iso: string) {
    const present = new Map(
      input.claims.filter((c) => c.addedAt <= iso).map((c) => [c.id, { target: c.target, known: knownAt(c.id, iso), parked: parkedAt(c.id, iso), placed: placedAt(c.id, iso) }]),
    );
    // Needed: reachable from a target through claims neither known nor parked, over the links that existed then.
    const walk = (stopAtParked: boolean) => {
      const needed = new Set<string>();
      const stack = [...present].filter(([, c]) => c.target).map(([id]) => id);
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (needed.has(id)) continue;
        needed.add(id);
        const c = present.get(id)!;
        if (c.known || c.placed || (stopAtParked && c.parked)) continue;
        for (const p of premisesOf.get(id) ?? []) if (p.at <= iso && present.has(p.id)) stack.push(p.id);
      }
      return needed;
    };
    const needed = walk(true);
    // What the goal would need if nothing were parked: the gap between that and what's left is what parking set aside.
    const unparked = walk(false);
    const left = new Set<string>();
    const known = new Set<string>();
    // Still to crack: unknown claims set aside, and unknown ones needed only through them.
    let parked = 0;
    for (const [id, c] of present) {
      if (c.known) known.add(id);
      if (needed.has(id) && !c.known && !c.parked && !c.placed) left.add(id);
      else if (!c.known && !c.placed && (c.parked || (unparked.has(id) && !needed.has(id)))) parked++;
    }
    return { left, parked, known, needed };
  }

  const addedAt = new Map(input.claims.map((c) => [c.id, c.addedAt]));
  const startState = at(startTime);
  const startCount = startState.left.size;

  // Everything that happened after the start, grouped by instant.
  type Moment = { structural: boolean; evidence: Set<string>; found: string[]; verdicts: Set<string>; unparked: Set<string> };
  const moments = new Map<string, Moment>();
  const moment = (iso: string) => {
    let m = moments.get(iso);
    if (!m) moments.set(iso, (m = { structural: false, evidence: new Set(), found: [], verdicts: new Set(), unparked: new Set() }));
    return m;
  };
  for (const c of input.claims) {
    if (!inWindow(c.addedAt)) continue;
    moment(c.addedAt).structural = true;
    if (c.found) moment(c.addedAt).found.push(c.id);
  }
  for (const e of input.edges) if (inWindow(e.createdAt)) moment(e.createdAt).structural = true;
  for (const p of input.parkLog) {
    if (!inWindow(p.at)) continue;
    moment(p.at).structural = true;
    if (p.change === "unparked") moment(p.at).unparked.add(p.claimId);
  }
  for (const ev of input.evidence) {
    if (inWindow(ev.createdAt)) {
      moment(ev.createdAt).evidence.add(ev.claimId);
      if (ev.type !== "self_reported" && isVerdict(ev.type)) moment(ev.createdAt).verdicts.add(ev.claimId);
    }
    // Undoing an "I know this" tap is scope too: the idea comes back without anyone forgetting it.
    if (ev.revokedAt && inWindow(ev.revokedAt)) {
      moment(ev.revokedAt).evidence.add(ev.claimId);
    }
  }
  // Closing the goal settles its targets: one closed on a choice check (the old rules) is known from then on.
  if (reachedAt && inWindow(reachedAt)) {
    for (const id of targets) {
      if (!evidenceBy.has(id)) continue;
      moment(reachedAt).evidence.add(id);
      moment(reachedAt).verdicts.add(id);
    }
  }

  // The target, continuously, reaching zero at the end of the end date.
  /** A target change at `time`: a line of height `size` that falls to zero at the end date, measured from `from`. */
  const changes: { time: Date; from: number; size: number; found: number }[] = [];
  let forgottenTotal = 0;
  // What each idea's leaving the pile (by scope: a park, a tap, its only dependent being set aside or known)
  // took off the target, and from when. When that idea comes back, by whatever route, it gives back exactly that
  // line, so park-then-unpark nets zero however long apart and in whatever order. An idea that never took
  // anything (a found piece, work set aside before the start) comes back as a fresh line.
  const taken = new Map<string, { from: number; size: number }>();
  // What's left at each moment it changed, for drawing your line exactly (it steps; it doesn't slope).
  const leftMoves: { at: string; value: number }[] = [];
  // Confirmations of taps that took a line on this goal: the only tapped ideas a check counts as learned.
  const confirmed = new Set<string>();
  const parkedMoves: { at: string; value: number }[] = [];
  const t1 = input.end ? dayStart(addDays(input.end, 1)).getTime() : null;
  const rawTarget = (t: Date): number | null => {
    if (t1 === null) return null;
    // A line of height 1 that starts at `from` and falls to zero at t1 (after the end date, everything is zero).
    const share = (from: number) => (t1 - from > 0 ? Math.max(0, t1 - t.getTime()) / (t1 - from) : 0);
    let value = t.getTime() < startTime.getTime() ? startCount : startCount * share(startTime.getTime());
    for (const ch of changes) if (ch.time.getTime() <= t.getTime()) value += ch.size * share(ch.from);
    return value;
  };
  const target = (t: Date): number | null => {
    const v = rawTarget(t);
    return v === null ? null : Math.max(0, v); // only rounding can dip below zero
  };

  // Scope changes, in time order: what each moment changed in what's left, minus checked ideas that actually
  // turned known or unknown (that's progress or forgetting, not scope).
  for (const iso of [...moments.keys()].toSorted()) {
    const m = moments.get(iso)!;
    const t = new Date(iso);
    const justBefore = new Date(t.getTime() - 1);
    const beforeIso = justBefore.toISOString();
    // Most moments are evidence that changes no one's known state (a Practice recall on a known idea): nothing to size.
    // (A check that confirms an idea known only by a tap isn't quiet: its checked state changes.)
    if (
      !m.structural &&
      [...m.evidence].every((id) => knownAt(id, iso) === knownAt(id, beforeIso) && verifiedAt(id, iso) === verifiedAt(id, beforeIso) && placedAt(id, iso) === placedAt(id, beforeIso))
    )
      continue;
    const after = at(t);
    const before = at(justBefore);
    // A check's own idea moving is progress or forgetting, not scope. A slipped "I know this" (known only by a
    // tap) was never learned, so its coming back is scope: it gives back what the tap took.
    const own = new Set<string>();
    for (const id of m.verdicts) {
      if (before.left.has(id) && after.known.has(id)) {
        own.add(id);
      } else if (before.known.has(id) && after.left.has(id) && verifiedAt(id, beforeIso)) {
        own.add(id);
        forgottenTotal++;
      }
    }
    const leaving = [...before.left].filter((id) => !after.left.has(id) && !own.has(id));
    const returning = [...after.left].filter((id) => !before.left.has(id) && !own.has(id));
    if (after.left.size !== before.left.size) leftMoves.push({ at: iso, value: after.left.size });
    if (after.parked !== before.parked) parkedMoves.push({ at: iso, value: after.parked });
    const found = m.found.filter((id) => after.left.has(id)).length;
    // Each part sized on its own (a job commits at one instant, so a check, a found piece and a link can share
    // one), in this order: returning ideas give back the lines they took; then leaving ideas take their share,
    // floored at zero against the target as it stands after those give-backs; then new ones (found pieces, work
    // set aside before the start, newly linked premises) get fresh lines, which nothing at this instant can eat.
    const at0 = t.getTime();
    let fresh = 0;
    // A forgotten idea that rejoins the plan (it had left by scope earlier, then was learned elsewhere) also
    // gets back what its earlier removal took; its own +1 is the honest forgetting.
    for (const id of own) {
      if (!after.left.has(id)) continue;
      const line = taken.get(id);
      if (!line) continue;
      taken.delete(id);
      if (line.size < 0) changes.push({ time: t, from: line.from, size: -line.size, found: 0 });
    }
    for (const id of returning) {
      const line = taken.get(id);
      if (!line) {
        fresh++;
        continue;
      }
      taken.delete(id);
      if (line.size < 0) {
        changes.push({ time: t, from: line.from, size: -line.size, found: 0 });
      }
    }
    // An idea that left by scope and is now known by checking, needed again and not set aside gives back what
    // its leaving took: learned elsewhere while set aside, then brought back (directly or by its dependent coming
    // back), or an "I know this" tap later confirmed by a check. A temporary removal never lowers the target for good.
    for (const [id, line] of taken) {
      if (returning.includes(id) || !verifiedAt(id, iso) || !after.needed.has(id) || parkedAt(id, iso)) continue;
      taken.delete(id);
      if (line.size < 0) changes.push({ time: t, from: line.from, size: -line.size, found: 0 });
      // A check confirming an idea known only by a tap (one that took a line here) is when it's learned.
      if (!verifiedAt(id, beforeIso)) confirmed.add(`${id}@${iso}`);
    }
    if (leaving.length > 0) {
      // Premises re-exposed at this same instant (not found pieces) offset what leaves, so a straight swap (one
      // answer missing one idea and recalling another) is neutral even near the date; found pieces keep their
      // full line whatever leaves alongside them.
      const available = rawTarget(t);
      const offset = Math.max(0, fresh - found);
      const take = available === null ? 0 : -Math.min(leaving.length, offset + Math.max(0, available));
      for (const id of leaving) taken.set(id, { from: at0, size: take / leaving.length });
      if (take !== 0) changes.push({ time: t, from: at0, size: take, found: 0 });
    }
    if (fresh > 0 || found > 0) changes.push({ time: t, from: at0, size: fresh, found });
  }

  // Rows: one per day from the start through the later of today and the end date, sampled if very long.
  const lastDay = input.end && input.end > today ? input.end : today;
  const total = Math.max(0, daysBetween(startDay, lastDay));
  const step = Math.max(1, Math.ceil((total + 1) / MAX_BURNDOWN_ROWS));
  const dayList = new Set<string>();
  for (let i = 0; i <= total; i += step) dayList.add(addDays(startDay, i));
  for (const must of [today, input.end, lastDay]) if (must && must >= startDay && must <= lastDay) dayList.add(must);

  // Each idea's checked flips to known: a check (not a self-report) that turned it known, kept only if the
  // idea was on the goal's pile just before. Relearning a forgotten idea counts; so does one whose "I know this"
  // was undone. A self-report, a failed check or a note never does.
  const flips = new Map<string, string[]>();
  for (const [id, list] of evidenceBy) {
    const kept: string[] = [];
    // Each checked verdict, and for a target the goal's closing (which settles one closed on a choice check).
    const when = list.filter((e) => e.type !== "self_reported" && isVerdict(e.type)).map((e) => e.createdAt);
    if (reachedAt && targets.has(id)) when.push(reachedAt);
    for (const settledAt of [...new Set(when)].toSorted()) {
      if (!inWindow(settledAt)) continue;
      const before = new Date(Date.parse(settledAt) - 1);
      const beforeIso = before.toISOString();
      if (!verifiedAt(id, settledAt) || verifiedAt(id, beforeIso)) continue;
      // On the pile just before, or needed and known only by an "I know this" tap (the check confirms it: that's
      // when it's learned).
      const plan = at(before);
      // On the pile just before; or a tap confirmed here that gave back the line it took on this goal (a tap made
      // before the start, on a parked idea, or off this goal's pile took nothing, so confirming it is upkeep).
      if (plan.left.has(id) || confirmed.has(`${id}@${settledAt}`)) kept.push(settledAt);
    }
    if (kept.length > 0) flips.set(id, kept);
  }
  /** Ideas learned in (from, to]: verified known at `to`, through a kept flip in the window. */
  const learnedBetween = (knownNow: Set<string>, from: string, to: string) => {
    let n = 0;
    for (const id of knownNow) {
      const f = flips.get(id);
      if (f && f.some((t) => t > from && t <= to) && verifiedAt(id, to) && !verifiedAt(id, from)) n++;
    }
    return n;
  };

  const days: BurndownDay[] = [];
  let prevDay = "";
  for (const day of [...dayList].toSorted()) {
    const past = day <= today;
    const when = day === today ? now : endOfDay(day);
    const state = past ? at(when) : null;
    let learned: number | null = null;
    if (state) {
      // Learned that day: unknown when the day (or teaching) began, verified known by its end. Joining the plan isn't learning.
      // From the end of the previous day (so a check at exactly midnight belongs to this one), or from the start.
      const fromTime = new Date(Math.max(dayStart(day).getTime() - 1, startTime.getTime()));
      const from = fromTime.toISOString();
      const to = when.toISOString();
      learned = learnedBetween(state.known, from, to);
    }
    // Found pieces since the previous row (rows may be sampled on long spans).
    const found = changes.filter((c) => c.found > 0 && dayKey(c.time) > prevDay && dayKey(c.time) <= day).reduce((n, c) => n + c.found, 0);
    prevDay = day;
    days.push({
      day,
      left: state ? state.left.size : null,
      parked: state ? state.parked : null,
      // The target at the same moment as what's left (so a change at midnight lands on the new day), to 3 places.
      target: roundTarget(target(when)),
      found,
      learned,
    });
  }

  const nowState = at(now);
  const left = nowState.left.size;
  const nowTarget = rawTarget(now);
  const daysLeft = input.end ? daysBetween(today, input.end) : null;

  // The target's exact shape: straight between changes, a step at each, zero from the end of the end date.
  let targetLine: { at: string; value: number }[] | null = null;
  if (t1 !== null) {
    const point = (t: number, v: number | null) => ({ at: new Date(t).toISOString(), value: Math.max(0, v ?? 0) });
    const s0 = startTime.getTime();
    targetLine = [point(s0, startCount)];
    for (const t of [...new Set(changes.map((c) => c.time.getTime()))].toSorted((a, b) => a - b)) {
      if (t >= t1 || t <= s0) continue;
      targetLine.push(point(t - 1, rawTarget(new Date(t - 1))), point(t, rawTarget(new Date(t))));
    }
    if (t1 > s0) targetLine.push(point(t1, 0));
    const lastEnd = dayStart(addDays(lastDay, 1)).getTime();
    if (lastEnd > Math.max(t1, s0)) targetLine.push(point(lastEnd, 0));
  }
  return {
    startCount,
    startParked: startState.parked,
    startedAt: startIso,
    now: now.toISOString(),
    days,
    // The target never goes below zero, so you're never more behind than what's left.
    ahead: nowTarget === null ? null : Math.trunc(Math.max(nowTarget - left, -left) * 10) / 10 || 0,
    left,
    parked: nowState.parked,
    today: days.find((d) => d.day === today)?.learned ?? 0,
    learnedTotal: [...flips.values()].reduce((n, f) => n + f.length, 0),
    // Found pieces where the target stepped up for them: the moment, the target just after, and how many.
    leftLine: [{ at: startIso, value: startCount }, ...leftMoves, { at: nowIso, value: left }],
    parkedLine: [{ at: startIso, value: startState.parked }, ...parkedMoves, { at: nowIso, value: nowState.parked }],
    foundMarks: changes
      .filter((c) => c.found > 0)
      .map((c) => ({ at: c.time.toISOString(), value: Math.max(0, rawTarget(c.time) ?? 0), count: c.found })),
    // Net progress for a pace: ideas known by checking now that weren't at the start (learned on this goal's
    // pile), minus ideas known by checking at the start that are back on the pile now.
    netLearned:
      [...flips.keys()].filter((id) => verifiedAt(id, nowIso) && !((addedAt.get(id) ?? "") <= startIso && verifiedAt(id, startIso))).length -
      [...nowState.left].filter((id) => (addedAt.get(id) ?? "") <= startIso && verifiedAt(id, startIso)).length,
    forgottenTotal,
    targetLine,
    daysLeft: daysLeft === null ? null : Math.max(0, daysLeft),
    overdue: daysLeft !== null && daysLeft < 0 && left > 0,
  };
}
