import type { Card, ChatView, TreeView } from "@lati/contracts";
import { unlocks } from "./tree.ts";

export type Celebration =
  | { kind: "goal" }
  | { kind: "milestone"; key: string }
  | { kind: "idea"; cardId: string; milestone: string; covered: number; total: number; next?: string; extra: number };

function ideaProgress(before: TreeView, card: Card, learned: NonNullable<Card["learned"]>): Celebration | null {
  const branch = before.branches[learned.branch];
  const milestone = before.milestones.find((m) => m.key === learned.branch);
  const idea = branch?.find((i) => i.id === card.claimIds[0]);
  if (!branch || !milestone || !idea || idea.milestone || idea.state === "known" || idea.state === "aside") return null;
  // A borrowed idea belongs to a different count. Placed ideas are already covered.
  const covered = milestone.known + (idea.from || idea.state === "placed" ? 0 : 1);
  const opened = unlocks(branch, idea.id);
  return {
    kind: "idea", cardId: card.id, milestone: milestone.name, covered, total: milestone.ideas,
    next: opened[0]?.name, extra: Math.max(0, opened.length - 1),
  };
}

/** Only animate changes while the lesson is open. A preview and its saved grade are one event. */
export function celebration(before: ChatView, after: ChatView): Celebration | null {
  const previous = before.goal?.tree;
  const tree = after.goal?.tree;
  if (!previous || !tree || before.chat.id !== after.chat.id) return null;
  if (after.goal?.goal.stage === "done") {
    return before.goal?.goal.stage !== "done" && after.goal.outcome?.closedReason === "reached" ? { kind: "goal" } : null;
  }
  const reached = tree.milestones.find((m) => m.state === "reached" && previous.milestones.some((p) => p.key === m.key && !p.reachedAt));
  if (reached) return { kind: "milestone", key: reached.key };

  const preview = after.job?.preview;
  const prior = before.job?.preview;
  // A fast turn can go straight from an open card to a saved grade, skipping the preview entirely.
  for (let i = after.messages.length - 1; i >= 0; i--) {
    const message = after.messages[i]!;
    for (const part of message.parts) {
      if (part.type !== "card") continue;
      const card = part.card;
      const learned = card.learned ?? (preview?.cardId === card.id ? preview.learning : undefined);
      if (!learned) continue;
      if (prior?.cardId === card.id && prior.learning) return null;
      const old = before.messages.find((m) => m.id === message.id);
      if (!old?.parts.some((p) => p.type === "card" && p.card.id === card.id && !p.card.learned)) return null;
      return ideaProgress(previous, card, learned);
    }
  }
  return null;
}
