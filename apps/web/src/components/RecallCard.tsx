import type { RecallItem, RecallResult, RecallRound } from "@lati/contracts";
import { Check, ChevronRight, CircleHelp, Eye, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAction } from "../lib/action.ts";
import { outcomeLabel } from "../lib/facts.ts";
import { cx } from "../lib/format.ts";
import { rpc } from "../lib/rpc.ts";
import { plural } from "../lib/tree.ts";
import { useTouch } from "../lib/useNarrow.ts";

const PRIMARY = "tap inline-flex items-center justify-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:bg-accent-hover disabled:opacity-60 max-md:min-h-12 max-md:w-full max-md:text-[15px]";
const QUIET = "tap rounded-lg px-2.5 py-1.5 text-[13px] text-ink-2 transition hover:bg-raised hover:text-ink disabled:opacity-60 max-md:text-[14.5px]";

/** A few facts, asked one at a time. Lati grades them, so the next one is there at once. */
export function RecallCard({ chatId, round, onNext, onReading }: { chatId: string; round: RecallRound; onNext?: () => void; /** The last answer is being read, though what follows may already be arriving. */ onReading: (reading: boolean) => void }) {
  const [answered, setAnswered] = useState<{ item: RecallItem; result: RecallResult } | null>(null);
  const now = round.closed ? undefined : round.queue[0];
  const item = now && round.items.find((i) => i.id === now.itemId);
  const done = round.items.filter((i) => i.result).length;
  if (round.total === 0) return null;
  // The saved round knows of a dispute raised since.
  const shown = answered && { ...answered, result: { ...answered.result, disputed: round.items.find((i) => i.id === answered.item.id)?.result?.disputed } };

  return (
    <section
      aria-label="Quick recall"
      data-recall={round.id}
      className="rise my-1 scroll-mb-4 overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.03)]"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-line/70 px-5 py-3 max-md:px-4">
        <RotateCcw size={14} className="text-accent" />
        <h3 className="text-[13px] font-medium text-ink">Quick recall</h3>
        {round.title && <span className="min-w-0 truncate text-[12.5px] text-ink-2">{round.title}</span>}
        <span className="ml-auto text-[12px] text-ink-2 tabular-nums">
          {done} of {plural(round.total, "fact")}
        </span>
      </header>
      <div className="px-5 pt-4 pb-5 max-md:px-4">
        {shown ? (
          <Feedback chatId={chatId} roundId={round.id} {...shown} last={!item} onNext={() => {
            setAnswered(null);
            onReading(false);
          }} />
        ) : item && now ? (
          <Question key={`${item.id}:${now.retry}`} chatId={chatId} roundId={round.id} item={item} retry={now.retry} onAnswered={(result) => {
            setAnswered({ item, result });
            onReading(true);
          }} />
        ) : (
          <Summary round={round} onNext={onNext} />
        )}
      </div>
    </section>
  );
}

function Question({ chatId, roundId, item, retry, onAnswered }: { chatId: string; roundId: string; item: RecallItem; retry: boolean; onAnswered: (r: RecallResult) => void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLFormElement>(null);
  const touch = useTouch();
  const { choices } = item;
  useEffect(() => setText(""), [choices === undefined]);
  // A phone's keyboard would cover the question before it's read.
  useEffect(() => {
    if (!touch && !document.querySelector("[data-recall-feedback]")) box.current?.querySelector<HTMLElement>("input, [data-choice]")?.focus({ preventScroll: true });
  }, []);
  const send = useAction(async (answer: string | null) => {
    onAnswered(await rpc("recall.answer", { chatId, roundId, itemId: item.id, retry, text: answer }));
  }, "inline");
  const later = useAction(() => rpc("recall.later", { chatId, roundId }), "inline");
  const busy = send.busy || later.busy;
  const given = text.trim();
  return (
    <form
      ref={box}
      onSubmit={(e) => {
        e.preventDefault();
        if (given && !busy) void send.run(given);
      }}
      onKeyDown={(e) => {
        if (!choices || e.metaKey || e.ctrlKey || e.altKey) return;
        const pick = choices["abcd".indexOf(e.key.toLowerCase())];
        if (e.key.length !== 1 || pick === undefined) return;
        e.preventDefault();
        setText(pick);
      }}
    >
      <p className="text-[14px] text-ink-2">
        <span id={`${item.id}-ask`}>{item.ask}</span>
        {(retry || item.isNew) && <span className="ml-2 rounded-full bg-raised px-2 py-0.5 text-[12px]">{retry ? "Once more" : "New"}</span>}
      </p>
      <p id={`${item.id}-cue`} className="selectable mt-1 font-reading text-[30px] leading-tight tracking-tight break-words text-ink max-md:text-[27px]">
        {item.cue}
      </p>
      {choices ? (
        <div role="radiogroup" aria-labelledby={`${item.id}-ask ${item.id}-cue`} className="mt-4 space-y-2">
          {choices.map((c, i) => (
            <button
              key={c}
              type="button"
              role="radio"
              data-choice
              aria-checked={text === c}
              disabled={busy}
              onClick={() => setText(c)}
              className={cx("tap flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-[15px] text-ink transition", text === c ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong")}
            >
              <span className={cx("grid size-6 shrink-0 place-items-center rounded-full border text-[12px]", text === c ? "border-accent bg-accent text-accent-ink" : "border-line-strong text-ink-2")}>{"ABCD"[i]}</span>
              <span className="min-w-0 break-words">{c}</span>
            </button>
          ))}
        </div>
      ) : (
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          readOnly={busy}
          maxLength={500}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          placeholder="Your answer"
          aria-labelledby={`${item.id}-ask ${item.id}-cue`}
          className="mt-4 w-full rounded-lg border border-line bg-canvas px-3 py-2.5 text-[16px] text-ink placeholder:text-ink-3 focus:border-accent"
        />
      )}
      {(send.error ?? later.error) && <p role="alert" className="mt-2 text-[13px] text-warn">{send.error ?? later.error}</p>}
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <button type="button" disabled={busy} onClick={() => void later.run()} className={cx(QUIET, "-ml-2.5")}>
          Not now
        </button>
        <button type="button" disabled={busy} onClick={() => void send.run(null)} className={cx(QUIET, "ml-auto inline-flex items-center gap-1.5")}>
          {item.isNew && !retry && <Eye size={14} />}
          {item.isNew && !retry ? "Show me" : "I don't know"}
        </button>
        <button type="submit" disabled={busy || !given} className={PRIMARY}>
          Check
        </button>
      </div>
    </form>
  );
}

function Feedback({ chatId, roundId, item, result, last, onNext }: { chatId: string; roundId: string; item: RecallItem; result: RecallResult; last: boolean; onNext: () => void }) {
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus({ preventScroll: true }), []);
  const right = result.outcome === "recalled" || result.outcome === "aided";
  return (
    <div data-recall-feedback>
      <div role="status">
        <p className={cx("flex items-center gap-1.5 text-[13px] font-medium", right ? "text-known" : "text-ink-2")}>
          {right ? <Check size={15} strokeWidth={2.6} /> : result.outcome === "shown" ? <Eye size={15} /> : <CircleHelp size={15} />}
          {right ? "Right" : result.outcome === "shown" ? "Here it is" : result.close ? "Close. Check the spelling" : "Not yet"}
        </p>
        <p className="selectable mt-1.5 text-[15px] break-words text-ink-2">{item.cue}</p>
        <p className="selectable font-reading text-[30px] leading-tight tracking-tight break-words text-ink max-md:text-[27px]">{result.answer}</p>
        {!right && result.response !== null && (
          <p className="mt-2 text-[13.5px] break-words text-ink-2">
            You said {result.response}.{result.confusedWith && ` That one goes with ${result.confusedWith}.`}
          </p>
        )}
        {result.note && <p className="selectable mt-2 text-[14px] leading-relaxed text-ink-2">{result.note}</p>}
        <p className="mt-2 text-[13px] text-ink-2">
          {result.outcome === "aided"
            ? "The tutor had just written to you, so this comes back tomorrow."
            : result.kind === "again"
              ? "This was on screen a moment ago, so it doesn't count either way."
              : right
                ? null
                : "It comes back tomorrow."}
        </p>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        <Dispute chatId={chatId} roundId={roundId} item={item} result={result} />
        <button ref={next} type="button" onClick={onNext} className={cx(PRIMARY, "ml-auto")}>
          {last ? "See how it went" : "Next"} <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

function Dispute({ chatId, roundId, item, result }: { chatId: string; roundId: string; item: RecallItem; result: RecallResult }) {
  const ask = useAction(() => rpc("recall.dispute", { chatId, roundId, itemId: item.id }));
  if (result.disputed) {
    return <span className="text-[13px] text-ink-2">{result.disputed === "open" ? "The tutor is checking. It counts neither way for now." : result.disputed === "counted" ? "Checked: it counts." : "Checked: it stays a miss."}</span>;
  }
  if (result.outcome !== "missed" || result.kind !== "first" || result.form !== "typed" || result.response === null) return null;
  return (
    <button type="button" disabled={ask.busy} onClick={() => void ask.run()} className={cx(QUIET, "-ml-2.5")}>
      My answer should count
    </button>
  );
}

function Summary({ round, onNext }: { round: RecallRound; onNext?: () => void }) {
  const items = round.items.filter((i) => i.result);
  const right = items.filter((i) => i.result!.outcome === "recalled" && i.result!.kind === "first");
  const recognized = right.filter((i) => i.result!.form === "choice").length;
  const recalled = right.length - recognized;
  const left = round.total - items.length;
  const head = [recalled > 0 || recognized === 0 ? `${recalled} recalled` : "", recognized > 0 ? `${recognized} recognized` : "", left > 0 ? `${left} for later` : ""].filter(Boolean).join(" · ");
  return (
    <div>
      <p className="text-[14px] font-medium text-ink">
        {items.length === 0 ? "Put off for now" : items.every((i) => i.result!.kind === "again") ? "Extra practice · score unchanged" : head}
      </p>
      {items.length > 0 && (
        <ul className="mt-2 divide-y divide-line">
          {items.map((i) => {
            const good = i.result!.outcome === "recalled";
            return (
              <li key={i.id} className="flex flex-wrap items-baseline gap-x-2 py-2 text-[14px]">
                {good ? <Check size={13} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" aria-hidden /> : <X size={13} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />}
                <span className="min-w-0 break-words text-ink">
                  {i.cue} <span className="text-ink-2">· {i.result!.answer}</span>
                </span>
                <span className={cx("ml-auto text-[12.5px]", good ? "text-known" : "text-ink-2")}>{outcomeLabel(i.result!)}</span>
              </li>
            );
          })}
        </ul>
      )}
      {onNext && (
        <div className="mt-3 flex">
          <button type="button" onClick={onNext} className={cx(PRIMARY, "ml-auto")}>
            Keep practicing <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
