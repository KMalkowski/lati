import type { Card, CardAnswer, Confidence, Felt } from "@lati/contracts";
import { CONFIDENCE_LEVELS, CONFIDENT, confidenceLabel, isGuess as guessed } from "@lati/contracts/confidence";
import { ArrowUp, Check, ChevronRight, CircleHelp, Eye, Info, Keyboard, Lightbulb, MessageCircleQuestion, Speech, PenLine, Puzzle, Scale, X } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { giveBackDraft, takeDraft, useDraft } from "../lib/drafts.ts";
import { cx } from "../lib/format.ts";
import { noteKey, setNoteOpen } from "../lib/note.ts";
import { Markdown } from "../lib/markdown.tsx";
import { carryMark, feltOnSubmit, KNOW_DESCRIPTION, KNOW_WAITING, MARK_DESCRIPTION, MARK_FOOTNOTE, MARK_LABEL, type PaceModel, paceModel, takeCarriedMark } from "../lib/pace.ts";
import { rpc } from "../lib/rpc.ts";
import { materialSummary } from "../lib/material.ts";
import { isTouch, usePhone, useTouch } from "../lib/useNarrow.ts";
import { unescapeNewlines } from "../lib/unescape.ts";
import { AskDialog } from "./AskDialog.tsx";
import { BackgroundDialog, canAdaptLesson } from "./BackgroundDialog.tsx";
import { HelpPopover } from "./HelpPopover.tsx";
import { Kbd } from "./LessonNote.tsx";
import { anchorBelow, Menu, type MenuAnchor, type MenuItem } from "./Menu.tsx";
import { toast } from "../lib/toast.ts";
import { useCardEvents } from "./useCardEvents.ts";

const KIND: Record<Card["kind"], { label: string; icon: typeof Lightbulb; tone: string }> = {
  measure: { label: "Where you are", icon: CircleHelp, tone: "text-accent" },
  probe: { label: "In your own words", icon: PenLine, tone: "text-accent" },
  predict: { label: "Predict", icon: Lightbulb, tone: "text-parked" },
  check: { label: "Your turn", icon: PenLine, tone: "text-accent" },
  problem: { label: "Problem", icon: Puzzle, tone: "text-accent" },
};

/** A right answer given below CONFIDENT is a guess: it's graded right but doesn't count as known. */
const isGuess = (a: CardAnswer | null) => !!a && !a.dontKnow && guessed(a.confidence);

/**
 * Unsent answers per card, so switching chats (or a refresh of the list) doesn't lose what was typed or picked. `felt`
 * is the Pace mark ("Too easy" / "Too hard"), sent with the answer.
 */
const drafts = new Map<string, { picks: string[]; text: string; confidence: Confidence | null; revealed: boolean; felt: Felt | null }>();

/**
 * Prototype: a card's choices start out of focus, in their place, so thinking comes first. They sharpen after a
 * moment in view, or at once on hover, a tap or a key. Never with reduced motion.
 */
const CHOICES_AFTER_THINKING = true;
const CHOICES_SHARPEN_MS = 2500;
const SHARPEN = "600ms cubic-bezier(0.16, 1, 0.3, 1)";
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** "I know this already" picked from the keyboard on this card: its inline Undo takes focus once it's drawn. */
let focusUndoFor: string | null = null;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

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
  /** A goal from before trees (no outline): a target is reached by answering it. */
  oldGoal?: boolean;
  /** Scrolls to the tutor's text above this card in its message ("Back to the lesson"); absent when there's none. */
  onBackToLesson?: () => void;
}) {
  const { card, chatId } = props;
  const meta = card.diagnostic
    ? { ...KIND.predict, label: "Background · ungraded" }
    : card.kind === "probe" && card.choices
      ? { label: "Quick check", icon: CircleHelp, tone: "text-accent" }
      : KIND[card.kind];
  // Shortcuts need a keyboard: none on a phone or touch screen.
  const touch = useTouch();
  const phone = usePhone();
  const [background, setBackground] = useState<string | null>(null);
  const adapts = canAdaptLesson(card);
  const Icon = meta.icon;
  const isProblem = card.kind === "problem";
  const open = props.active && (card.answer === null || (isProblem && card.verdict === null));
  const locked = props.locked ?? false;
  const [asking, setAsking] = useState<string | null>(null);
  // An open card is one focus scope: clicking anywhere on it (header, question, form) brings its keys back.
  const scopeRef = useRef<HTMLDivElement>(null);
  const events = useCardEvents({ chatId, card, open, locked, scopeRef });

  // The Pace control: on the open card only, where it has something to offer.
  const pace = open && chatId && !card.diagnostic ? paceModel(card) : null;
  const [felt, setFelt] = useState<Felt | null>(() => drafts.get(card.id)?.felt ?? null);
  const [submitting, setSubmitting] = useState(false);
  const [knowing, setKnowing] = useState(false);
  // A prediction's mark preselects its claim's check when that check opens with no mark of its own (spent once).
  const paceShown = pace !== null;
  useEffect(() => {
    if (!paceShown || card.kind !== "check") return;
    const carried = takeCarriedMark(card);
    if (carried && pace?.marks.includes(carried)) setFelt((cur) => cur ?? carried);
    // Only when the check opens.
  }, [paceShown]);

  const know = async (keyboard: boolean) => {
    if (!chatId) return;
    setKnowing(true);
    // Set first: the closed card can be drawn before the reply comes back.
    if (keyboard) focusUndoFor = card.id;
    try {
      await rpc("cards.know", { chatId, cardId: card.id });
      // The card is closed: what was drafted on it goes.
      drafts.delete(card.id);
    } catch (e) {
      if (focusUndoFor === card.id) focusUndoFor = null;
      toast(errorText(e));
    } finally {
      setKnowing(false);
    }
  };

  return (
    <div>
      {open && (events.cue || props.onBackToLesson) && (
        <p className="mt-7 mb-1.5 px-1 text-[12.5px] text-ink-3">
          {events.cue && "Picking up where you left off"}
          {props.onBackToLesson && (
            <>
              {events.cue && " · "}
              <button type="button" onClick={props.onBackToLesson} className="text-ink-2 underline-offset-2 transition hover:text-ink hover:underline">
                Back to the lesson <ArrowUp size={12} className="inline align-[-1px]" />
              </button>
            </>
          )}
        </p>
      )}
      <div
        ref={scopeRef}
        data-card-id={card.id}
        tabIndex={open ? -1 : undefined}
        role={open ? "group" : undefined}
        aria-label={open ? meta.label : undefined}
        className="rise my-1 scroll-mb-4 overflow-hidden rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.03)] outline-none"
      >
        <div className="flex flex-wrap items-center gap-2 border-b border-line/70 px-5 py-3 max-md:px-4 max-md:py-1 max-md:pr-2">
          <Icon size={14} className={meta.tone} />
          <span className="text-[13px] font-medium text-ink">{meta.label}</span>
          {open && props.progress && <span className="text-[12px] text-ink-2 tabular-nums">· {props.progress}</span>}
          <div className="ml-auto flex items-center gap-1">
            {card.verdict && <VerdictBadge verdict={card.verdict} guess={card.kind !== "predict" && !card.gradedByCriteria && isGuess(card.answer)} />}
            {props.chatId && (
              <button
                type="button"
                onClick={() => setAsking("")}
                title="Something unclear? Ask a quick question about this card"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-ink-2 transition hover:bg-raised hover:text-ink tap max-md:px-2.5 max-md:text-[13px]"
              >
                <MessageCircleQuestion size={13} /> Ask
              </button>
            )}
            {pace && <PaceControl model={pace} felt={felt} onFelt={setFelt} waiting={locked || submitting || knowing} onKnow={(keyboard) => void know(keyboard)} />}
            {open && !touch && !phone && <KeysHelp card={card} />}
          </div>
        </div>
        {asking !== null && chatId && <AskDialog chatId={chatId} card={card} open={open} suggestion={asking} onClose={() => setAsking(null)}
          onBackground={open && adapts && !locked ? (text) => { setAsking(null); setBackground(text.slice(0, 1000)); } : undefined} />}
        {background !== null && open && chatId && (
          <BackgroundDialog chatId={chatId} card={card} initial={background} onClose={() => setBackground(null)} />
        )}
        <div className="px-5 pt-4 pb-5 max-md:px-4">
          {card.background && (
            <div className="mb-3 rounded-lg bg-accent-soft px-3 py-2 text-[12.5px] leading-relaxed text-ink-2">
              <p className="font-medium text-accent">Background · {card.background.path[0]}</p>
              {card.background.reason && <p>{card.background.reason}</p>}
              <p>Then back to {card.background.path.slice(1).join(" → ")}</p>
            </div>
          )}
          {card.diagnostic && <p className="mb-2 text-[13px] text-ink-2">Let’s check one step first · {card.diagnostic}</p>}
          {card.pausedForBackground && <p className="mb-2 text-[12.5px] text-ink-3">Paused for background · No grade</p>}
          {card.framing && <p className="mb-2 border-l-2 border-line pl-2.5 text-[12.5px] leading-snug text-ink-2">{card.framing}</p>}
          {card.material && <MaterialBox text={card.material} open={open} />}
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
              {chatId && (
                <details className="group mt-2 text-[12.5px] text-ink-2">
                  <summary className="tap inline-flex cursor-pointer list-none items-center gap-1 rounded-md py-1 hover:text-accent max-md:text-[13.5px] [&::-webkit-details-marker]:hidden">
                    Need help? <ChevronRight className="group-open:rotate-90" size={13} />
                  </summary>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                  <button type="button" disabled={locked || submitting || knowing} onClick={() => setBackground("")}
                    className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent-soft px-2.5 py-1 tap text-[12px] font-medium max-md:text-[13px] text-accent hover:border-accent disabled:opacity-50">
                    <Puzzle size={13} /> I’m missing some background
                  </button>
                    {(card.kind === "measure" || card.kind === "probe" || (card.kind === "check" && card.isTarget) ? ["Rephrase the question", "What’s given?"] : ["Rephrase", "Another example", "Why does this matter?"]).map((label) => (
                    <button key={label} type="button" className="rounded-full border border-line px-2.5 py-1 tap text-[12px] text-ink-2 max-md:text-[13px] hover:border-accent hover:text-accent" onClick={() => setAsking(label)}>{label}</button>
                    ))}
                    </div>
                </details>
              )}
              <AnswerForm
                card={card}
                chatId={chatId}
                onAnswer={props.onAnswer}
                locked={locked}
                scopeRef={scopeRef}
                // Only a card with marks to offer sends one.
                felt={pace && pace.marks.length > 0 ? felt : null}
                onFelt={setFelt}
                onBusy={setSubmitting}
                onInput={events.input}
                onSubmitted={events.submitted}
              />
            </>
          ) : (
            card.answer && <AnsweredView card={card} chatId={chatId} />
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
    </div>
  );
}

/**
 * "Pace" in the open card's header: Too easy / Too hard (a mark sent with the answer) and "I know this already". On a
 * Measure click card it reads "Already know?", its one item. It sits inside the card's key scope, and focus comes
 * back to it after a mark or Esc, so A–D, 1–5 and ⌘↵ keep working.
 */
function PaceControl(props: { model: PaceModel; felt: Felt | null; onFelt: (f: Felt | null) => void; waiting: boolean; onKnow: (keyboard: boolean) => void }) {
  const { model, felt } = props;
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const mark = model.marks.length > 0 && felt ? felt : null;
  const items: MenuItem[] = [
    ...model.marks.map((m) => ({
      label: MARK_LABEL[m],
      description: MARK_DESCRIPTION[m],
      checked: felt === m,
      // The same mark again clears it; the other one switches.
      onSelect: () => props.onFelt(felt === m ? null : m),
    })),
    ...(model.marks.length > 0 ? [{ note: MARK_FOOTNOTE }] : []),
    ...(model.marks.length > 0 && (model.know || model.note) ? ["separator" as const] : []),
    ...(model.know
      ? [{ label: "I know this already", description: props.waiting ? KNOW_WAITING : KNOW_DESCRIPTION, disabled: props.waiting, onSelect: ({ keyboard }: { keyboard: boolean }) => props.onKnow(keyboard) }]
      : []),
    ...(model.note ? [{ note: model.note }] : []),
  ];
  return (
    <>
      <button
        type="button"
        onClick={(e) => setAnchor(anchor ? null : anchorBelow(e.currentTarget))}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        className={cx(
          "tap inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] transition max-md:px-2.5 max-md:text-[13px]",
          mark ? "bg-accent-soft/70 text-accent hover:bg-accent-soft" : "text-ink-2 hover:bg-raised hover:text-ink",
          anchor && !mark && "bg-raised text-ink",
        )}
      >
        <Scale size={13} />
        {model.trigger}
        {mark && <span>· {MARK_LABEL[mark]}</span>}
      </button>
      {anchor && <Menu anchor={anchor} label={model.trigger} items={items} onClose={() => setAnchor(null)} repositionOnScroll marker="pace-menu" />}
    </>
  );
}

function VerdictBadge({ verdict, guess }: { verdict: NonNullable<Card["verdict"]>; guess: boolean }) {
  const map = {
    correct: { label: "Got it", cls: "bg-known-soft text-known", icon: Check },
    partial: { label: "Partly", cls: "bg-parked-soft text-parked", icon: CircleHelp },
    wrong: { label: "Not yet", cls: "bg-sunken text-ink-2", icon: X },
  } as const;
  const v = verdict === "correct" && guess ? { label: "Right, but a guess", cls: "bg-parked-soft text-parked", icon: CircleHelp } : map[verdict];
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium", v.cls)}>
      <v.icon size={11} strokeWidth={2.6} />
      {v.label}
    </span>
  );
}

function AnsweredView({ card, chatId }: { card: Card; chatId?: string }) {
  const a = card.answer!;
  // Asked for the solution: show it, no second click.
  const [showKey, setShowKey] = useState(Boolean(a.reveal));
  if (a.moveOn) return <div className="mt-3 text-[13px] text-ink-2">
    {a.text && <p className="mb-1 whitespace-pre-wrap">{a.text}</p>}
    {card.isTarget ? "Paused" : "Set aside"} · No grade
  </div>;
  if (a.knownAlready) return <KnownView card={card} chatId={chatId} />;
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
        {a.reasoning && <ThoughtAloud text={a.reasoning} />}
        {a.confidence !== null && card.kind !== "predict" && (
          <div className="mt-1.5 text-[11.5px] text-ink-3">
            How sure: {confidenceLabel(a.confidence)} ({a.confidence}/5){a.confidence < CONFIDENT && !card.gradedByCriteria && ", a guess"}
          </div>
        )}
        {a.felt && <div className="mt-1.5 text-[11.5px] text-ink-2">Marked {a.felt === "easy" ? "too easy" : "too hard"}</div>}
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

/**
 * A card closed by "I know this already": no grade and no answer box, just what was said, with Undo while it's offered.
 * Picked from the keyboard, focus lands on Undo until the next card opens and takes it.
 */
function KnownView({ card, chatId }: { card: Card; chatId?: string }) {
  const undoRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const canUndo = !!card.canUndoKnown && !card.knownUndone && !!chatId;
  useEffect(() => {
    if (focusUndoFor !== card.id || !canUndo) return;
    focusUndoFor = null;
    undoRef.current?.focus({ preventScroll: true });
  }, [card.id, canUndo]);
  const undo = async () => {
    if (!chatId) return;
    setBusy(true);
    try {
      await rpc("cards.unknow", { chatId, cardId: card.id });
    } catch (e) {
      toast(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <p className="mt-3 text-[12.5px] text-ink-2">
      {card.knownUndone ? (
        "Marked known, then undone"
      ) : (
        <>
          You said you already know this
          {canUndo && (
            <>
              {" · "}
              <button
                ref={undoRef}
                type="button"
                data-know-undo
                disabled={busy}
                onClick={() => void undo()}
                className="font-medium text-ink-2 underline-offset-2 transition hover:text-ink hover:underline disabled:opacity-60"
              >
                Undo
              </button>
            </>
          )}
        </>
      )}
    </p>
  );
}

/** What the learner said in the "Think aloud" box. Dictation runs long, so a long one folds to three lines. */
function ThoughtAloud({ text }: { text: string }) {
  const long = text.length > 280;
  const [all, setAll] = useState(false);
  return (
    <div className="mt-2">
      <div className="text-[11.5px] text-ink-3">Thought aloud</div>
      <div className={cx("selectable mt-0.5 whitespace-pre-wrap text-ink-2", long && !all && "line-clamp-3")}>{text}</div>
      {long && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-0.5 text-[12px] text-ink-2 underline underline-offset-2 transition hover:text-ink max-md:min-h-9">
          {all ? "Show less" : "Show all"}
        </button>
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

function AnswerForm(props: {
  card: Card;
  chatId: string | undefined;
  onAnswer: (a: CardAnswer) => Promise<unknown>;
  locked: boolean;
  scopeRef: RefObject<HTMLDivElement | null>;
  /** The Pace mark, part of the draft and sent with the answer. */
  felt: Felt | null;
  onFelt: (f: Felt | null) => void;
  onBusy: (busy: boolean) => void;
  /** The first pick or keystroke. */
  onInput: () => void;
  onSubmitted: () => void;
}) {
  const { card, onAnswer, locked, scopeRef, felt, onInput } = props;
  const saved = drafts.get(card.id);
  const [picks, setPicks] = useState<string[]>(saved?.picks ?? []);
  const [text, setText] = useState(saved?.text ?? "");
  const [confidence, setConfidenceRaw] = useState<Confidence | null>(saved?.confidence ?? null);
  // A card attempted before (a practice problem) has shown its choices already.
  const [startsRevealed] = useState(() => !CHOICES_AFTER_THINKING || !card.choices || card.answer !== null || reducedMotion());
  const [revealed, setRevealed] = useState(saved?.revealed ?? false);
  const hidden = !startsRevealed && !revealed;
  const sharpen = () => setRevealed(true);
  const choicesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = choicesRef.current;
    if (!hidden || !el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry?.isIntersecting) timer = setTimeout(sharpen, CHOICES_SHARPEN_MS);
    }, { threshold: 0.25 });
    io.observe(el);
    return () => {
      clearTimeout(timer);
      io.disconnect();
    };
  }, [hidden]);
  const boxId = useId();
  // A pick by the learner (not a reset) counts as input.
  const setChoice = (c: string) => {
    onInput();
    setPicks((prev) => !card.multiple ? [c] : prev.includes(c) ? prev.filter((p) => p !== c) : [...prev, c]);
  };
  const setConfidence = (c: Confidence) => {
    onInput();
    setConfidenceRaw(c);
  };
  useEffect(() => {
    if (!picks.length && !text && confidence === null && (startsRevealed || !revealed) && felt === null) drafts.delete(card.id);
    else drafts.set(card.id, { picks, text, confidence, revealed, felt });
  }, [card.id, picks, text, confidence, revealed, startsRevealed, felt]);
  const [busy, setBusy] = useState(false);
  const onBusy = props.onBusy;
  useEffect(() => onBusy(busy), [busy, onBusy]);
  // Tried to answer without saying how sure: the label says what's missing.
  const [tried, setTried] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const isPredict = card.kind === "predict";
  const isProblem = card.kind === "problem";
  // Confidence matters for every graded answer: a right guess shouldn't count as recall.
  const needsConfidence = !isPredict;
  const hasAnswer = card.choices ? picks.length > 0 : text.trim().length > 0;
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
      // The box holds the answer and the thinking behind it; the Think aloud note goes along with it.
      // A hint request carries the work so far, so the hint can start where it stalled.
      // "I don't know" still carries what was said: it can show where the thinking stopped.
      const work = plain || how === "hint";
      const said = text.trim();
      const sentFelt = feltOnSubmit(card.kind, how, felt);
      const noted = props.chatId && !reveal ? takeDraft(noteKey(props.chatId)) : "";
      try {
        await onAnswer({
          text: work ? said : "",
          choice: work && !card.multiple ? picks[0] ?? null : null,
          ...(card.multiple && work && { selections: picks }),
          confidence: plain ? confidence : null,
          reasoning: [how === "skip" ? said : "", noted].filter(Boolean).join("\n\n"),
          dontKnow,
          ...(reveal ? { reveal: true } : {}),
          ...(sentFelt ? { felt: sentFelt } : {}),
        });
      } catch (e) {
        if (noted && props.chatId) giveBackDraft(noteKey(props.chatId), noted);
        throw e;
      }
      props.onSubmitted();
      // A mark on a prediction carries to its claim's check.
      if (card.kind === "predict") carryMark(card.claimIds[0], sentFelt);
      // A practice problem stays open for another attempt: start it fresh, so an old pick or "how sure" isn't reused.
      // After a hint, the work so far (text, pick) stays to carry on with.
      if (how !== "hint") {
        setText("");
        setPicks([]);
        props.onFelt(null);
      }
      setConfidenceRaw(null);
      setTried(false);
      if (how !== "hint") drafts.delete(card.id);
    } finally {
      setBusy(false);
    }
  };

  // The card takes focus when it opens, and again when the tutor finishes a reply (say to a side question), unless
  // the learner is typing something elsewhere. Only those two moments: a refetch mustn't pull focus out of the chat
  // box. An open Think aloud note takes it, so dictation lands there; else the answer box, or the card for its keys.
  const wasLocked = useRef<boolean | null>(null);
  useEffect(() => {
    const opening = wasLocked.current === null || (wasLocked.current && !locked);
    wasLocked.current = locked;
    if (!opening || locked) return;
    const el = document.activeElement as HTMLElement | null;
    if (el && scopeRef.current?.contains(el)) return;
    // A Pace menu left open (say, during "Finishing up") keeps focus.
    if (el?.closest("[data-pace-menu]")) return;
    const typingElsewhere = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value.trim().length > 0 : false;
    if (typingElsewhere) return;
    // On a touch screen, focusing a text box would pop the keyboard over the lesson: the card takes focus instead.
    const box = isTouch() ? null : (document.querySelector<HTMLElement>("[data-lesson-note] textarea") ?? textRef.current);
    (box ?? scopeRef.current)?.focus({ preventScroll: true });
  }, [locked, scopeRef]);

  // Keys while focus is in this card: A–D pick a choice and 1–5 say how sure (not while typing), ⌘↵ answers.
  // ⌘↵ answers from the Think aloud note too.
  const keys = useRef({ canSubmit, submit, missingConfidence, hidden });
  keys.current = { canSubmit, submit, missingConfidence, hidden };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const answering = e.key === "Enter" && (e.metaKey || e.ctrlKey);
      if (!el || !(scopeRef.current?.contains(el) || (answering && el.closest("[data-lesson-note]")))) return;
      const typing = el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable;
      if (answering) {
        e.preventDefault();
        if (keys.current.canSubmit) void keys.current.submit("answer");
        else if (keys.current.missingConfidence) setTried(true);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const letter = e.key.length === 1 ? e.key.toLowerCase().charCodeAt(0) - 97 : -1;
      if (card.choices && letter >= 0 && letter < card.choices.length) {
        e.preventDefault();
        // A letter never picks a choice that can't be read yet.
        if (keys.current.hidden) sharpen();
        else setChoice(card.choices[letter]!);
      } else if (needsConfidence && /^[1-5]$/.test(e.key)) {
        e.preventDefault();
        setConfidence(Number(e.key) as Confidence);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [card.choices, needsConfidence, scopeRef]);

  return (
    <div className="mt-4 space-y-3">
      {!card.choices && (
        <div>
          <div className="mb-1 flex items-center gap-0.5">
            <label htmlFor={boxId} className="text-[13px] font-medium text-ink">
              Your answer
            </label>
            <HelpPopover label="About your answer" icon={<Info size={13} />} className="size-5">
              <div className="space-y-1.5">
                <p>
                  <span className="font-medium text-ink">Say everything you’re thinking</span> as you work it out, half-formed parts included.
                </p>
                <p>Talking is the easiest way: click in the box and use your dictation app, such as Wispr Flow or Hex, or the mic on your keyboard. Typing works too.</p>
                <p>It shows the tutor what you already hold and where a piece is missing, so it can skip the first and go back for the second.</p>
              </div>
            </HelpPopover>
          </div>
          <textarea
            id={boxId}
            ref={textRef}
            value={text}
            onChange={(e) => {
              onInput();
              setText(e.target.value);
              // Starting over clears the "pick how sure" nudge until they try to answer again.
              if (!e.target.value.trim()) setTried(false);
            }}
            rows={card.shortAnswer ? 2 : isProblem ? 4 : 3}
            placeholder={
              card.shortAnswer
                ? "Your answer in a phrase, and anything you thought on the way."
                : isPredict
                  ? "Your guess, and what makes you think so."
                  : isProblem
                    ? "Work it through here. Say when it’s your final answer."
                    : "Your answer, and everything you thought on the way to it."
            }
            // Grows with what's said, where the browser can size a field to its content.
            className={cx(
              "block max-h-72 w-full resize-none rounded-lg border border-line-strong bg-canvas px-3 py-2.5 text-[15px] leading-relaxed [field-sizing:content] placeholder:text-ink-3 max-md:text-[16px]",
              card.shortAnswer ? "min-h-[4.5rem]" : isProblem ? "min-h-[7.5rem]" : "min-h-24",
            )}
          />
        </div>
      )}
      {props.chatId && <NoteSlip chatId={props.chatId} invite={!!card.choices} />}
      {card.choices && (
        <div ref={choicesRef} onPointerEnter={sharpen} onPointerDown={sharpen}>
          <div inert={hidden} className="grid gap-1.5" role={card.multiple ? "group" : "radiogroup"} aria-label={card.multiple ? "Select all that apply" : "Choices"}>
            {card.multiple && <span className="text-[12.5px] font-medium text-ink-2">Select all that apply</span>}
            {card.choices.map((c, i) => (
              <button
                key={i}
                type="button"
                role={card.multiple ? "checkbox" : "radio"}
                aria-checked={picks.includes(c)}
                onClick={() => setChoice(c)}
                // Coming into focus one after another; hover and pick colors stay quick.
                style={{ transition: `filter ${SHARPEN} ${i * 70}ms, opacity ${SHARPEN} ${i * 70}ms, background-color 150ms, border-color 150ms` }}
                className={cx(
                  "flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[13.5px] max-md:py-3",
                  picks.includes(c) ? "border-accent bg-accent-soft text-ink" : "border-line hover:border-line-strong hover:bg-raised",
                  hidden && "opacity-70 blur-[5px]",
                )}
              >
                <span className={cx("mt-px grid size-5 shrink-0 place-items-center border text-[11px] font-semibold", card.multiple ? "rounded" : "rounded-full", picks.includes(c) ? "border-accent bg-accent text-accent-ink" : "border-line-strong text-ink-3")}>
                  {card.multiple && picks.includes(c) ? <Check size={14} /> : String.fromCharCode(65 + i)}
                </span>
                <span className="min-w-0">
                  <Markdown text={unescapeNewlines(c)} className="!text-[13.5px] !leading-snug max-md:!text-[15px]" />
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {needsConfidence && <ConfidenceScale value={confidence} onChange={setConfidence} nudge={tried && missingConfidence} guessZone={!card.gradedByCriteria} />}
        <div className="ml-auto flex items-center gap-2 max-md:w-full max-md:flex-wrap max-md:justify-end">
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
            <>
              {(card.kind === "check" || card.kind === "probe") && (
                <QuietButton disabled={busy || locked} locked={locked}
                  title={card.isTarget ? "Return to the plan without a grade" : "Set this idea aside without a grade"}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onAnswer({ moveOn: true, text: "", reasoning: "", choice: null, confidence: null, dontKnow: false });
                      drafts.delete(card.id);
                      props.onSubmitted();
                    } finally {
                      setBusy(false);
                    }
                  }}>
                  {card.isTarget ? "Pause task" : "Move on"}
                </QuietButton>
              )}
              <QuietButton disabled={busy || locked} locked={locked} onClick={() => void submit("skip")} title={isPredict ? "Skip the guess and go straight to the explanation" : undefined}>
                {isPredict ? "Just explain it" : "I don't know"}
              </QuietButton>
            </>
          )}
          <button
            type="button"
            disabled={!canSubmit && !missingConfidence}
            title={locked ? "Wait for the tutor to finish" : missingConfidence ? "Say how sure you are first" : "⌘↵"}
            onClick={() => (canSubmit ? void submit("answer") : setTried(true))}
            className={cx(
              "tap rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition max-md:min-h-12 max-md:w-full max-md:text-[15px]",
              canSubmit
                ? "bg-accent text-accent-ink hover:opacity-90"
                : // Only "how sure" is missing: still a button (a click says what's missing), just not the go-ahead yet.
                  missingConfidence
                  ? "bg-accent-soft text-accent hover:brightness-95"
                  : "bg-sunken text-ink-3",
            )}
          >
            {card.diagnostic ? "Send without a grade" : isPredict ? "Commit guess" : isProblem ? "Submit" : "Answer"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The Think aloud note, as it stands on the card it will be sent with. A card answered by a pick invites thinking
 * aloud while the note is empty; a written answer has its own box for that.
 */
function NoteSlip({ chatId, invite }: { chatId: string; invite: boolean }) {
  const [note] = useDraft(noteKey(chatId));
  const touch = useTouch();
  const said = note.trim();
  if (!said) {
    if (!invite) return null;
    return (
      <button
        type="button"
        onClick={() => setNoteOpen(true)}
        className="tap -mx-1.5 inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12.5px] text-ink-2 transition hover:bg-raised hover:text-ink max-md:text-[14px]"
      >
        <Speech size={13} /> Think aloud as you work it out
        {!touch && <Kbd>⌘J</Kbd>}
      </button>
    );
  }
  return (
    <div className="flex items-start gap-3 rounded-lg bg-raised py-2 pr-1.5 pl-3">
      <div className="min-w-0 flex-1">
        <div className="text-[11.5px] text-ink-2">Thought aloud · goes with this answer</div>
        <div className="mt-0.5 line-clamp-2 text-[13px] leading-snug whitespace-pre-wrap text-ink">{said}</div>
      </div>
      <button type="button" onClick={() => setNoteOpen(true)} className="tap shrink-0 rounded-md px-2 py-1 text-[12.5px] text-ink-2 transition hover:bg-ink/5 hover:text-ink max-md:text-[14px]">
        Edit
      </button>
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
    <div className="flex items-center gap-2.5 max-md:w-full max-md:flex-wrap max-md:gap-y-2">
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
      <div role="radiogroup" aria-labelledby={labelId} className="flex overflow-hidden rounded-lg border border-line-strong max-md:order-last max-md:w-full">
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
                "grid h-7 w-7 place-items-center text-[12px] tabular-nums outline-none transition max-md:h-11 max-md:flex-1 max-md:text-[15px] pointer-coarse:h-11 pointer-coarse:min-w-11 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-inset",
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
      <span className={cx("text-[12px] leading-tight", (value !== null || nudge) && "w-[10.5rem] max-md:ml-auto max-md:w-auto max-md:text-right")} aria-live="polite">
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
      className="rounded-lg px-2.5 py-1.5 text-[12.5px] whitespace-nowrap text-ink-2 transition hover:bg-raised hover:text-ink disabled:opacity-60 tap max-md:min-h-11 max-md:flex-1 max-md:text-[14px]"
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
            <Kbd>A</Kbd>–<Kbd>{String.fromCharCode(64 + card.choices.length)}</Kbd> {card.multiple ? "toggle choices" : "pick an answer"}
          </div>
        )}
        {confidence && (
          <div>
            <Kbd>1</Kbd>–<Kbd>5</Kbd> how sure{card.choices ? "" : " (outside the text box)"}
          </div>
        )}
        <div>
          <Kbd>⌘J</Kbd> think aloud · <Kbd>Esc</Kbd> back to the card
        </div>
        <div>
          <Kbd>⌘↵</Kbd> {card.diagnostic ? "send without a grade" : card.kind === "predict" ? "commit your guess" : card.kind === "problem" ? "submit" : "answer"}
        </div>
      </div>
    </HelpPopover>
  );
}

/** What the question uses (a table, list, code or excerpt), inside the card above it. Open while the card is open. */
function MaterialBox(props: { text: string; open: boolean }) {
  // Collapsed once the card closes (it stays mounted on submit); the learner can open it again.
  const [showClosed, setShowClosed] = useState(false);
  const expanded = props.open || showClosed;
  const id = useId();
  return (
    <div role="group" aria-labelledby={`${id}-label`} className="mb-3 rounded-lg border border-line px-3 py-2.5">
      {props.open ? (
        <div id={`${id}-label`} className="mb-1 text-[11px] font-medium tracking-wide text-ink-2 uppercase">
          For this question
        </div>
      ) : (
        <button
          id={`${id}-label`}
          type="button"
          onClick={() => setShowClosed((v) => !v)}
          aria-expanded={expanded}
          aria-controls={`${id}-body`}
          className="flex w-full items-center gap-1 text-left text-[12px] text-ink-2 transition hover:text-ink"
        >
          <ChevronRight size={13} className={cx("shrink-0 transition-transform", expanded && "rotate-90")} />
          <span className="truncate">{materialSummary(props.text)}</span>
        </button>
      )}
      <div id={`${id}-body`} hidden={!expanded}>
        <Markdown text={unescapeNewlines(props.text)} className={cx(!props.open && "mt-2")} />
      </div>
    </div>
  );
}
