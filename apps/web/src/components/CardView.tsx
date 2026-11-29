import type { Card, CardAnswer, Confidence } from "@lati/contracts";
import { Check, ChevronRight, CircleHelp, Eye, Lightbulb, Puzzle, X } from "lucide-react";
import { useState } from "react";
import { cx } from "../lib/format.ts";
import { Markdown } from "../lib/markdown.tsx";

const KIND: Record<Card["kind"], { label: string; icon: typeof Lightbulb; tone: string }> = {
  measure: { label: "Where you are", icon: CircleHelp, tone: "text-accent" },
  predict: { label: "Predict", icon: Lightbulb, tone: "text-parked" },
  check: { label: "Check", icon: Check, tone: "text-known" },
  problem: { label: "Problem", icon: Puzzle, tone: "text-accent" },
};

const CONFIDENCE: { id: Confidence; label: string }[] = [
  { id: "sure", label: "Sure" },
  { id: "unsure", label: "Unsure" },
  { id: "guessing", label: "Guessing" },
];

export function CardView(props: {
  card: Card;
  active: boolean;
  /** The tutor is busy: keep the form and its contents, but hold submission. */
  locked?: boolean;
  onAnswer: (answer: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
}) {
  const { card } = props;
  const meta = KIND[card.kind];
  const Icon = meta.icon;
  const isProblem = card.kind === "problem";
  const open = props.active && (card.answer === null || (isProblem && card.verdict === null));

  return (
    <div data-card-id={card.id} className="rise my-1 scroll-mb-4 overflow-hidden rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.03)]">
      <div className="flex items-center gap-2 border-b border-line/70 px-4 py-2">
        <Icon size={14} className={meta.tone} />
        <span className="text-[12px] font-medium tracking-wide text-ink-2 uppercase">{meta.label}</span>
        {card.verdict && <VerdictBadge verdict={card.verdict} />}
      </div>
      <div className="px-4 pt-3 pb-4">
        <Markdown text={card.question} />
        {open ? (
          <>
            {isProblem && card.answer && (
              <div className="mt-3 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink-2">
                <span className="text-ink-3">Last attempt: </span>
                <span className="selectable whitespace-pre-wrap">{card.answer.dontKnow ? "I'm stuck" : card.answer.choice ?? card.answer.text}</span>
              </div>
            )}
            <AnswerForm card={card} onAnswer={props.onAnswer} locked={props.locked ?? false} />
          </>
        ) : (
          card.answer && <AnsweredView card={card} />
        )}
        {isProblem && card.verdict && props.active && !props.locked && props.onNextProblem && (
          <button
            type="button"
            onClick={props.onNextProblem}
            className="mt-3 inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90"
          >
            Next problem <ChevronRight size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function VerdictBadge({ verdict }: { verdict: NonNullable<Card["verdict"]> }) {
  const map = {
    correct: { label: "Got it", cls: "bg-known-soft text-known", icon: Check },
    partial: { label: "Partly", cls: "bg-parked-soft text-parked", icon: CircleHelp },
    wrong: { label: "Not yet", cls: "bg-sunken text-ink-2", icon: X },
  } as const;
  const v = map[verdict];
  return (
    <span className={cx("ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium", v.cls)}>
      <v.icon size={11} strokeWidth={2.6} />
      {v.label}
    </span>
  );
}

function AnsweredView({ card }: { card: Card }) {
  const a = card.answer!;
  const [showKey, setShowKey] = useState(false);
  return (
    <div className="mt-3 space-y-2">
      <div className="rounded-lg bg-raised px-3 py-2.5 text-[13.5px]">
        {a.dontKnow ? (
          <span className="text-ink-2 italic">I don't know</span>
        ) : (
          <>
            {a.choice && <Markdown text={a.choice} className="!text-[13.5px] font-medium" />}
            {a.text && <div className="selectable whitespace-pre-wrap text-ink">{a.text}</div>}
          </>
        )}
        {a.reasoning && <div className="selectable mt-1.5 whitespace-pre-wrap text-ink-2">{a.reasoning}</div>}
        {a.confidence && card.kind !== "predict" && (
          <div className="mt-1.5 text-[11.5px] text-ink-3">Confidence: {CONFIDENCE.find((c) => c.id === a.confidence)?.label}</div>
        )}
      </div>
      {card.feedback && <Markdown text={card.feedback} className="!text-[13px] text-ink-2" />}
      {card.verdict && card.modelSolution && (
        <div>
          <button type="button" onClick={() => setShowKey((v) => !v)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink-2">
            <Eye size={13} /> {showKey ? "Hide" : "Show"} {card.kind === "problem" ? "worked solution" : "answer key"}
          </button>
          {showKey && (
            <div className="mt-2 rounded-lg border border-line px-3 py-2.5">
              <Markdown text={card.modelSolution} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function AnswerForm({ card, onAnswer, locked }: { card: Card; onAnswer: (a: CardAnswer) => Promise<unknown>; locked: boolean }) {
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [confidence, setConfidence] = useState<Confidence | null>(null);
  const [busy, setBusy] = useState(false);
  const isPredict = card.kind === "predict";
  const isProblem = card.kind === "problem";
  // Confidence matters for every graded answer: a right guess shouldn't count as recall.
  const needsConfidence = !isPredict;
  const hasAnswer = card.choices ? choice !== null : text.trim().length > 0;
  const canSubmit = !busy && !locked && hasAnswer && (!needsConfidence || confidence !== null);

  const submit = async (dontKnow = false) => {
    setBusy(true);
    try {
      await onAnswer({
        text: dontKnow ? "" : text.trim(),
        choice: dontKnow ? null : choice,
        confidence: dontKnow ? null : confidence,
        reasoning: reasoning.trim(),
        dontKnow,
      });
      setText("");
      setReasoning("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-3">
      {card.choices ? (
        <div className="grid gap-1.5">
          {card.choices.map((c, i) => (
            <button
              key={c}
              type="button"
              onClick={() => setChoice(c)}
              className={cx(
                "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[13.5px] transition",
                choice === c ? "border-accent bg-accent-soft text-ink" : "border-line hover:border-line-strong hover:bg-raised",
              )}
            >
              <span className={cx("mt-px grid size-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold", choice === c ? "border-accent bg-accent text-accent-ink" : "border-line-strong text-ink-3")}>
                {String.fromCharCode(65 + i)}
              </span>
              <span className="min-w-0">
                <Markdown text={c} className="!text-[13.5px] !leading-snug" />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={isProblem ? 4 : 2}
          placeholder={isPredict ? "Your guess…" : isProblem ? "Work it through here. Say when it's your final answer." : "Your answer…"}
          className="block w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-[13.5px] outline-none placeholder:text-ink-3 focus:border-line-strong"
        />
      )}
      {!isProblem && (
        <textarea
          value={reasoning}
          onChange={(e) => setReasoning(e.target.value)}
          rows={2}
          placeholder={isPredict ? "What makes you think so? (optional)" : "Why I think so: think out loud, half-formed is fine."}
          className="block w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-[13px] text-ink-2 outline-none placeholder:text-ink-3 focus:border-line-strong"
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {needsConfidence && (
          <div className="inline-flex rounded-lg border border-line p-0.5" role="radiogroup" aria-label="How sure are you?">
            {CONFIDENCE.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={confidence === c.id}
                onClick={() => setConfidence(c.id)}
                className={cx(
                  "rounded-md px-2.5 py-1 text-[12.5px] transition",
                  confidence === c.id ? "bg-ink text-canvas" : "text-ink-2 hover:bg-raised",
                )}
              >
                {c.label}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex items-center gap-2">
          {!isPredict && (
            <button type="button" disabled={busy || locked} title={locked ? "Wait for the tutor to finish" : undefined} onClick={() => void submit(true)} className="rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-2 transition hover:bg-raised hover:text-ink">
              {isProblem ? "I'm stuck" : "I don't know"}
            </button>
          )}
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void submit(false)}
            className="rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition enabled:hover:opacity-90 disabled:bg-sunken disabled:text-ink-3"
          >
            {isPredict ? "Commit guess" : isProblem ? "Submit" : "Answer"}
          </button>
        </div>
      </div>
    </div>
  );
}
