import { isGuess, type Confidence, type EvidenceType, type Verdict } from "@lati/contracts";
import { premisesFirst, type EdgeLike } from "./graph.ts";

export const MAX_DEPTH = 4;
export const MAX_RECHECKS = 2;
export const MAX_PROPOSALS = 2;
export const MAX_BACKGROUND_LEVELS = 2;

export function premiseLimit(input: { proposals: number; backgroundLevels: number }): "depth" | "proposals" | null {
  if (input.backgroundLevels >= MAX_BACKGROUND_LEVELS) return "depth";
  if (input.proposals >= MAX_PROPOSALS) return "proposals";
  return null;
}

export const MAX_MEASURE_QUESTIONS = 12;
export const MAX_TURNS_PER_JOB = 4;

export interface EvidenceLike {
  type: EvidenceType;
  confidence: Confidence | null;
  createdAt: string;
  cardKind?: string | null;
}

// "Where you are" clicks place ideas in their goal; they never make one known.
export const isMeasureClick = (e: { cardKind?: string | null }) => e.cardKind === "measure";

const VERDICT_TYPES = new Set<EvidenceType>([
  "checked_correct",
  "checked_wrong",
  "recalled",
  "missed",
  "self_reported",
]);
const POSITIVE_TYPES = new Set<EvidenceType>(["checked_correct", "recalled"]);

export const isVerdict = (type: EvidenceType) => VERDICT_TYPES.has(type);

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

export function isSelfReported(evidence: readonly EvidenceLike[]): boolean {
  let latest: EvidenceLike | null = null;
  for (const e of evidence) {
    if (!VERDICT_TYPES.has(e.type) || isMeasureClick(e)) continue;
    if (latest === null || e.createdAt >= latest.createdAt) latest = e;
  }
  return latest?.type === "self_reported";
}

export function evidenceForVerdict(
  kind: "measure" | "check" | "problem" | "probe",
  verdict: Verdict,
): EvidenceType {
  const pass = verdict === "correct";
  if (kind === "problem") return pass ? "recalled" : "missed";
  return pass ? "checked_correct" : "checked_wrong";
}

export interface GoalClaimState {
  claimId: string;
  target: boolean;
  parked: boolean;
  known: boolean;
  placed?: boolean;
  missed?: boolean;
}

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

type TeachDecision =
  | { type: "advance" }
  | { type: "recheck"; attempt: number }
  | { type: "propose_premise" }
  | { type: "park" };

export function decideAfterCheck(input: {
  known: boolean;
  checkAttempts: number;
  proposals: number;
  backgroundLevels: number;
}): TeachDecision {
  if (input.known) return { type: "advance" };
  if (input.checkAttempts <= MAX_RECHECKS) return { type: "recheck", attempt: input.checkAttempts + 1 };
  if (premiseLimit(input)) return { type: "park" };
  return { type: "propose_premise" };
}

const REVIEW_INTERVAL_DAYS = [1, 3, 7, 21, 60] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

interface ScheduleState {
  step: number;
  dueAt: string;
}

export function firstSchedule(now: Date): ScheduleState {
  return { step: 0, dueAt: new Date(now.getTime() + REVIEW_INTERVAL_DAYS[0] * DAY_MS).toISOString() };
}

export function nextSchedule(current: ScheduleState, goodRecall: boolean, now: Date): ScheduleState {
  const step = goodRecall ? Math.min(current.step + 1, REVIEW_INTERVAL_DAYS.length - 1) : 0;
  return { step, dueAt: new Date(now.getTime() + REVIEW_INTERVAL_DAYS[step]! * DAY_MS).toISOString() };
}
