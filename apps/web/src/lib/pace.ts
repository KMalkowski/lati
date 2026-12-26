import type { Card, Felt } from "@lati/contracts";

export interface PaceModel {
  trigger: "Pace" | "Already know?";
  marks: Felt[];
  know: boolean;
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

export function paceModel(card: Pick<Card, "kind" | "isTarget" | "isFinalTask">): PaceModel | null {
  if (card.kind === "problem") return null;
  if (card.isTarget && (card.kind === "probe" || card.kind === "measure")) return null;
  if (card.kind === "measure") return { trigger: "Already know?", marks: [], know: true, note: null };
  if (card.isFinalTask) return { trigger: "Pace", marks: ["hard"], know: false, note: "Complete the task to finish the goal." };
  if (card.isTarget) {
    if (card.kind === "predict") return { trigger: "Pace", marks: ["easy", "hard"], know: false, note: null };
    // A passed milestone check pauses the goal, so "too easy" has nothing to act on there.
    return { trigger: "Pace", marks: ["hard"], know: false, note: "A milestone is reached by answering its check." };
  }
  return { trigger: "Pace", marks: ["easy", "hard"], know: true, note: null };
}

export function feltOnSubmit(kind: Card["kind"], how: "answer" | "skip" | "hint" | "reveal", felt: Felt | null): Felt | undefined {
  if (!felt || kind === "measure" || kind === "problem") return undefined;
  if (how === "skip" && kind !== "predict" && felt === "easy") return undefined;
  return felt;
}

const carried = new Map<string, Felt>();

export function carryMark(claimId: string | undefined, felt: Felt | undefined): void {
  if (claimId && felt) carried.set(claimId, felt);
}

export function takeCarriedMark(card: Pick<Card, "kind" | "claimIds">): Felt | null {
  const claimId = card.claimIds[0];
  if (card.kind !== "check" || !claimId) return null;
  const felt = carried.get(claimId) ?? null;
  carried.delete(claimId);
  return felt;
}
