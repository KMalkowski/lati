import type { Card, ChatView } from "@lati/contracts";
import { Check, ChevronRight } from "lucide-react";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { celebration, type Celebration } from "../lib/celebration.ts";
import { Markdown } from "../lib/markdown.tsx";

// Leave both idea names visible for a few seconds after the connection finishes drawing.
const IDEA_DURATION_MS = 5500;

export function useCelebration(view: ChatView, planOpen: boolean) {
  const previous = useRef(view);
  const [active, setActive] = useState<Celebration | null>(null);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = view;
    if (planOpen || document.hidden) return setActive(null);
    if (before === view) return;
    const event = celebration(before, view);
    if (event) setActive(event);
  }, [view, planOpen]);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setActive(null), active.kind === "idea" ? IDEA_DURATION_MS : 3500);
    return () => clearTimeout(timer);
  }, [active]);
  return active;
}

/** One brief burst, scoped to the achievement. No canvas or per-frame React updates. */
export function Confetti({ size }: { size: "idea" | "milestone" | "goal" }) {
  const count = { idea: 16, milestone: 32, goal: 54 }[size];
  return <span aria-hidden className={'celebration-burst burst-' + size}>
    {Array.from({ length: count }, (_, i) => {
      const angle = i * 2.4;
      const radius = 0.55 + (i * 13 % 19) / 40;
      return <i key={i} style={{
        "--x": (Math.cos(angle) * radius).toFixed(3),
        "--y": (Math.sin(angle) * radius).toFixed(3),
        "--spin": (i % 2 ? -1 : 1) * (170 + i * 37 % 240) + "deg",
        background: "var(--color-topic-" + (i % 8) + ")",
        animationDelay: 160 + (i * 43 % 250) + "ms",
      } as CSSProperties} />;
    })}
  </span>;
}

export function IdeaProgress({ card, event, preview, onPlan }: {
  card: Card;
  event: Celebration | null;
  preview: NonNullable<ChatView["job"]>["preview"];
  onPlan?: () => void;
}) {
  const idea = card.learned ?? preview?.learning;
  if (!idea) return null;
  const active = event?.kind === "idea" && event.cardId === card.id ? event : null;
  return <div className="idea-progress mt-3" role="status">
    {active ? <div className="idea-map" style={{ "--idea-duration": IDEA_DURATION_MS + "ms" } as CSSProperties}>
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-[13px] text-ink-2">
        <span className="font-medium text-ink">{active.milestone}</span>
        {active.total > 0 && <span className="tabular-nums">{active.covered} of {active.total} ideas covered</span>}
      </div>
      <div className="idea-path">
        <div className="idea-node idea-earned">
          <div className="flex items-center gap-1.5 text-[13px] text-known">
            <span className="relative"><Confetti size="idea" /><Check className="idea-check rounded-full bg-known p-0.5 text-canvas" strokeWidth={3} size={19} /></span>
            {card.learned ? "Idea learned" : "Correct"}
          </div>
          {idea.name}
        </div>
        {active.next && <>
          <span className="idea-connection" aria-hidden />
          <div className="idea-node idea-unlocked">
            <div className="flex items-center gap-1.5 text-[13px] text-known">
              <span className="size-2 rounded-full bg-known" />{card.learned ? "Ready now" : "Opens up"}
            </div>
            {active.next}{active.extra > 0 && <span className="text-sm text-ink-2"> +{active.extra} more</span>}
          </div>
        </>}
      </div>
    </div> : <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px]">
      <span className="flex min-w-0 items-center gap-1.5 font-medium text-known"><Check size={16} className="shrink-0" />
        {card.learned ? idea.name + " learned" : "Correct · " + idea.name}
      </span>
      {card.learned && onPlan && <button type="button" className="tap inline-flex items-center gap-0.5 py-1 text-[13px] text-ink-2 hover:text-accent hover:underline" onClick={onPlan}>
        View in Plan <ChevronRight size={14} />
      </button>}
    </div>}
    {!card.learned && preview?.feedback && <Markdown text={preview.feedback} className="mt-2" />}
  </div>;
}
