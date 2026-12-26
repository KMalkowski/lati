import { bracket, isKnown, MAX_RECHECKS, planOrder } from "@lati/learning-core";
import type { GoalSnapshot, GoalState } from "./goal-snapshot.ts";
import type { EvidenceRow } from "./repo.ts";

/** A written probe before any teaching (and why), or the predict → explain → check cycle. */
export type TeachStep = { kind: "probe" | "teach"; claimId: string; reason?: "ladder" | "measured" | "easy"; source?: string };

/**
 * The next step, from the evidence alone, so a retry or a restart lands on the same one.
 * `after`: the idea just taught. `jobId`: the running job. `openCardId`: the probe on screen.
 */
export function nextTeachStep(
  snapshot: GoalSnapshot,
  opts: { after?: string | null; jobId?: string | null; openCardId?: string; focusedCheck?: boolean } = {},
): TeachStep | null {
  const d = snapshot.current();
  const order = planOrder(d.states, d.edges);
  const proposedFor = opts.after ? snapshot.rows.get(opts.after)?.proposedFor : null;
  if (proposedFor && !order.includes(opts.after!) && order.includes(proposedFor)) return { kind: "teach", claimId: proposedFor };
  const [first] = order;
  if (!first) return null;
  if (opts.focusedCheck && d.goal.checkDue === first) return { kind: "teach", claimId: first };
  const [ladder] = ladderProbes(snapshot, d, first);
  if (ladder) return { kind: "probe", claimId: ladder, reason: "ladder" };
  if (probesFirst(snapshot, d, first)) return { kind: "probe", claimId: first, reason: "measured" };
  const source = easySource(snapshot, d, first, opts.jobId ?? null, opts.openCardId);
  if (source) return { kind: "probe", claimId: first, reason: "easy", source };
  return { kind: "teach", claimId: first };
}

export function isProbeStep(snapshot: GoalSnapshot, claimId: string, opts: { jobId?: string | null; openCardId?: string } = {}): boolean {
  const step = nextTeachStep(snapshot, opts);
  return step?.kind === "probe" && step.claimId === claimId;
}

/** Rechecks used up: the parts under the idea that were only clicked through get a written probe first, nearest the milestone first. */
export function ladderProbes(snapshot: GoalSnapshot, d: GoalState, claimId: string): string[] {
  const latest = d.evidence.get(claimId)?.at(-1);
  const usedUp = d.milestone && snapshot.checkAttempts(claimId, d.milestone) > MAX_RECHECKS && latest?.cardKind === "check" && !isKnown([latest]);
  if (!usedUp) return [];
  const placed = new Set(d.states.filter((s) => s.placed).map((s) => s.claimId));
  const ids = [...snapshot.rows.keys()];
  const depth = (id: string) => snapshot.rows.get(id)!.depth;
  return d.edges
    .filter((e) => e.claimId === claimId && placed.has(e.premiseId))
    .map((e) => e.premiseId)
    .toSorted((a, b) => depth(a) - depth(b) || ids.indexOf(a) - ids.indexOf(b));
}

/** An idea never asked about opens with a probe only for a learner whose milestone probe showed competence. */
function probesFirst(snapshot: GoalSnapshot, d: GoalState, claimId: string): boolean {
  const s = d.states.find((x) => x.claimId === claimId);
  if (!d.milestone?.measuredAt || !s || s.target || (d.evidence.get(claimId)?.length ?? 0) > 0) return false;
  if (latestAnswer(d)?.felt === "hard") return false;
  // Judged as things stood when measuring ended: what was checked or added since vouches for nothing.
  const then = snapshot.at(d.milestone.measuredAt).current();
  return then.probed.has(d.milestone.claimId) && bracket(then.states, then.edges).unresolved.has(claimId);
}

/** The "too easy" answer that lets the very next untested idea be tested out. It's spent when its own job commits. */
function easySource(snapshot: GoalSnapshot, d: GoalState, claimId: string, jobId: string | null, openCardId: string | undefined): string | null {
  const e = latestAnswer(d);
  if (!e || e.felt !== "easy" || !isKnown([e]) || snapshot.isTarget(e.claimId)) return null;
  const s = d.states.find((x) => x.claimId === claimId);
  if (!s || s.target || (d.evidence.get(claimId)?.length ?? 0) > 0) return null;
  const live = e.optIn === null ? jobId !== null && e.jobId === jobId : e.optIn === openCardId;
  return live ? e.id : null;
}

/** The latest check or probe answered in this attempt at the milestone. */
function latestAnswer({ milestone, evidence }: GoalState): EvidenceRow | null {
  if (!milestone) return null;
  const from = [milestone.measuredAt ?? "", milestone.attemptFrom ?? ""].toSorted().at(-1)!;
  const answers = [...evidence.values()].flat().filter((e) => (e.cardKind === "check" || e.cardKind === "probe") && e.targetId === milestone.claimId && e.createdAt > from);
  return answers.toSorted((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1)).at(-1) ?? null;
}
