import { Link, useNavigate } from "@tanstack/react-router";
import type { Card, ChatSummary, ExplanationLength, QuestionFormat, ServerEvent, StudySummary } from "@lati/contracts";
import { ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, Dumbbell, ChartSpline, Network, RotateCw, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { useAction } from "../lib/action.ts";
import { cx, longDay } from "../lib/format.ts";
import { rpc, useRpc } from "../lib/rpc.ts";
import { plural } from "../lib/tree.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { anchorBelow, Menu, type MenuAnchor, type MenuItem } from "./Menu.tsx";

function useSummary(chatId: string) {
  const result = useRpc("study.summary", { chatId }, (e: ServerEvent) => e.type === "graph.changed" || e.type === "chats.changed" || (e.type === "chat.changed" && e.chatId === chatId));
  useEffect(() => {
    const update = () => { if (!document.hidden) result.reload(); };
    const timer = setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => { clearInterval(timer); window.removeEventListener("focus", update); };
  }, [result.reload]);
  return result;
}

const primary = "inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-[13px] font-medium text-accent-ink hover:opacity-90 disabled:opacity-60";
export function Today({ goals, due, factsDue }: { goals: ChatSummary[]; due: number; factsDue: number }) {
  const total = due + factsDue;
  const reviewed = [due > 0 ? plural(Math.min(due, 3), "idea") : "", factsDue > 0 ? plural(Math.min(factsDue, 6), "fact") : ""].filter(Boolean).join(" and ");
  const [picked, setPicked] = useState<string | null>(() => localStorage.getItem("lati.today.goal"));
  const focus = goals.find((g) => g.id === picked) ?? goals[0]!;
  const navigate = useNavigate();
  const review = useAction(async () => {
    const { chatId } = await rpc("study.review", {});
    await navigate({ to: "/chat/$chatId", params: { chatId } });
  }, "inline");
  return (
    <div className="mx-auto max-w-[740px] px-8 pt-[6vh] pb-10 max-md:px-4 max-md:pt-[2vh] max-md:pb-[max(2.5rem,env(safe-area-inset-bottom))]">
      <p className="text-[13px] text-ink-2">{longDay()}</p>
      <h1 className="reading-title mt-1 mb-6 max-md:mb-4">Today</h1>
      <section className="@container rounded-2xl border border-line bg-surface p-7 shadow-[0_4px_18px_-12px_#0002] max-md:p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-xs font-medium tracking-wide text-accent uppercase">Current goal</span>
          {goals.length > 1 && <label className="relative flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-ink-2 max-md:py-2 hover:bg-raised focus-within:ring-2 focus-within:ring-accent">
            Switch goal <ChevronDown size={14} />
            <select className="absolute inset-0 w-full cursor-pointer opacity-0" aria-label="Choose a goal" value={focus.id} onChange={(e) => { setPicked(e.target.value); localStorage.setItem("lati.today.goal", e.target.value); }}>
            {goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
            </select>
          </label>}
        </div>
        <div className="flex flex-col-reverse gap-5 @min-[450px]:flex-row @min-[450px]:items-center">
          <div className="min-w-0 flex-1">
            <h2 className="font-reading text-[32px] leading-tight tracking-tight break-words max-md:text-[26px]">{focus.title}</h2>
            <ContinueGoal key={focus.id} goal={focus} />
          </div>
          {focus.milestones && focus.milestones.kept > 0 && <Milestones progress={focus.milestones} />}
        </div>
      </section>
      <div className="mt-5 divide-y divide-line px-2 max-md:px-1">
        <button disabled={review.busy} className="group flex w-full items-center gap-3 py-4 text-left hover:text-accent" onClick={() => void (total ? review.run() : navigate({ to: "/graph" }))}>
          {total ? <Dumbbell size={17} /> : <Network size={17} />}
          <span className="min-w-0 flex-1 font-medium">{total ? "Review " + reviewed : "Explore your graph"}</span>
          <span className="text-[13px] text-ink-2">{due > 3 || factsDue > 6 ? total + " due" : total ? "Due today" : "No reviews due"}</span>
          <ArrowRight size={15} className="text-ink-2 group-hover:text-accent" />
        </button>
        <Link to="/library" hash="visuals" className="group flex items-center gap-3 py-4 hover:text-accent">
          <ChartSpline size={17} />
          <span className="flex-1 font-medium">Explore visuals</span>
          <span className="text-[13px] text-ink-2">Library</span><ArrowRight size={15} className="text-ink-2 group-hover:text-accent" />
        </Link>
      </div>
      {review.error && <p role="alert" className="mt-2 text-warn">{review.error}</p>}
    </div>
  );
}

function Milestones({ progress }: { progress: NonNullable<ChatSummary["milestones"]> }) {
  const { kept, reached, states } = progress;
  const segment = 100 / kept;
  const gap = kept === 1 ? 0 : Math.min(1.6, segment / 4);
  return (
    <div className="relative grid shrink-0 place-items-start text-ink-2 @min-[450px]:size-36 @min-[450px]:place-items-center">
      <svg viewBox="0 0 120 120" className="absolute hidden size-full -rotate-90 @min-[450px]:block" aria-hidden>
        {states.map((state, i) => <circle key={i} cx="60" cy="60" r="52" pathLength="100" fill="none"
          stroke={state === "reached" ? "var(--color-accent)" : "var(--color-line)"} strokeWidth="7"
          strokeDasharray={`${segment - gap} ${100 - segment + gap}`} strokeDashoffset={-segment * i - gap / 2} />)}
      </svg>
      <div className="flex items-center gap-1 text-[12px] @min-[450px]:flex-col @min-[450px]:gap-0">
        <span className="text-ink tabular-nums @min-[450px]:font-reading @min-[450px]:text-[28px]">{reached} of {kept}</span>
        <span>milestones<span className="@min-[450px]:hidden"> reached</span></span>
      </div>
    </div>
  );
}

function ContinueGoal({ goal }: { goal: ChatSummary }) {
  const { data, error } = useSummary(goal.id);
  return (
    <>
      {data && <div className="mt-3 space-y-1 text-[14px] leading-relaxed text-ink-2">
        <p><span className="font-medium text-ink">Next</span> · {data.next}</p>
        {data.lastWin && <p className="flex items-start gap-1.5 text-[13px]"><Check size={15} className="mt-0.5 shrink-0 text-known" />{data.lastWin}</p>}
      </div>}
      {error && <p className="text-warn">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Link className={primary} to="/chat/$chatId" params={{ chatId: goal.id }}>Continue <ArrowRight size={14} /></Link>
        {data && <Progress summary={data} />}
      </div>
    </>
  );
}

function Progress({ summary: s }: { summary: StudySummary }) {
  return (
    <span className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
      <span className="flex gap-1" aria-hidden>{Array.from({ length: s.target }, (_, i) =>
        <span key={i} className={"h-1 w-3 rounded-full transition-colors " + (i < s.answered ? "bg-accent" : "bg-line")} />)}</span>
      {s.answered >= s.target ? <span className="inline-flex items-center gap-1 font-medium text-known"><Check size={14} />{plural(s.answered, "question")} complete</span> : <span>{s.answered} of {s.target}<span className="max-[379px]:sr-only"> {s.target === 1 ? "question" : "questions"}</span></span>}
    </span>
  );
}

function LessonJump({ cardId }: { cardId: string }) {
  const [atQuestion, setAtQuestion] = useState(false);
  const selector = '[data-card-id="' + CSS.escape(cardId) + '"]';
  useEffect(() => {
    const question = document.querySelector(selector);
    const heading = document.querySelector("[data-current-lesson] h2");
    if (!question || !heading) return;
    let reading = false;
    let answering = false;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === heading) reading = entry.isIntersecting;
        else answering = entry.isIntersecting;
      }
      setAtQuestion(answering && !reading);
    }, { root: question.closest("[data-transcript]"), rootMargin: "0px 0px -100px 0px" });
    observer.observe(question);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [selector]);
  const jump = () => {
    const lesson = document.querySelector<HTMLElement>("[data-current-lesson]");
    if (atQuestion && lesson) {
      lesson.scrollIntoView({ block: "start" });
      lesson.focus({ preventScroll: true });
    } else {
      const question = document.querySelector<HTMLElement>(selector);
      question?.scrollIntoView({ block: "center" });
      (question?.querySelector<HTMLElement>("textarea") ?? question)?.focus({ preventScroll: true });
    }
  };
  return <button type="button" className="tap inline-flex min-h-9 items-center gap-1 rounded-lg px-2 py-1 text-[12.5px] font-medium text-accent hover:bg-accent-soft max-md:text-[13.5px]"
    onClick={jump}>{atQuestion ? <>Lesson <ArrowUp size={13} /></> : <>Question <ArrowDown size={13} /></>}</button>;
}

function StudyPrefsControl(props: {
  summary: StudySummary;
  busy: boolean;
  canReplace: boolean;
  onUpdate: (patch: { questionFormat?: QuestionFormat; explanationLength?: ExplanationLength; replaceOpenCard?: boolean }) => void;
}) {
  const { summary, busy, canReplace, onUpdate } = props;
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const customFormat = summary.questionFormat === "choices";
  const customLength = summary.explanationLength === "brief";
  const customized = customFormat || customLength;
  const label = customFormat && customLength ? "Multiple choice · Brief" : customFormat ? "Multiple choice" : customLength ? "Brief" : "Format";
  const items: MenuItem[] = [
    { note: "Question format" },
    {
      label: "Mixed",
      description: "Choices for quick distinctions, writing for deeper recall.",
      checked: summary.questionFormat === "mixed",
      onSelect: () => onUpdate({ questionFormat: "mixed" }),
    },
    {
      label: "Multiple choice only",
      description: "Choices for every question, including milestones. Think aloud stays optional.",
      checked: summary.questionFormat === "choices",
      onSelect: () => onUpdate({ questionFormat: "choices" }),
    },
    "separator",
    { note: "Explanations" },
    {
      label: "Standard",
      description: "Full worked examples with clear steps.",
      checked: summary.explanationLength === "standard",
      onSelect: () => onUpdate({ explanationLength: "standard" }),
    },
    {
      label: "Brief",
      description: "Shorter explanations and compact examples.",
      checked: summary.explanationLength === "brief",
      onSelect: () => onUpdate({ explanationLength: "brief" }),
    },
    ...(canReplace
      ? [
          "separator" as const,
          {
            label: "Redo open question as multiple choice",
            icon: <RotateCw size={13} />,
            disabled: busy,
            onSelect: () => onUpdate({ replaceOpenCard: true }),
          },
        ]
      : []),
    { note: "Applies from your next step. You can also ask the tutor in chat." },
  ];
  return (
    <>
      <button
        type="button"
        onClick={(e) => setAnchor(anchor ? null : anchorBelow(e.currentTarget))}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="Question format and explanation length"
        className={cx(
          "tap inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 py-1 text-[12.5px] transition max-md:min-h-10 max-md:text-[13.5px]",
          customized ? "bg-accent-soft/75 font-medium text-accent hover:bg-accent-soft" : "text-ink-2 hover:bg-raised hover:text-ink",
          anchor && !customized && "bg-raised text-ink",
        )}
      >
        <SlidersHorizontal size={13} />
        <span>{label}</span>
      </button>
      {anchor && <Menu anchor={anchor} label="Study preferences" items={items} onClose={() => setAnchor(null)} />}
    </>
  );
}

export function SessionBar({ chatId, busy, card }: { chatId: string; busy: boolean; card: Card | null }) {
  const { data, error, reload } = useSummary(chatId);
  const [show, setShow] = useState(false);
  const navigate = useNavigate();
  const change = useAction(async (target: number) => { await rpc("study.target", { chatId, target }); reload(); }, "inline");
  const prefs = useAction(async (patch: { questionFormat?: QuestionFormat; explanationLength?: ExplanationLength; replaceOpenCard?: boolean }) => {
    await rpc("study.preferences", { chatId, ...patch });
    reload();
  }, "inline");
  if (!data) return error ? <p className="text-warn">{error}</p> : null;
  const complete = data.answered >= data.target;
  const canReplace = Boolean(card && !card.choices && card.kind !== "measure" && data.questionFormat === "choices" && (card.kind === "problem" ? card.verdict === null : card.answer === null));
  return (
    <div className="border-b border-line/70 bg-surface/60 px-5 py-2 max-md:px-4 max-md:py-1 max-[379px]:px-3">
      <div className="mx-auto flex max-w-[680px] flex-wrap items-center gap-x-2 gap-y-1 max-[379px]:gap-x-1">
        <label title="Change session length" className="tap relative flex min-h-9 items-center gap-1 rounded-md py-1 text-ink-2 hover:bg-raised focus-within:ring-2 focus-within:ring-accent">
          <Progress summary={data} />
          <ChevronDown size={13} />
          <select aria-label="Session length" disabled={change.busy} className="absolute inset-0 w-full cursor-pointer opacity-0" value={data.target} onChange={(e) => void change.run(Number(e.target.value))}>
          {[1, 3, 5, 10].map((n) => <option key={n} value={n}>{plural(n, "question")}</option>)}
        </select>
        </label>
        <StudyPrefsControl summary={data} busy={busy || prefs.busy} canReplace={canReplace} onUpdate={(p) => void prefs.run(p)} />
        <div className="ml-auto flex items-center gap-1">
          {card && <LessonJump key={card.id} cardId={card.id} />}
          <button className={"tap min-h-9 rounded-lg px-2 py-1 text-[12.5px] hover:bg-raised max-md:text-[13.5px] " + (complete ? "font-medium text-accent" : "text-ink-2 hover:text-ink")} onClick={() => setShow(true)}>{complete ? "Finish & recap" : "End session"}</button>
        </div>
      </div>
      {canReplace && !busy && (
        <div className="mx-auto mt-1 flex max-w-[680px] flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-2">
          <span>This open question was written before switching to multiple choice.</span>
          <button
            type="button"
            disabled={prefs.busy}
            onClick={() => void prefs.run({ replaceOpenCard: true })}
            className="inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline disabled:opacity-50"
          >
            <RotateCw size={12} /> Redo as multiple choice
          </button>
        </div>
      )}
      {card?.background && <p className="mx-auto max-w-[680px] truncate text-xs text-accent" title={card.background.path.join(" → ")}>Background · {card.background.path.join(" → ")}</p>}
      {(change.error ?? prefs.error) && <p className="mx-auto max-w-[680px] text-[12.5px] text-warn">{change.error ?? prefs.error}</p>}
      {show && <ConfirmDialog title={complete ? "Session complete" : "Your session"} tone="accent" confirmLabel={busy ? "Keep learning" : "Finish & go home"} busyLabel="Saving…" onClose={() => setShow(false)}
        onConfirm={async () => {
          if (busy) { setShow(false); return; }
          await rpc("study.finish", { chatId });
          setShow(false);
          await navigate({ to: "/" });
        }}
        body={<div className="space-y-3">
          <Progress summary={data} />
          {!!data.wins.length && <div className="rounded-xl bg-raised p-3">
            <p className="mb-1 font-medium text-ink">What you got right</p>
            <ul>{data.wins.map((win, i) => <li key={i} className="flex items-start gap-2 py-1"><Check size={15} className="mt-0.5 shrink-0 text-known" />{win}</li>)}</ul>
          </div>}
          {data.facts.answered > 0 && <p><strong>Facts</strong> · {data.facts.recalled} of {data.facts.answered} right</p>}
          {!!data.revisit.length && <p><strong>Worth revisiting</strong> · {data.revisit.join(", ")}</p>}
          <p><strong>Next time</strong> · {data.next}</p>
          <p>{busy ? "The tutor is still working. Finish once the reply is ready." : "Your place is saved. You can continue at any time."}</p>
        </div>} />}
    </div>
  );
}
