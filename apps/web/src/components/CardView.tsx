import type { Card, CardAnswer, Confidence } from "@lati/contracts";
import { CONFIDENCE_LEVELS, CONFIDENT, confidenceLabel, isGuess as guessed } from "@lati/contracts/confidence";
import { Check, ChevronRight, CircleHelp, Eye, Info, Keyboard, Lightbulb, MessageCircleQuestion, PenLine, Plus, Puzzle, X } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { cx } from "../lib/format.ts";
import { Markdown } from "../lib/markdown.tsx";
import { unescapeNewlines } from "../lib/unescape.ts";
import { AskDialog } from "./AskDialog.tsx";
import { HelpPopover } from "./HelpPopover.tsx";

const KIND: Record<Card["kind"], { label: string; icon: typeof Lightbulb; tone: string }> = {
  measure: { label: "Where you are", icon: CircleHelp, tone: "text-accent" },
  probe: { label: "In your own words", icon: PenLine, tone: "text-accent" },
  predict: { label: "Predict", icon: Lightbulb, tone: "text-parked" },
  check: { label: "Check", icon: Check, tone: "text-accent" },
  problem: { label: "Problem", icon: Puzzle, tone: "text-accent" },
};

/** A right answer given below CONFIDENT is a guess: it's graded right but doesn't count as known. */
const isGuess = (a: CardAnswer | null) => !!a && !a.dontKnow && guessed(a.confidence);

/** Unsent answers per card, so switching chats (or a refresh of the list) doesn't lose what was typed or picked. */
const drafts = new Map<string, { choice: string | null; text: string; confidence: Confidence | null; showWhy: boolean }>();

export function CardView(props: {
  card: Card;
  /** The chat the card is in: "Ask" opens its quick-question chat. */
  chatId?: string;
  active: boolean;
  /** Measure: "Question 2 · at most 3 more", shown in the header of the open question. */
  progress?: string | null;
  /** The tutor is busy: keep the form and its contents, but hold submission. */
  locked?: boolean;
  onAnswer: (answer: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  /** The final task, after three misses: a quiet way to close the goal here. */
  onWrapUp?: () => void;
}) {
  const { card } = props;
  const meta = KIND[card.kind];
  const Icon = meta.icon;
  const isProblem = card.kind === "problem";
  const open = props.active && (card.answer === null || (isProblem && card.verdict === null));
  const [asking, setAsking] = useState(false);
  // An open card is one focus scope: clicking anywhere on it (header, question, form) brings its keys back.
  const scopeRef = useRef<HTMLDivElement>(null);

  return (
    <div
      ref={scopeRef}
      data-card-id={card.id}
      tabIndex={open ? -1 : undefined}
      role={open ? "group" : undefined}
      aria-label={open ? meta.label : undefined}
      className="rise my-1 scroll-mb-4 overflow-hidden rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.03)] outline-none"
    >
      <div className="flex items-center gap-2 border-b border-line/70 px-4 py-2">
        <Icon size={14} className={meta.tone} />
        <span className="text-[12px] font-medium tracking-wide text-ink-2 uppercase">{meta.label}</span>
        {open && props.progress && <span className="text-[12px] text-ink-2 tabular-nums">· {props.progress}</span>}
        <div className="ml-auto flex items-center gap-1">
          {card.verdict && <VerdictBadge verdict={card.verdict} guess={card.kind !== "predict" && !card.rubric && isGuess(card.answer)} unconfirmed={card.unconfirmed === true} />}
          {props.chatId && (
            <button
              type="button"
              onClick={() => setAsking(true)}
              title="Something unclear? Ask a quick question about this card"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-ink-2 transition hover:bg-raised hover:text-ink"
            >
              <MessageCircleQuestion size={13} /> Ask
            </button>
          )}
          {open && <KeysHelp card={card} />}
        </div>
      </div>
      {asking && props.chatId && <AskDialog chatId={props.chatId} card={card} open={open} onClose={() => setAsking(false)} />}
      <div className="px-4 pt-3 pb-4">
        <Markdown text={unescapeNewlines(card.question)} />
        {open ? (
          <>
            {isProblem && card.answer && (
              <div className="mt-3 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink-2">
                <span className="text-ink-3">Last attempt: </span>
                {/* The tutor's choice text gets its line breaks; the learner's own typing is shown exactly as typed. */}
                {!card.answer.reveal && !card.answer.dontKnow && card.answer.choice ? (
                  <Markdown text={unescapeNewlines(card.answer.choice)} className="!text-[12.5px] text-ink-2" />
                ) : (
                  <span className="selectable whitespace-pre-wrap">{card.answer.reveal ? "Asked for the solution" : card.answer.dontKnow ? "Asked for a hint" : card.answer.text}</span>
                )}
              </div>
            )}
            <AnswerForm card={card} onAnswer={props.onAnswer} locked={props.locked ?? false} scopeRef={scopeRef} />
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
        {props.onWrapUp && (
          <p className="mt-3 text-[12.5px] text-ink-2">
            This one keeps slipping?{" "}
            <button type="button" onClick={props.onWrapUp} className="text-ink-2 underline underline-offset-2 transition hover:text-ink">
              Wrap up here
            </button>
          </p>
        )}
      </div>
    </div>
  );
}

function VerdictBadge({ verdict, guess, unconfirmed }: { verdict: NonNullable<Card["verdict"]>; guess: boolean; unconfirmed: boolean }) {
  const map = {
    correct: { label: "Got it", cls: "bg-known-soft text-known", icon: Check },
    partial: { label: "Partly", cls: "bg-parked-soft text-parked", icon: CircleHelp },
    wrong: { label: "Not yet", cls: "bg-sunken text-ink-2", icon: X },
  } as const;
  // Right, but given as a guess: say so, since the idea isn't marked known (Teach checks it again, Practice resets).
  // Right, but held back on a big idea (cards from before clicks only placed ideas).
  const v =
    verdict === "correct" && guess
      ? { label: "Right, but a guess", cls: "bg-parked-soft text-parked", icon: CircleHelp }
      : verdict === "correct" && unconfirmed
        ? { label: "Right · not counted yet", cls: "bg-parked-soft text-parked", icon: CircleHelp }
        : map[verdict];
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium", v.cls)}>
      <v.icon size={11} strokeWidth={2.6} />
      {v.label}
    </span>
  );
}

function AnsweredView({ card }: { card: Card }) {
  const a = card.answer!;
  // Asked for the solution: show it, no second click.
  const [showKey, setShowKey] = useState(Boolean(a.reveal));
  return (
    <div className="mt-3 space-y-2">
      <div className="rounded-lg bg-raised px-3 py-2.5 text-[13.5px]">
        {a.reveal ? (
          <span className="text-ink-2 italic">Asked for the solution</span>
        ) : a.dontKnow ? (
          <span className="text-ink-2 italic">{card.kind === "predict" ? "Skipped: explain it" : card.kind === "problem" ? "Asked for a hint" : "I don't know"}</span>
        ) : (
          <>
            {a.choice && <Markdown text={unescapeNewlines(a.choice)} className="!text-[13.5px] font-medium" />}
            {a.text && <div className="selectable whitespace-pre-wrap text-ink">{a.text}</div>}
          </>
        )}
        {a.reasoning && <div className="selectable mt-1.5 whitespace-pre-wrap text-ink-2">{a.reasoning}</div>}
        {a.confidence !== null && card.kind !== "predict" && (
          <div className="mt-1.5 text-[11.5px] text-ink-3">
            How sure: {confidenceLabel(a.confidence)} ({a.confidence}/5){a.confidence < CONFIDENT && !card.rubric && ", a guess"}
          </div>
        )}
      </div>
      {card.feedback && <Markdown text={unescapeNewlines(card.feedback)} className="!text-[13px] text-ink-2" />}
      {/* What the answer was graded on: shown only once it's graded (before, it would give the answer away). */}
      {card.verdict && card.rubric && card.rubric.length > 0 && <Rubric items={card.rubric} />}
      {card.verdict && card.modelSolution && (
        <div>
          <button type="button" onClick={() => setShowKey((v) => !v)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-3 hover:text-ink-2">
            <Eye size={13} /> {showKey ? "Hide" : "Show"} {card.kind === "problem" ? "worked solution" : "answer key"}
          </button>
          {showKey && (
            <div className="mt-2 rounded-lg border border-line px-3 py-2.5">
              <Markdown text={unescapeNewlines(card.modelSolution)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Rubric({ items }: { items: NonNullable<Card["rubric"]> }) {
  const met = items.filter((r) => r.met).length;
  return (
    <div className="rounded-lg border border-line px-3 py-2.5">
      <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">
        Graded on · {met} of {items.length} met
      </p>
      <ul className="mt-1.5 space-y-1">
        {items.map((r) => (
          <li key={r.id} className="flex items-start gap-2 text-[13px] leading-snug">
            {r.met ? (
              <Check size={13} strokeWidth={2.6} className="mt-[3px] shrink-0 text-known" aria-label="Met" />
            ) : r.met === false ? (
              <X size={13} strokeWidth={2.6} className="mt-[3px] shrink-0 text-parked" aria-label="Not met" />
            ) : (
              <span className="mt-[3px] w-[13px] shrink-0 text-center text-ink-3" aria-label="Not graded">
                –
              </span>
            )}
            <span className={r.met ? "text-ink" : "text-ink-2"}>{r.criterion}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnswerForm(props: { card: Card; onAnswer: (a: CardAnswer) => Promise<unknown>; locked: boolean; scopeRef: RefObject<HTMLDivElement | null> }) {
  const { card, onAnswer, locked, scopeRef } = props;
  const saved = drafts.get(card.id);
  const [choice, setChoice] = useState<string | null>(saved?.choice ?? null);
  const [text, setText] = useState(saved?.text ?? "");
  const [confidence, setConfidence] = useState<Confidence | null>(saved?.confidence ?? null);
  const [showWhy, setShowWhy] = useState(saved?.showWhy ?? false);
  useEffect(() => {
    if (choice === null && !text && confidence === null && !showWhy) drafts.delete(card.id);
    else drafts.set(card.id, { choice, text, confidence, showWhy });
  }, [card.id, choice, text, confidence, showWhy]);
  const [busy, setBusy] = useState(false);
  // Tried to answer without saying how sure: the label says what's missing.
  const [tried, setTried] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const isPredict = card.kind === "predict";
  const isProblem = card.kind === "problem";
  // Confidence matters for every graded answer: a right guess shouldn't count as recall.
  const needsConfidence = !isPredict;
  const hasAnswer = card.choices ? choice !== null : text.trim().length > 0;
  const canSubmit = !busy && !locked && hasAnswer && (!needsConfidence || confidence !== null);
  // Answered but not said how sure: Answer stays clickable, and a click says what's missing.
  const missingConfidence = !busy && !locked && hasAnswer && needsConfidence && confidence === null;

  /** "answer"; "skip" ("I don't know", or "Just explain it" on a prediction); "hint" and "reveal" on a problem. */
  const submit = async (how: "answer" | "skip" | "hint" | "reveal" = "answer") => {
    const dontKnow = how === "skip" || how === "hint";
    const reveal = how === "reveal";
    const plain = how === "answer";
    setBusy(true);
    try {
      // One box: with choices it holds an optional reason for the pick; without, the answer and the thinking behind it.
      // A hint request carries the work so far, so the hint can start where it stalled.
      const work = plain || how === "hint";
      await onAnswer({
        text: card.choices ? "" : work ? text.trim() : "",
        choice: work ? choice : null,
        confidence: plain ? confidence : null,
        reasoning: card.choices && work ? text.trim() : "",
        dontKnow,
        ...(reveal ? { reveal: true } : {}),
      });
      // A practice problem stays open for another attempt: start it fresh, so an old pick or "how sure" isn't reused.
      // After a hint, the work so far (text, pick, reason) stays to carry on with.
      if (how !== "hint") {
        setText("");
        setChoice(null);
        setShowWhy(false);
      }
      setConfidence(null);
      setTried(false);
      if (how !== "hint") drafts.delete(card.id);
    } finally {
      setBusy(false);
    }
  };

  // The card takes focus when it opens, and again when the tutor finishes a reply (say to a side question), unless
  // the learner is typing something elsewhere. Only those two moments: a refetch mustn't pull focus out of the chat
  // box. A free answer focuses its box; a choice card focuses the card, so its keys work at once.
  const hasChoices = !!card.choices;
  const wasLocked = useRef<boolean | null>(null);
  useEffect(() => {
    const opening = wasLocked.current === null || (wasLocked.current && !locked);
    wasLocked.current = locked;
    if (!opening || locked) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && scopeRef.current?.contains(el)) return;
    const typingElsewhere = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value.trim().length > 0 : false;
    if (typingElsewhere) return;
    (hasChoices ? scopeRef.current : textRef.current)?.focus({ preventScroll: true });
  }, [locked, hasChoices, scopeRef]);

  // Keys while focus is in this card: A–D pick a choice and 1–5 say how sure (not while typing), ⌘↵ answers.
  const keys = useRef({ canSubmit, submit, missingConfidence });
  keys.current = { canSubmit, submit, missingConfidence };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || !scopeRef.current?.contains(el)) return;
      const typing = el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable;
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (keys.current.canSubmit) void keys.current.submit("answer");
        else if (keys.current.missingConfidence) setTried(true);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const letter = e.key.length === 1 ? e.key.toLowerCase().charCodeAt(0) - 97 : -1;
      if (card.choices && letter >= 0 && letter < card.choices.length) {
        e.preventDefault();
        setChoice(card.choices[letter]!);
      } else if (needsConfidence && /^[1-5]$/.test(e.key)) {
        e.preventDefault();
        setConfidence(Number(e.key) as Confidence);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card.choices, needsConfidence, scopeRef]);

  /** "Remove reason": the reason box goes, with what was in it (hidden text is never sent), and the card's keys work again. */
  const removeReason = () => {
    setText("");
    setShowWhy(false);
    setTried(false);
    scopeRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="mt-3 space-y-3">
      {card.choices && (
        <div className="grid gap-1.5" role="radiogroup" aria-label="Choices">
          {card.choices.map((c, i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={choice === c}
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
                <Markdown text={unescapeNewlines(c)} className="!text-[13.5px] !leading-snug" />
              </span>
            </button>
          ))}
        </div>
      )}
      {card.choices && !showWhy ? (
        <div className="flex items-center gap-3">
          <button type="button" onClick={() => setShowWhy(true)} className="inline-flex items-center gap-1 text-[12.5px] text-ink-2 transition hover:text-ink">
            <Plus size={13} /> Add a reason
          </button>
        </div>
      ) : (
        <div className="relative">
        <textarea
          ref={textRef}
          value={text}
          onKeyDown={(e) => {
            // Esc on an empty reason box closes it.
            if (e.key === "Escape" && card.choices && !text.trim()) {
              e.preventDefault();
              e.stopPropagation();
              removeReason();
            }
          }}
          onChange={(e) => {
            setText(e.target.value);
            // Starting over clears the "pick how sure" nudge until they try to answer again.
            if (!e.target.value.trim()) setTried(false);
          }}
          autoFocus={!!card.choices /* the reason box, opened by a click */}
          rows={card.choices ? 2 : isProblem ? 4 : 3}
          aria-label={card.choices ? "Your reason (optional)" : "Your answer"}
          placeholder={
            card.choices
              ? "Why this one? Optional; it helps the tutor see how you think."
              : isPredict
                ? "Your guess, and what makes you think so."
                : isProblem
                  ? "Work it through here. Say when it's your final answer."
                  : "Your answer, and how you got there. Thinking out loud is fine."
          }
          className={cx(
            "block w-full rounded-lg border border-line bg-canvas px-3 py-2 outline-none placeholder:text-ink-3 focus:border-line-strong",
            card.choices ? "resize-none pr-24 text-[13px] text-ink-2" : "resize-y text-[13.5px]",
          )}
        />
        {card.choices && (
          <button
            type="button"
            onClick={removeReason}
            className="absolute top-1.5 right-1.5 inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] text-ink-3 transition hover:bg-raised hover:text-ink-2"
          >
            <X size={11} /> Remove reason
          </button>
        )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {needsConfidence && <ConfidenceScale value={confidence} onChange={setConfidence} nudge={tried && missingConfidence} guessZone={!card.rubric} />}
        <div className="ml-auto flex items-center gap-2">
          {isProblem ? (
            <>
              <QuietButton disabled={busy || locked} locked={locked} onClick={() => void submit("hint")} title="The smallest nudge that gets you moving; your work so far goes with it">
                Hint
              </QuietButton>
              <QuietButton disabled={busy || locked} locked={locked} onClick={() => void submit("reveal")} title="Stop here and see the worked solution (counts as a miss, so it comes back soon)">
                Show solution
              </QuietButton>
            </>
          ) : (
            <QuietButton disabled={busy || locked} locked={locked} onClick={() => void submit("skip")} title={isPredict ? "Skip the guess and go straight to the explanation" : undefined}>
              {isPredict ? "Just explain it" : "I don't know"}
            </QuietButton>
          )}
          <button
            type="button"
            disabled={!canSubmit && !missingConfidence}
            title={locked ? "Wait for the tutor to finish" : missingConfidence ? "Say how sure you are first" : "⌘↵"}
            onClick={() => (canSubmit ? void submit("answer") : setTried(true))}
            className={cx(
              "rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition",
              canSubmit
                ? "bg-accent text-accent-ink hover:opacity-90"
                : // Only "how sure" is missing: still a button (a click says what's missing), just not the go-ahead yet.
                  missingConfidence
                  ? "bg-accent-soft text-accent hover:brightness-95"
                  : "bg-sunken text-ink-3",
            )}
          >
            {isPredict ? "Commit guess" : isProblem ? "Submit" : "Answer"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Five numbered steps from unsure (1) to sure (5), filled up to the pick. Steps 1 and 2 are tinted as the guess zone
 * before anything's picked, so the line is visible up front. Arrow keys move the pick; 1–5 work anywhere in the card
 * except a text box. Without `guessZone` (a written answer graded on a rubric: meeting every criterion counts however
 * sure) the pick is only recorded, so nothing is tinted or called a guess.
 */
function ConfidenceScale({ value, onChange, nudge, guessZone }: { value: Confidence | null; onChange: (c: Confidence) => void; nudge: boolean; guessZone: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (to: number) => {
    const c = CONFIDENCE_LEVELS[Math.max(0, Math.min(CONFIDENCE_LEVELS.length - 1, to))]!;
    onChange(c.id);
    refs.current[c.id - 1]?.focus();
  };
  const guess = guessZone && value !== null && value < CONFIDENT;
  const labelId = useId();
  // A digit key changes the pick while a step has focus: keep focus on the picked step (roving focus).
  useEffect(() => {
    if (value !== null && refs.current.includes(document.activeElement as HTMLButtonElement)) refs.current[value - 1]?.focus();
  }, [value]);
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex items-center">
        <span id={labelId} className="text-[12.5px] text-ink-2">
          How sure?
        </span>
        <HelpPopover label="About how sure" icon={<Info size={13} />} className="size-5">
          {guessZone
            ? "How sure are you? 1–2 count as a guess: a right answer won't mark the idea known."
            : "How sure are you? It's recorded with your answer; this one is graded on its criteria."}
        </HelpPopover>
      </span>
      <div role="radiogroup" aria-labelledby={labelId} className="flex overflow-hidden rounded-lg border border-line-strong">
        {CONFIDENCE_LEVELS.map((c, i) => {
          const filled = value !== null && c.id <= value;
          const zone = guessZone && c.id < CONFIDENT;
          return (
            <button
              key={c.id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={value === c.id}
              aria-label={`${c.label}, ${c.id} of 5${zone ? ", counts as a guess" : ""}`}
              title={`${c.label}${zone ? " (counts as a guess)" : ""}`}
              tabIndex={value === null ? (i === 0 ? 0 : -1) : value === c.id ? 0 : -1}
              onClick={() => onChange(c.id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
                if (step === 0) return;
                e.preventDefault();
                move(i + step);
              }}
              className={cx(
                "grid h-7 w-7 place-items-center text-[12px] tabular-nums outline-none transition focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-inset",
                i > 0 && "border-l border-line",
                // A filled step's focus ring contrasts with its fill.
                filled
                  ? guess
                    ? "bg-parked text-canvas focus-visible:ring-canvas/80"
                    : "bg-accent text-accent-ink focus-visible:ring-accent-ink/80"
                  : zone
                    ? "bg-parked-soft text-parked hover:brightness-95"
                    : "text-ink-2 hover:bg-raised hover:text-ink",
              )}
            >
              {c.id}
            </button>
          );
        })}
      </div>
      <span className={cx("text-[12px] leading-tight", (value !== null || nudge) && "w-[10.5rem]")} aria-live="polite">
        {value !== null ? (
          <>
            <span className="font-medium text-ink">{confidenceLabel(value)}</span>
            {/* Say it up front: a right answer this unsure won't mark the idea known. */}
            {guess && <span className="text-ink-2"> · counts as a guess</span>}
          </>
        ) : nudge ? (
          <>
            <span className="block font-medium text-ink">Pick how sure you are</span>
            {guessZone && <span className="block text-parked">1–2 count as a guess</span>}
          </>
        ) : null}
      </span>
    </div>
  );
}

function QuietButton(props: { children: React.ReactNode; onClick: () => void; disabled: boolean; locked: boolean; title?: string }) {
  return (
    <button
      type="button"
      disabled={props.disabled}
      title={props.locked ? "Wait for the tutor to finish" : props.title}
      onClick={props.onClick}
      className="rounded-lg px-2.5 py-1.5 text-[12.5px] whitespace-nowrap text-ink-2 transition hover:bg-raised hover:text-ink disabled:opacity-60"
    >
      {props.children}
    </button>
  );
}

/** The keys that work on this card, behind a small keyboard icon. */
function KeysHelp({ card }: { card: Card }) {
  const confidence = card.kind !== "predict";
  return (
    <HelpPopover label="Keyboard shortcuts" icon={<Keyboard size={14} />}>
      <div className="space-y-1">
        {card.choices && (
          <div>
            <Kbd>A</Kbd>–<Kbd>{String.fromCharCode(64 + card.choices.length)}</Kbd> pick an answer
          </div>
        )}
        {confidence && (
          <div>
            <Kbd>1</Kbd>–<Kbd>5</Kbd> how sure{card.choices ? "" : " (outside the text box)"}
          </div>
        )}
        <div>
          <Kbd>⌘↵</Kbd> {card.kind === "predict" ? "commit your guess" : card.kind === "problem" ? "submit" : "answer"}
        </div>
      </div>
    </HelpPopover>
  );
}

function Kbd({ children }: { children: string }) {
  return <kbd className="rounded border border-line bg-raised px-1 font-sans text-[10.5px] text-ink-2">{children}</kbd>;
}
