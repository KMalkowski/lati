import type { Card, Felt } from "@lati/contracts";

/** What the open card's Pace control offers (flow.md, Phase 2), or null where it would offer nothing. */
export interface PaceModel {
  /** The trigger's word: "Already know?" on a Measure click card, whose only item is "I know this already". */
  trigger: "Pace" | "Already know?";
  /** The marks offered, in order. A footnote ("Applies from your next step.") goes under them when there are any. */
  marks: Felt[];
  /** "I know this already" is offered. */
  know: boolean;
  /** A note row after the divider, on targets: how this one is reached instead. */
  note: string | null;
}

export const MARK_LABEL: Record<Felt, string> = { easy: "Too easy", hard: "Too hard" };

export const MARK_DESCRIPTION: Record<Felt, string> = {
  easy: "When you could move faster: these feel slow, or you already see where this is heading.",
  hard: "When a smaller next step would help: it's moving fast and you're starting to feel lost.",
};

export const KNOW_DESCRIPTION = "Skips this question, marks the idea known, and moves on. Added to Practice.";
export const KNOW_WAITING = "Available when the tutor finishes.";
export const MARK_FOOTNOTE = "Applies from your next step.";

/**
 * The menu for an open, answerable card. `oldGoal`: a goal from before trees (no outline), where a target is reached
 * by answering it rather than by a milestone's check.
 */
export function paceModel(card: Pick<Card, "kind" | "isTarget" | "isFinalTask">, oldGoal: boolean): PaceModel | null {
  // Practice problems, for now, and Measure's written target probe: nothing to offer.
  if (card.kind === "problem") return null;
  if (card.isTarget && (card.kind === "probe" || card.kind === "measure")) return null;
  if (card.kind === "measure") return { trigger: "Already know?", marks: [], know: true, note: null };
  if (card.isFinalTask) return { trigger: "Pace", marks: ["hard"], know: false, note: "Complete the task to finish the goal." };
  if (card.isTarget) {
    // A target's prediction gets both marks, since an explanation follows it; a passed milestone check pauses the
    // goal, so "too easy" has nothing to act on there.
    if (card.kind === "predict") return { trigger: "Pace", marks: ["easy", "hard"], know: false, note: null };
    return { trigger: "Pace", marks: ["hard"], know: false, note: oldGoal ? "This one is reached by answering it." : "A milestone is reached by answering its check." };
  }
  return { trigger: "Pace", marks: ["easy", "hard"], know: true, note: null };
}

/**
 * The mark sent with an answer. "I don't know" on a check or probe drops "too easy" (it contradicts itself) but keeps
 * "too hard"; "Just explain it" on a prediction keeps both, since it asks for the short version. Cards without marks
 * (Measure, problems) never send one.
 */
export function feltOnSubmit(kind: Card["kind"], how: "answer" | "skip" | "hint" | "reveal", felt: Felt | null): Felt | undefined {
  if (!felt || kind === "measure" || kind === "problem") return undefined;
  if (how === "skip" && kind !== "predict" && felt === "easy") return undefined;
  return felt;
}

/** A mark on a prediction, waiting to preselect the same claim's check: claim id → mark. */
const carried = new Map<string, Felt>();

/** Remembers a prediction's mark for its claim's check. */
export function carryMark(claimId: string | undefined, felt: Felt | undefined): void {
  if (claimId && felt) carried.set(claimId, felt);
}

/** The mark a check takes over from its prediction, once: the entry is spent. */
export function takeCarriedMark(card: Pick<Card, "kind" | "claimIds">): Felt | null {
  const claimId = card.claimIds[0];
  if (card.kind !== "check" || !claimId) return null;
  const felt = carried.get(claimId) ?? null;
  carried.delete(claimId);
  return felt;
}
