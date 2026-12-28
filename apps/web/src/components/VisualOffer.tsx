import type { ServerEvent } from "@lati/contracts";
import { createContext, useContext, useState } from "react";
import { errorText, rpc, useRpc } from "../lib/rpc.ts";
import { type LessonVisual, parseHtmlVisual } from "../lib/visual.ts";
import { HtmlFigure } from "./HtmlFigure.tsx";

/** The saved message a piece of lesson text belongs to. Null where nothing can be asked of it: text still being written, or shown outside its chat. */
export const LessonPlace = createContext<{ chatId: string; messageId: string } | null>(null);

/** The tutor's offer to draw an idea. The visual is written only when the learner asks, and then stays with the lesson. */
export function VisualOffer({ data }: { data: Extract<LessonVisual, { type: "show" }> }) {
  const place = useContext(LessonPlace);
  const input = place && { ...place, idea: data.idea };
  const { data: view, reload } = useRpc("visuals.get", input, (e: ServerEvent) => e.type === "visual.changed" && e.messageId === place?.messageId);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visual = view?.state === "ready" && view.html ? parseHtmlVisual(view.html) : null;
  if (visual) return <HtmlFigure data={visual} />;

  const ask = () => {
    if (!input) return;
    setSending(true);
    setError(null);
    rpc("visuals.make", input).then(reload, (e: unknown) => setError(errorText(e))).finally(() => setSending(false));
  };
  const failure = error ?? view?.error ?? null;
  return (
    <figure data-visual-offer={view?.state ?? "none"} className="my-6 rounded-2xl bg-raised p-5 text-[14px] break-words">
      <figcaption className="font-reading text-[23px] leading-tight tracking-tight">{data.title}</figcaption>
      {view?.state === "making" ? (
        <p role="status" className="mt-2"><span className="shimmer text-ink-2">Drawing it. This takes about half a minute…</span></p>
      ) : (
        <>
          <p className="mt-2 text-ink-2">{failure ?? "See this as a picture you can change."}</p>
          <button type="button" disabled={!input || sending} onClick={ask}
            className="tap-area mt-3 inline-flex items-center rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-50 max-md:text-[14px]">
            {failure ? "Try again" : "Show me"}
          </button>
        </>
      )}
    </figure>
  );
}
