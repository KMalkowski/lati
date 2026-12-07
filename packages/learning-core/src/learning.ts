import { isGuess, type Confidence, type EvidenceType, type Verdict } from "@lati/contracts";
import { premisesFirst, type EdgeLike } from "./graph.ts";

/** Draft trees go at most this many levels below a target. */
export const MAX_DEPTH = 4;
/** New checks after the first one before the Tutor must propose a premise. */
export const MAX_RECHECKS = 2;
/** Premise proposals per claim before it is parked. */
export const MAX_PROPOSALS = 2;
/** "Where you are" asks at most this many questions per goal; what's still unmeasured then counts as to learn. */
export const MAX_MEASURE_QUESTIONS = 6;
/** First turn plus follow-ups per job. */
export const MAX_TURNS_PER_JOB = 4;

export interface EvidenceLike {
  type: EvidenceType;
  confidence: Confidence | null;
  createdAt: string;
  /** The card that produced it, if any ("measure" clicks place an idea in its goal; they never make it known). */
  cardKind?: string | null;
  /** Answered in the learner's own words (false: a pick from choices; null: recorded before this was kept). */
  written?: boolean | null;
  /** "card": "I know this already" on a card. It makes an idea known, but never reaches a goal's target. */
  origin?: string | null;
}

/** A "Where you are" click: it places an idea in its goal and never counts towards known. */
export const isMeasureClick = (e: { cardKind?: string | null }) => e.cardKind === "measure";

const VERDICT_TYPES = new Set<EvidenceType>([
  "explained_back",
  "checked_correct",
  "checked_wrong",
  "recalled",
  "missed",
  "self_reported",
]);
const POSITIVE_TYPES = new Set<EvidenceType>(["explained_back", "checked_correct", "recalled"]);

/** A graded verdict (a check, a recall, a self-report), as opposed to a note like "taught". */
export const isVerdict = (type: EvidenceType) => VERDICT_TYPES.has(type);

/**
 * The spec's "known" rule. Only verdict-bearing evidence counts, so a later
 * `taught` entry never flips a claim back to unknown. `evidence` may be in
 * any order.
 */
export function isKnown(evidence: readonly EvidenceLike[]): boolean {
  let latest: EvidenceLike | null = null;
  for (const e of evidence) {
    if (!VERDICT_TYPES.has(e.type) || isMeasureClick(e)) continue;
    if (latest === null || e.createdAt >= latest.createdAt) latest = e;
  }
  if (latest === null) return false;
  if (latest.type === "self_reported") return true;
  return POSITIVE_TYPES.has(latest.type) && !isGuess(latest.confidence);
}

/**
 * A goal's target is reached only through a written answer or the learner's own "I know this": a right pick from
 * choices (a click while measuring, a choice check in another goal, a Practice pick) never closes a goal, though a
 * miss or a guess, however given, still undoes it. An old answer no card could vouch for as written (`written` null)
 * doesn't count; evidence that doesn't carry the mark at all (`written` undefined) is taken as written. A card's "I know
 * this already" tap never counts here: targets keep their written bar across goals.
 */
export function isReached(evidence: readonly EvidenceLike[]): boolean {
  const pickedPass = (e: EvidenceLike) => POSITIVE_TYPES.has(e.type) && !isGuess(e.confidence) && (e.written === false || e.written === null);
  // "I know this already" on a card (in any goal) never stands in for a target's written answer.
  const cardTap = (e: EvidenceLike) => e.type === "self_reported" && e.origin === "card";
  return isKnown(evidence.filter((e) => !pickedPass(e) && !cardTap(e)));
}

export function isSelfReported(evidence: readonly EvidenceLike[]): boolean {
  let latest: EvidenceLike | null = null;
  for (const e of evidence) {
    if (!VERDICT_TYPES.has(e.type) || isMeasureClick(e)) continue;
    if (latest === null || e.createdAt >= latest.createdAt) latest = e;
  }
  return latest?.type === "self_reported";
}

/** Maps a graded card to evidence. A partial answer is not a pass. */
export function evidenceForVerdict(
  kind: "measure" | "check" | "problem" | "probe",
  verdict: Verdict,
): EvidenceType {
  const pass = verdict === "correct";
  if (kind === "problem") return pass ? "recalled" : "missed";
  return pass ? "checked_correct" : "checked_wrong";
}

// ─── Goal state ───────────────────────────────────────────────────────────

export interface GoalClaimState {
  claimId: string;
  target: boolean;
  parked: boolean;
  known: boolean;
  /** Has any verdict evidence recorded in this goal (measured). */
  measured: boolean;
  /**
   * Placed by a "Where you are" click in this goal: the floor sits here, so the plan stops descending (like a known
   * claim), but it isn't known anywhere and isn't taught.
   */
  placed?: boolean;
  /** Its latest verdict in this goal is a miss (or a guess): where the learner's reasoning runs out. */
  missed?: boolean;
}

/**
 * Claims the goal still needs: reachable from a target through claims that
 * are neither known nor parked. Premises of a known claim aren't needed.
 */
export function neededClaims(claims: readonly GoalClaimState[], edges: readonly EdgeLike[]): Set<string> {
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const premises = new Map<string, string[]>();
  for (const e of edges) {
    if (!byId.has(e.premiseId) || !byId.has(e.claimId)) continue;
    const list = premises.get(e.claimId);
    if (list) list.push(e.premiseId);
    else premises.set(e.claimId, [e.premiseId]);
  }
  const needed = new Set<string>();
  const stack = claims.filter((c) => c.target).map((c) => c.claimId);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (needed.has(id)) continue;
    needed.add(id);
    const c = byId.get(id)!;
    if (c.known || c.parked || c.placed) continue;
    for (const p of premises.get(id) ?? []) stack.push(p);
  }
  return needed;
}

/**
 * "Still to crack": unknown claims set aside, and unknown claims needed only through them. Shared by the
 * burndown's band, the completion notices and the panel.
 */
export function setAsideCount(claims: readonly GoalClaimState[], edges: readonly EdgeLike[]): number {
  const needed = neededClaims(claims, edges);
  const ifUnparked = neededClaims(
    claims.map((c) => ({ ...c, parked: false })),
    edges,
  );
  let n = 0;
  for (const c of claims) {
    if (c.known || c.placed || (needed.has(c.claimId) && !c.parked)) continue;
    if (c.parked || ifUnparked.has(c.claimId)) n++;
  }
  return n;
}

/** Needed, unknown, unparked claims in teaching order (premises first). */
export function planOrder(claims: readonly GoalClaimState[], edges: readonly EdgeLike[]): string[] {
  const ordered = premisesFirst(
    claims.map((c) => c.claimId),
    edges,
  );
  const byId = new Map(claims.map((c) => [c.claimId, c]));
  const needed = neededClaims(claims, edges);
  return ordered.filter((id) => {
    const c = byId.get(id)!;
    return needed.has(id) && !c.known && !c.parked && !c.placed;
  });
}

export function goalDone(claims: readonly GoalClaimState[]): boolean {
  const targets = claims.filter((c) => c.target);
  return targets.length > 0 && targets.every((c) => c.known || c.parked);
}

// ─── Teach decisions after a graded check ─────────────────────────────────

export type TeachDecision =
  | { type: "advance" }
  | { type: "recheck"; attempt: number }
  | { type: "propose_premise" }
  | { type: "park"; reason: "depth" | "proposals" };

/**
 * `checkAttempts` counts graded checks on this claim including the one just
 * graded. `proposals` counts premises already proposed for it.
 */
export function decideAfterCheck(input: {
  known: boolean;
  checkAttempts: number;
  proposals: number;
  depth: number;
  isProposedPremise: boolean;
}): TeachDecision {
  if (input.known) return { type: "advance" };
  if (input.checkAttempts <= MAX_RECHECKS) return { type: "recheck", attempt: input.checkAttempts + 1 };
  if (input.isProposedPremise || input.depth >= MAX_DEPTH) return { type: "park", reason: "depth" };
  if (input.proposals >= MAX_PROPOSALS) return { type: "park", reason: "proposals" };
  return { type: "propose_premise" };
}

// ─── Practice scheduling (spec: "Practice scheduling (simple)") ───────────

export const REVIEW_INTERVAL_DAYS = [1, 3, 7, 21, 60] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ScheduleState {
  step: number;
  dueAt: string;
}

/** A claim enters the schedule when it first becomes known. */
export function firstSchedule(now: Date): ScheduleState {
  return { step: 0, dueAt: new Date(now.getTime() + REVIEW_INTERVAL_DAYS[0] * DAY_MS).toISOString() };
}

/** Good recall advances 1 → 3 → 7 → 21 → 60 → 60; a miss or a guess goes back to 1 day. */
export function nextSchedule(current: ScheduleState, goodRecall: boolean, now: Date): ScheduleState {
  const step = goodRecall ? Math.min(current.step + 1, REVIEW_INTERVAL_DAYS.length - 1) : 0;
  return { step, dueAt: new Date(now.getTime() + REVIEW_INTERVAL_DAYS[step]! * DAY_MS).toISOString() };
}
