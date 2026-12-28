import type { Card, CardAnswer, ChatView, GoalView, Message, MessagePart, ServerEvent } from "@lati/contracts";
import { Link, useParams, useRouterState } from "@tanstack/react-router";
import { AlertTriangle, Flag, Info, MessageSquare, MinusCircle, MoreHorizontal, PanelLeft, PanelRight, Play, PlusCircle, Puzzle, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Annotation } from "../components/Annotation.tsx";
import { CardView } from "../components/CardView.tsx";
import { IdeaProgress, useCelebration } from "../components/Celebration.tsx";
import { useChatActions, useRename } from "../components/ChatActions.tsx";
import { Composer } from "../components/Composer.tsx";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { DoneCard } from "../components/DoneCard.tsx";
import { GoalPanel } from "../components/GoalPanel.tsx";
import { canAdaptLesson } from "../components/BackgroundDialog.tsx";
import { LessonNote, noteFits } from "../components/LessonNote.tsx";
import { PairFigure } from "../components/LessonFigure.tsx";
import { anchorBelow, Menu, type MenuAnchor, type MenuItem } from "../components/Menu.tsx";
import { RecallCard } from "../components/RecallCard.tsx";
import { MilestoneCard, PausedBar } from "../components/MilestoneCard.tsx";
import { NavButton, useMobileNav } from "../components/MobileNav.tsx";
import { leftOutFor, OutlineCard, ShapingContext, type Shaping } from "../components/OutlineCard.tsx";
import { SessionBar } from "../components/StudySession.tsx";
import { startBlocked, useTreeActions, type TreeActions } from "../components/TreeActions.tsx";
import { TreePlan } from "../components/TreePlan.tsx";
import { useAction } from "../lib/action.ts";
import { useDraft } from "../lib/drafts.ts";
import { cx } from "../lib/format.ts";
import { noteKey, useNoteOpen } from "../lib/note.ts";
import { Markdown } from "../lib/markdown.tsx";
import { LessonPlace } from "../components/VisualOffer.tsx";
import { revealReply, trackReply } from "../lib/replyScroll.ts";
import { remote, rpc, useRpc, useServerEvent } from "../lib/rpc.ts";
import { plural, selectedMilestone as pickMilestone } from "../lib/tree.ts";
import { useNarrow, useWidth } from "../lib/useNarrow.ts";
import { hasBirthdayExample } from "../lib/visual.ts";

interface Streaming {
  messageId: string;
  partIndex: number;
  text: string;
}

export function ChatPage() {
  const { chatId } = useParams({ from: "/chat/$chatId" });
  const { data, error, reload } = useRpc("chats.get", { chatId }, (e) => (e.type === "chat.changed" && e.chatId === chatId) || e.type === "graph.changed");
  useEffect(() => {
    const tick = setInterval(() => document.visibilityState === "visible" && reload(), 5 * 60_000);
    const onVisible = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);
  const [streaming, setStreaming] = useState<Streaming | null>(null);

  useServerEvent((e: ServerEvent) => {
    if (e.type === "chat.delta" && e.chatId === chatId) setStreaming({ messageId: e.messageId, partIndex: e.partIndex, text: e.text });
  });
  useEffect(() => setStreaming(null), [chatId]);
  useEffect(() => {
    if (data && !data.job) setStreaming(null);
  }, [data]);
  const lastMessageId = data?.messages.at(-1)?.id;
  useEffect(() => {
    if (data) void rpc("chats.read", { chatId }).catch(() => {});
  }, [chatId, lastMessageId, Boolean(data)]);

  // A failed refetch (say, the chat was just deleted) keeps what's on screen.
  if (error && !data) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-ink-2">
        <div>
          <p>{error}</p>
          <Link className="mt-4 inline-block text-accent hover:underline" to="/">
            Back to Today
          </Link>
        </div>
      </div>
    );
  }
  if (!data || data.chat.id !== chatId) {
    return (
      <div>
        <div className="drag flex h-[52px] items-center px-2 max-md:h-14"><NavButton /></div>
        <p role="status" className="slow-load px-6 pt-[20vh] text-center text-[14px] text-ink-2">Opening…</p>
      </div>
    );
  }
  // Keyed so a rename or menu in progress doesn't carry over to the next chat.
  return <ChatBody key={chatId} view={data} streaming={streaming} />;
}

function ChatBody({ view, streaming }: { view: ChatView; streaming: Streaming | null }) {
  const { chat, messages, job, goal } = view;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const readingReply = useRef<{ id: string; restore: (body: Element) => void } | null>(null);
  const jump = useRouterState({ select: (s) => s.location.hash });
  const jumped = useRef<string | null>(null);
  const annotations = useRpc("study.notes", { chatId: chat.id }, () => false);
  const notesReady = !!annotations.data || !!annotations.error;
  const byMessage = useMemo(() => new Map(annotations.data?.map((e) => [e.messageId, e])), [annotations.data]);
  const openCardId = view.openCardId;
  const asking = !!openCardId || !!view.openRoundId;
  const lastCard = useMemo(() => findLastCard(messages), [messages]);
  const lastCardId = lastCard?.id ?? null;
  useEffect(() => {
    if (chat.kind === "goal" && goal?.goal.stage !== "done") localStorage.setItem("lati.today.goal", chat.id);
  }, [chat.kind, chat.id, goal?.goal.stage]);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const actions = useChatActions();
  const menuButton = useRef<HTMLButtonElement>(null);
  const rename = useRename(chat, () => menuButton.current);
  const narrow = useNarrow(1100);
  const { phone } = useMobileNav();
  const [panelOpen, setPanelOpen] = useState(false);
  const [sidebar, setSidebar] = useState(() => localStorage.getItem("lati.lesson.sidebar") === "open");
  const [writing, setWriting] = useState(false);
  const [messageDraft, setMessageDraft] = useState("");
  const tree = goal?.tree ?? null;
  const outline = goal?.goal.outline ?? null;
  const started = !!outline?.startedAt && tree !== null;
  const shaping = !!outline && !outline.startedAt;
  const [tab, setTab] = useState<"chat" | "plan">("chat");
  const planView = started && tab === "plan";
  const celebration = useCelebration(view, planView);
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [planIdea, setPlanIdea] = useState<string | undefined>();
  const [adding, setAdding] = useState(false);
  const treeActions = useTreeActions(goal);
  const blocked = startBlocked(view);
  const openPlan = (key?: string | null, idea?: string) => {
    if (key !== undefined) setPlanKey(key);
    setPlanIdea(idea);
    setTab("plan");
  };
  const finished = goal?.goal.stage === "done";
  const paused = goal?.goal.stage === "paused";
  const showPanel = goal !== null && !planView && panelOpen;
  const reading = chat.kind !== "free" && !sidebar;
  const active = openCardId && lastCard?.id === openCardId ? lastCard : null;
  const lesson = useMemo(() => {
    if (!active || active.kind !== "check" || active.isFinalTask || goal?.goal.stage !== "teach") return null;
    const message = messages.findLast((m) => m.parts.some((p) => p.type === "card" && p.card.id === active.id));
    if (!message) return null;
    const index = message.parts.findIndex((p) => p.type === "card" && p.card.id === active.id);
    const start = lessonBefore(message, index);
    if (!start) return null;
    const claimId = active.claimIds[0];
    const title = tree ? Object.values(tree.branches).flat().find((i) => i.id === claimId)?.name : undefined;
    return { start, messageId: message.id, title: title ?? "Lesson", milestone: tree?.milestones.find((m) => m.state === "current")?.name };
  }, [active, messages, goal?.goal.stage, tree]);

  const last = messages.at(-1);
  const liveId = streaming?.text.trim() && streaming.messageId === last?.id ? last.id : null;
  const lessonStart = lesson?.messageId === last?.id ? lesson?.start : undefined;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) {
      readingReply.current = null;
      stick.current = true;
      return;
    }
    const content = el.firstElementChild as HTMLElement;
    if (readingReply.current && readingReply.current.id !== last?.id) {
      readingReply.current = null;
      content.style.minHeight = "";
      el.style.overflowAnchor = "";
    }
    if (readingReply.current) return;
    if (liveId) {
      const first = document.getElementById(liveId)?.querySelector("[data-lesson-part]");
      if (!first) return;
      // Browser anchoring would apply the title adjustment a second time.
      el.style.overflowAnchor = "none";
      if (stick.current && (!jump || jumped.current === jump)) revealReply(el, first);
      readingReply.current = { id: liveId, restore: trackReply(el, first) };
      return;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [last?.id, liveId, planView, jump]);

  useLayoutEffect(() => {
    if (planView || !jump) {
      jumped.current = null;
      return;
    }
    if (!notesReady || jumped.current === jump) return;
    const target = document.getElementById(jump);
    if (!target || !scroller.current?.contains(target)) return;
    jumped.current = jump;
    stick.current = false;
    target.scrollIntoView({ block: "start" });
  }, [jump, planView, notesReady]);

  // Start at the explanation while preserving direct Library links and scroll position on refetch.
  useLayoutEffect(() => {
    if (!openCardId || planView || !notesReady || (jump && !stick.current)) return;
    if (lesson && !lessonStart) return;
    const reply = readingReply.current;
    if (reply && !lessonStart) return;
    if (lessonStart) {
      const first = scroller.current?.querySelector<HTMLElement>("[data-current-lesson]");
      if (first) {
        stick.current = false;
        const body = first.querySelector("[data-lesson-heading] + *");
        if (reply && body) reply.restore(body);
        else first.scrollIntoView({ block: "start" });
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && focused.closest("[data-card-id]") && focused.getBoundingClientRect().top > window.innerHeight) {
          first.focus({ preventScroll: true });
        }
        return;
      }
    }
    const t = setTimeout(() => {
      const target = document.querySelector("[data-measure-actions]") ?? document.querySelector(`[data-card-id="${openCardId}"]`);
      target?.scrollIntoView({ block: "end", behavior: "smooth" });
    }, 80);
    return () => clearTimeout(t);
  }, [openCardId, lessonStart, planView, notesReady]);

  // Math fonts and images grow the transcript late; stay pinned while following.
  useEffect(() => {
    const el = scroller.current;
    const content = el?.firstElementChild;
    if (!el || !content) return;
    const ro = new ResizeObserver(() => {
      if (stick.current && !readingReply.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [planView]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 2;
  };

  const act = useAction((p: () => Promise<unknown>) => p());
  const answer = (cardId: string) => (a: CardAnswer) => {
    stick.current = true;
    return rpc("chats.answerCard", { chatId: chat.id, cardId, answer: a });
  };

  // Cleared once the learner's message shows, on a failure, or after 8s if a refresh was missed.
  const userCount = useMemo(() => messages.filter((m) => m.role === "user").length, [messages]);
  const [sendingFrom, setSendingFrom] = useState<number | null>(null);
  useEffect(() => {
    if (sendingFrom === null) return;
    if (userCount > sendingFrom) {
      setSendingFrom(null);
      return;
    }
    const t = setTimeout(() => setSendingFrom(null), 8000);
    return () => clearTimeout(t);
  }, [sendingFrom, userCount]);
  // A ref, taken before React re-renders: a chip and Start in one frame can't both go.
  const inFlight = useRef(false);
  useEffect(() => {
    if (sendingFrom === null) inFlight.current = false;
  }, [sendingFrom]);
  const learnerSends = useAction((action: () => Promise<unknown>) => action());
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSendingFrom(userCount);
    if (await learnerSends.run(action)) return true;
    inFlight.current = false;
    setSendingFrom(null);
    return false;
  };
  const send = (text: string) => {
    stick.current = true;
    return run(() =>
      rpc("chats.send", {
        chatId: chat.id,
        text,
        ...(shaping && goal ? { shaping: { revision: goal.goal.outlineRevision, leftOut: leftOutFor(goal.goal.id, goal.goal.outlineRevision, outline!.milestones) } } : {}),
      }),
    );
  };
  const sendNote = (text: string) => {
    stick.current = true;
    return run(() => rpc("chats.note", { chatId: chat.id, text }));
  };
  const lessonArea = useRef<HTMLDivElement>(null);
  const areaWidth = useWidth(lessonArea);
  const noteOpen = useNoteOpen();
  const [noteDraft] = useDraft(noteKey(chat.id));
  const tutorBusy = Boolean(job) || view.queued > 0;
  // The note is there from a lesson's first line until its answer is in.
  const hasNote = chat.kind !== "free" && (chat.kind !== "goal" || started) && !finished && !view.ended && (asking || tutorBusy || noteDraft.trim() !== "");
  const noteDocked = hasNote && noteOpen && !noteFits(areaWidth);
  // Closed, the note is a button in the corner: on a narrow window the last lines need room to scroll clear of it.
  const clearOfNote = hasNote && !noteOpen && areaWidth < 1080;
  const [focusSignal, setFocusSignal] = useState(0);
  const undone = new Set(view.undone);
  const lastUserIndex = messages.findLastIndex((m) => m.role === "user" && !undone.has(m.id));
  const shapingValue: Shaping = {
    busy: Boolean(job) || view.queued > 0 || sendingFrom !== null,
    send,
    run,
    focusComposer: () => setFocusSignal((n) => n + 1),
    repliedAfter: (messageId) => messages.findIndex((m) => m.id === messageId) < lastUserIndex,
    keysOf: (revision) => {
      for (const m of messages) for (const p of m.parts) if (p.type === "outline" && p.revision === revision) return new Set(p.outline.milestones.map((x) => x.key));
      return null;
    },
  };
  const resume = job || (paused && view.resume === "continue") ? null : view.resume;
  const latestMilestone = useMemo(() => {
    for (const m of messages.toReversed()) {
      const i = m.parts.findLastIndex((p) => p.type === "milestone");
      if (i >= 0) return `${m.id}:${i}`;
    }
    return null;
  }, [messages]);
  const lastHasMilestone = messages.at(-1)?.parts.some((p) => p.type === "milestone") ?? false;
  const showPausedBar = started && paused && !job && !lastHasMilestone;
  const streamingVisible =
    streaming !== null &&
    streaming.text.trim() !== "" &&
    (messages.find((m) => m.id === streaming.messageId)?.parts.length ?? 0) <= streaming.partIndex;

  const placeholder =
    chat.kind === "free"
      ? "Ask anything…"
      : openCardId
        ? "Answer in the card above, or ask a side question…"
        : shaping
          ? "Reply to the tutor, or say what to change…"
          : "Message your tutor…";

  const selectedMilestone = tree ? pickMilestone(tree, planKey) : null;
  const goalItems: MenuItem[] =
    started && tree
      ? [
          ...(!finished
            ? [
                {
                  label: "Add milestones…",
                  icon: <PlusCircle size={13} />,
                  onSelect: () => {
                    openPlan();
                    setAdding(true);
                  },
                },
              ]
            : []),
          ...(planView && !finished && selectedMilestone && selectedMilestone.state !== "reached"
            ? [{ label: `Drop ${selectedMilestone.name}…`, icon: <MinusCircle size={13} />, danger: true, onSelect: () => treeActions.askDrop(selectedMilestone.key) }]
            : []),
          ...(!finished ? [{ label: "Wrap up here…", icon: <Flag size={13} />, onSelect: treeActions.askWrapUp }] : []),
          ...(finished && goal?.goal.closedReason === "wrapped" ? [{ label: "Keep going", icon: <Play size={13} />, onSelect: () => void treeActions.keepGoing() }] : []),
        ]
      : [];
  const subtitle = started && tree ? (tree.kept === 0 ? null : `${tree.reached} of ${plural(tree.kept, "milestone")} reached`) : shaping ? "Shaping · nothing is learned until you start" : null;

  return (
    <ShapingContext.Provider value={shapingValue}>
      <div data-reading={reading || undefined} className="relative flex h-full min-h-0">
        <div className="flex min-w-0 flex-1 flex-col">
          <header className={cx("drag flex h-[52px] shrink-0 items-center gap-3 border-b border-line/70 px-5 max-md:h-14 max-md:gap-1.5 max-md:px-2", reading && !remote && !phone && "pl-[92px]")}>
            <NavButton />
            {chat.kind !== "free" && !phone && (
              <button
                type="button"
                className="no-drag grid size-8 shrink-0 place-items-center rounded-lg text-ink-2 hover:bg-raised pointer-coarse:size-10"
                aria-label={sidebar ? "Hide sidebar" : "Show sidebar"}
                aria-expanded={sidebar}
                title={sidebar ? "Hide sidebar" : "Show sidebar"}
                onClick={() => {
                  localStorage.setItem("lati.lesson.sidebar", sidebar ? "closed" : "open");
                  setSidebar(!sidebar);
                }}
              >
                <PanelLeft size={17} />
              </button>
            )}
            {rename.renaming ? (
              <form className="no-drag min-w-0 flex-1" onSubmit={rename.onSubmit}>
                <input
                  {...rename.inputProps}
                  className="w-full max-w-[420px] rounded-md border border-accent/70 bg-surface px-2 py-0.5 text-[13.5px] font-medium text-ink outline-none"
                />
              </form>
            ) : (
              <h1 className="no-drag min-w-0 truncate text-[13.5px] font-medium text-ink max-md:flex-1 max-md:text-[15px]" onDoubleClick={() => rename.start()} title="Double-click to rename">
                {chat.title}
              </h1>
            )}
            {chat.kind !== "goal" && <span className="shrink-0 rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink-3 capitalize max-md:hidden">{chat.kind === "free" ? "chat" : chat.kind}</span>}
            {started && (
              <div role="tablist" aria-label="View" className="no-drag ml-1 flex shrink-0 gap-0.5 rounded-lg bg-raised p-0.5 max-md:ml-0">
                {(["chat", "plan"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => (t === "plan" ? openPlan() : setTab("chat"))}
                    className={cx("rounded-md px-3 py-0.5 text-[12.5px] capitalize transition max-md:px-2.5 max-md:text-[13px] pointer-coarse:min-h-10", tab === t ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-ink-2 hover:text-ink")}
                  >
                    {t === "chat" ? "Lesson" : "Plan"}
                  </button>
                ))}
              </div>
            )}
            <span className="min-w-0 flex-1 max-md:hidden" />
            {subtitle && !reading && !planView && <span className="hidden min-w-0 truncate text-[12px] text-ink-3 md:block">{subtitle}</span>}
            {goal && !planView && !(phone && started) && (
              <button
                type="button"
                onClick={() => setPanelOpen(!showPanel)}
                className={cx("no-drag grid size-7 shrink-0 place-items-center rounded-md transition hover:bg-ink/5 max-md:size-10 pointer-coarse:size-10", showPanel ? "text-ink" : "text-ink-3")}
                title={showPanel ? "Hide goal progress" : "Show goal progress"}
                aria-pressed={showPanel}
              >
                <PanelRight size={16} />
              </button>
            )}
            <div className="no-drag relative shrink-0">
              <button
                type="button"
                ref={menuButton}
                onClick={(e) => setMenu(menu ? null : anchorBelow(e.currentTarget))}
                aria-label="Chat actions"
                aria-haspopup="menu"
                aria-expanded={menu !== null}
                className={cx("grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink max-md:size-10 pointer-coarse:size-10", menu && "bg-ink/5 text-ink")}
                title="Rename, copy ID, delete"
              >
                <MoreHorizontal size={16} />
              </button>
              {menu && (
                <Menu
                  anchor={menu}
                  label={chat.title}
                  items={[
                    ...(asking && !planView ? [{ label: "Message tutor…", onSelect: () => setWriting(true) }] : []),
                    ...(phone && started && !planView ? [{ label: "Goal progress", icon: <PanelRight size={13} />, onSelect: () => setPanelOpen(true) }] : []),
                    ...(goalItems.length ? [...goalItems, "separator" as const] : []),
                    ...actions.itemsFor({ ...chat, running: Boolean(job) }, rename.start),
                  ]}
                  onClose={() => setMenu(null)}
                />
              )}
              {actions.dialog}
            </div>
            {treeActions.dialog}
          </header>

          {planView && tree ? (
            <TreePlan onLesson={() => setTab("chat")} view={view} tree={tree} actions={treeActions} selected={planKey} initialIdea={planIdea} onSelect={setPlanKey} adding={adding} onAdding={setAdding} />
          ) : (
            <>
              {chat.kind !== "free" && !finished && !view.ended && <SessionBar chatId={chat.id} busy={!!job || view.queued > 0} card={lastCard?.id === openCardId ? lastCard : null} />}
              <div ref={lessonArea} className="relative flex min-h-0 flex-1 flex-col">
              <div data-transcript ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
                <div className={cx("mx-auto max-w-[720px] px-6 pt-6 max-md:px-4 max-md:pt-4", clearOfNote ? "pb-24" : "pb-10")}>
                  {messages.length === 0 && !job && <EmptyChat kind={chat.kind} />}
                  {messages.map((m) => (
                    <div key={m.id} id={m.id} className="scroll-mt-4">
                      <MessageRow
                        message={m}
                        lesson={lesson}
                        streaming={streaming?.messageId === m.id && m.parts.length <= streaming.partIndex ? streaming.text : null}
                        openCardId={openCardId}
                        lastCardId={lastCardId}
                        running={Boolean(job)}
                        nextRound={chat.kind === "practice" && !view.ended && !job && !asking && view.queued === 0 && m.id === messages.at(-1)?.id}
                        onReading={(on) => {
                          stick.current = !on;
                          if (!on) requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
                        }}
                        onAnswer={answer}
                        onNextProblem={view.ended ? undefined : () => void act.run(() => rpc("chats.nextProblem", { chatId: chat.id }))}
                        onShowPlan={() => (started ? openPlan() : setPanelOpen(true))}
                        measureProgress={goal?.measure ? measureLabel(goal.measure) : null}
                        goal={goal}
                        tree={{ actions: treeActions, blocked, latest: latestMilestone, onOpenPlan: openPlan, lastCardId, celebration, preview: job?.preview }}
                      />
                      {m.role === "tutor" && annotations.data && m.parts.some((p) => p.type === "text" || p.type === "card" || (p.type === "outline" && p.outline.insight)) && (
                        <Annotation entry={byMessage.get(m.id) ?? { messageId: m.id, saved: false, note: "" }} reload={annotations.reload} />
                      )}
                    </div>
                  ))}
                  {finished && goal?.outcome && <DoneCard key={goal.goal.id} view={goal} outcome={goal.outcome} actions={treeActions} celebrate={celebration?.kind === "goal"} />}
                  {view.ended && (
                    <p className="mt-2 text-center text-[12.5px] text-ink-3">This session is over: its ideas were deleted from the map.</p>
                  )}
                  {goal?.goal.stage === "measure" && <MeasureActions key={goal.goal.id} goalId={goal.goal.id} asked={goal.measure?.asked ?? 0} />}
                  {job?.preview && !job.preview.learning && (
                    <div role="status" className="mt-3 rounded-xl border border-line bg-surface p-3">
                      <p className="text-xs font-medium text-ink-2">First feedback · {job.preview.verdict === "correct" ? "Correct" : job.preview.verdict === "partial" ? "Partly right" : "Not yet"}</p>
                      {job.preview.feedback && <Markdown text={job.preview.feedback} />}
                    </div>
                  )}
                  {job && <Activity jobId={job.id} label={streamingVisible ? "Writing" : (job.activity ?? "Thinking")} />}
                  {resume && (
                    <button
                      type="button"
                      onClick={() => void act.run(() => rpc("chats.retry", { chatId: chat.id }))}
                      className="tap mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] text-ink-2 transition hover:text-ink"
                    >
                      <RotateCw size={13} /> {resume === "retry" ? "Retry" : "Continue"}
                    </button>
                  )}
                </div>
              </div>
              {hasNote && (
                <LessonNote
                  chatId={chat.id}
                  cardId={active?.id ?? null}
                  reworks={!!active && canAdaptLesson(active) && goal?.goal.stage === "teach"}
                  busy={tutorBusy}
                  sending={sendingFrom !== null}
                  areaWidth={areaWidth}
                  onSend={sendNote}
                />
              )}
              </div>

              {writing && (
                <ConfirmDialog
                  title="Message your tutor"
                  tone="accent"
                  confirmLabel="Send"
                  busyLabel="Sending…"
                  onClose={() => setWriting(false)}
                  onConfirm={async () => {
                    if (!messageDraft.trim()) throw new Error("Write a message first.");
                    if (!(await send(messageDraft.trim()))) throw new Error("Wait for the previous message to send.");
                    setMessageDraft("");
                  }}
                  body={
                    <label>
                      Send a message in the lesson without submitting your answer.
                      <textarea
                        data-initial-focus
                        rows={4}
                        value={messageDraft}
                        onChange={(e) => setMessageDraft(e.target.value)}
                        className="mt-3 block w-full resize-y rounded-lg border border-line bg-canvas p-3 text-sm text-ink"
                      />
                    </label>
                  }
                />
              )}
              {(asking || noteDocked) && tutorBusy && (
                <button
                  type="button"
                  className="mx-auto mb-4 rounded-lg border border-line bg-surface px-4 py-2 text-sm max-md:mb-[max(1rem,env(safe-area-inset-bottom))] max-md:min-h-11"
                  onClick={() => void act.run(() => rpc("chats.cancel", { chatId: chat.id }))}
                >
                  Stop
                </button>
              )}
              <div hidden={asking || noteDocked} className="shrink-0 px-6 pb-5 max-md:px-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                <div className="mx-auto max-w-[720px]">
                  {showPausedBar && tree && <PausedBar tree={tree} actions={treeActions} blocked={blocked} onOpenPlan={() => openPlan()} />}
                  <Composer
                    placeholder={placeholder}
                    running={Boolean(job) || view.queued > 0}
                    sending={sendingFrom !== null}
                    focusSignal={focusSignal}
                    onStop={() => void act.run(() => rpc("chats.cancel", { chatId: chat.id }))}
                    onSend={send}
                    draftKey={chat.id}
                    // An open card takes focus itself, so its keys (A–D, 1–5, ⌘↵) work at once.
                    autoFocus={!asking && !job}
                    hint={view.queued > 0 ? `${view.queued} waiting until the tutor finishes` : job ? "The tutor is working. Messages wait their turn." : "Enter to send · Shift+Enter for a new line"}
                  />
                </div>
              </div>
            </>
          )}
        </div>
        {goal && showPanel && phone && <div className="absolute inset-0 z-10 bg-black/25 dark:bg-black/45" aria-hidden onClick={() => setPanelOpen(false)} />}
        {goal && showPanel && <GoalPanel view={goal} overlay={narrow} onClose={narrow ? () => setPanelOpen(false) : undefined} onOpenPlan={started ? (key) => openPlan(key) : undefined} />}
      </div>
    </ShapingContext.Provider>
  );
}

function measureLabel(m: { asked: number; more: number }): string | null {
  if (m.asked === 0) return null;
  return m.more === 0 ? `Question ${m.asked}` : `Question ${m.asked} · at most ${m.more} more`;
}

function MeasureActions({ goalId, asked }: { goalId: string; asked: number }) {
  const skip = useAction(() => rpc("goals.skipMeasure", { goalId }), "inline");
  return (
    <div data-measure-actions className="mt-3 mb-2 scroll-mb-4 text-[12.5px] text-ink-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span>New to this?</span>
        <button type="button" disabled={skip.busy} onClick={() => void skip.run()} className="text-ink-2 underline-offset-2 transition hover:text-ink hover:underline disabled:opacity-60">
          {asked > 1 ? "Skip the rest and start from the basics" : "Skip the questions and start from the basics"}
        </button>
      </div>
      {skip.error && <p className="mt-1.5 text-warn">{skip.error}</p>}
    </div>
  );
}

function EmptyChat({ kind }: { kind: ChatView["chat"]["kind"] }) {
  return (
    <div className="mt-16 text-center">
      <MessageSquare size={20} className="mx-auto text-ink-3" />
      <p className="mt-3 text-[14px] text-ink-2">{kind === "free" ? "Explore without a quiz. Ask for a worked example, an interactive chart or a step-by-step explanation." : "Nothing here yet."}</p>
    </div>
  );
}

function Activity({ jobId, label }: { jobId: string; label: string }) {
  const [started, setStarted] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => setStarted(Date.now()), [jobId]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.round((now - started) / 1000));
  return (
    <div className="mt-3 flex items-center gap-2.5 text-[13px]" role="status" aria-live="polite">
      <span className="flex items-end gap-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="typing-dot size-[5px] rounded-full bg-accent" style={{ animationDelay: `${i * 140}ms` }} />
        ))}
      </span>
      <span className="shimmer text-ink-2">{label}</span>
      <span className="text-[12px] text-ink-3 tabular-nums">{secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`}</span>
    </div>
  );
}

type LessonHeading = { start: string; title: string; milestone?: string | undefined } | null;

function MessageRow(props: {
  lesson: LessonHeading;
  message: Message;
  streaming: string | null;
  openCardId: string | null;
  lastCardId: string | null;
  running: boolean;
  nextRound: boolean;
  onReading: (reading: boolean) => void;
  onAnswer: (cardId: string) => (a: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  onShowPlan: () => void;
  measureProgress: string | null;
  goal: GoalView | null;
  tree: TreeProps;
}) {
  const { message } = props;
  if (message.role === "user") {
    return (
      <div className="rise my-4 flex justify-end">
        <div className="selectable max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3.5 py-2 text-[14px] leading-relaxed whitespace-pre-wrap text-ink max-md:text-[15px]">
          {message.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n")}
          {message.parts.map((p, i) =>
            p.type === "text" && p.source ? (
              <details key={i} className="mt-2 text-[13px] text-ink-2">
                <summary className="cursor-pointer">Study material</summary>
                <div className="max-h-64 overflow-auto pt-2">{p.source}</div>
              </details>
            ) : null,
          )}
        </div>
      </div>
    );
  }
  if (message.role === "system") {
    return (
      <div className="my-4 space-y-2">
        {message.parts.map((p, i) => (p.type === "notice" ? <Notice key={i} part={p} onShowPlan={props.onShowPlan} /> : null))}
      </div>
    );
  }
  return (
    <div className="my-4 space-y-3">
      {(props.streaming ? [...message.parts, { type: "text" as const, text: props.streaming }] : message.parts).map((p, i) => (
        <TutorPart
          live={i === message.parts.length}
          key={i}
          messageId={message.id}
          part={p}
          {...props}
          chatId={message.chatId}
          latest={props.tree.latest === `${message.id}:${i}`}
          lessonId={`${message.id}:${i}`}
          lessonStart={p.type === "card" ? lessonBefore(message, i) : null}
        />
      ))}
    </div>
  );
}

function BirthdayLesson({ text }: { text: string }) {
  // Break at a paragraph boundary only in plain prose, leaving lists and display math intact.
  const paragraphs = text.split("\n\n");
  const pair = paragraphs.findIndex((p) => /\bpairs\b/i.test(p));
  const split = /^(?:[-*>] |\d+\. )|\$\$/m.test(paragraphs.slice(0, pair + 1).join("\n\n")) ? paragraphs.length : pair + 1;
  return (
    <>
      <Markdown text={paragraphs.slice(0, split).join("\n\n")} />
      <PairFigure title="Counting birthday pairs" />
      {split < paragraphs.length && <Markdown text={paragraphs.slice(split).join("\n\n")} />}
    </>
  );
}

function TutorPart(props: {
  live: boolean;
  lesson: LessonHeading;
  part: MessagePart;
  messageId: string;
  chatId: string;
  openCardId: string | null;
  lastCardId: string | null;
  running: boolean;
  nextRound: boolean;
  onReading: (reading: boolean) => void;
  onAnswer: (cardId: string) => (a: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  measureProgress: string | null;
  goal: GoalView | null;
  tree: TreeProps;
  latest: boolean;
  lessonId: string;
  lessonStart: string | null;
}) {
  const { part, goal, lessonStart, chatId, messageId } = props;
  const place = useMemo(() => ({ chatId, messageId }), [chatId, messageId]);
  if (part.type === "text") {
    return (
      <div data-lesson-part={props.lessonId} data-current-lesson={props.lesson?.start === props.lessonId || undefined} tabIndex={props.lesson?.start === props.lessonId ? -1 : undefined}>
        {props.lesson?.start === props.lessonId && (
          <div data-lesson-heading className="mb-5">
            {props.lesson.milestone && props.lesson.milestone !== props.lesson.title && <p className="mb-2 text-[13px] text-ink-2">{props.lesson.milestone}</p>}
            <h2 className="reading-title">{props.lesson.title}</h2>
          </div>
        )}
        <LessonPlace.Provider value={props.live ? null : place}>
          {props.lesson?.start === props.lessonId && hasBirthdayExample(part.text) ? <BirthdayLesson text={part.text} /> : <Markdown text={part.text} className={props.live ? "caret" : ""} />}
        </LessonPlace.Provider>
      </div>
    );
  }
  if (part.type === "outline") return <OutlineCard part={part} goal={goal} messageId={props.messageId} />;
  if (part.type === "milestone") {
    const event = props.tree.celebration;
    return (
      <MilestoneCard
        part={part}
        goal={goal}
        latest={props.latest}
        actions={props.tree.actions}
        blocked={props.tree.blocked}
        celebrate={event?.kind === "milestone" && event.key === part.key}
        onOpenPlan={() => props.tree.onOpenPlan(part.key)}
      />
    );
  }
  if (part.type === "recall") return <RecallCard chatId={props.chatId} round={part.round} onNext={props.nextRound ? props.onNextProblem : undefined} onReading={props.onReading} />;
  if (part.type === "card") {
    const card: Card = part.card;
    const preview = props.tree.preview?.cardId === card.id ? props.tree.preview : undefined;
    const learned = card.learned;
    const id = card.claimIds[0];
    const inPlan = learned && goal?.tree?.branches[learned.branch]?.some((i) => i.id === id);
    return (
      <>
        <CardView
          card={card}
          chatId={props.chatId}
          active={card.id === props.openCardId || (card.kind === "problem" && card.id === props.lastCardId)}
          locked={props.running}
          progress={card.kind === "measure" ? props.measureProgress : null}
          onAnswer={props.onAnswer(card.id)}
          onNextProblem={props.onNextProblem}
          onBackToLesson={
            lessonStart && props.lesson?.start !== lessonStart ? () => document.querySelector(`[data-lesson-part="${lessonStart}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }) : undefined
          }
          // 3 is the design's rule (goal-tree.md); the server counts `capstone.misses`.
          onWrapUp={
            goal?.tree?.capstone && goal.tree.capstone.misses >= 3 && goal.goal.stage !== "done" && card.claimIds[0] === goal.goal.capstoneClaimId && card.id === props.tree.lastCardId
              ? props.tree.actions.askWrapUp
              : undefined
          }
        />
        {(learned || preview?.learning) && (
          <IdeaProgress card={card} event={props.tree.celebration} preview={preview} onPlan={inPlan ? () => props.tree.onOpenPlan(learned.branch, id) : undefined} />
        )}
      </>
    );
  }
  return <Notice part={part} />;
}

interface TreeProps {
  celebration: ReturnType<typeof useCelebration>;
  preview: NonNullable<ChatView["job"]>["preview"];
  actions: TreeActions;
  blocked: string | null;
  latest: string | null;
  onOpenPlan: (key?: string, idea?: string) => void;
  lastCardId: string | null;
}

function Notice({ part, onShowPlan }: { part: Extract<MessagePart, { type: "notice" }>; onShowPlan?: () => void }) {
  const Icon = part.tone === "warning" ? AlertTriangle : part.tone === "progress" ? Puzzle : Info;
  return (
    <div
      className={cx(
        "rise flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px]",
        part.tone === "warning" ? "bg-warn-soft text-warn" : part.tone === "progress" ? "bg-known-soft text-known" : "bg-raised text-ink-2",
      )}
    >
      <Icon size={14} className="mt-px shrink-0" />
      <span className="selectable">{part.text}</span>
      {part.action === "show-plan" && onShowPlan && (
        <button type="button" onClick={onShowPlan} className="tap-area ml-auto shrink-0 font-medium underline-offset-2 hover:underline">
          Show plan
        </button>
      )}
    </div>
  );
}

function lessonBefore(message: Message, cardIndex: number): string | null {
  let first: number | null = null;
  for (let i = cardIndex - 1; i >= 0; i--) {
    const type = message.parts[i]!.type;
    if (type === "card") break;
    if (type === "text") first = i;
  }
  return first === null ? null : `${message.id}:${first}`;
}

function findLastCard(messages: Message[]): Card | null {
  for (const m of messages.toReversed()) {
    for (const p of m.parts.toReversed()) if (p.type === "card") return p.card;
  }
  return null;
}
