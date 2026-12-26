import type { Card } from "@lati/contracts";
import { useState } from "react";
import { rpc } from "../lib/rpc.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

export function canAdaptLesson(card: Card) {
  return (card.kind === "check" || card.kind === "predict") && !card.isFinalTask;
}

export function BackgroundDialog({ chatId, card, initial = "", onClose }: {
  chatId: string;
  card: Card;
  initial?: string;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState(initial);
  const adapts = canAdaptLesson(card);
  return (
    <ConfirmDialog
      title="Let’s find the missing step"
      tone="accent"
      confirmLabel={adapts ? "Step back" : "Ask the tutor"}
      busyLabel="Sending…"
      onClose={onClose}
      onConfirm={async () => { await rpc("cards.background", { chatId, cardId: card.id, text: detail }); }}
      body={<>
        <p>{adapts
          ? "Pause this question without a grade. Your tutor can check a foundation, add a short lesson if needed, then return with a fresh question."
          : "Ask about the background without submitting an answer. This question stays open and your plan stays the same."}</p>
        <label className="mt-4 block text-ink">What feels unfamiliar? <span className="text-ink-3">(optional)</span>
          <textarea data-initial-focus rows={3} maxLength={1000} value={detail} onChange={(e) => setDetail(e.target.value)}
            placeholder="Name an idea or leave this blank."
            className="mt-1.5 block w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] outline-accent" />
        </label>
      </>}
    />
  );
}
