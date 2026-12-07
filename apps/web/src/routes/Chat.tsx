import type { Card, CardAnswer, ChatView, GoalView, Message, MessagePart, ServerEvent } from "@lati/contracts";
import { useParams } from "@tanstack/react-router";
import { AlertTriangle, Flag, Info, MinusCircle, MoreHorizontal, PanelRight, Play, PlusCircle, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CardView } from "../components/CardView.tsx";
import { useChatActions, useRename } from "../components/ChatActions.tsx";
import { anchorBelow, Menu, type MenuAnchor, type MenuItem } from "../components/Menu.tsx";
import { Composer } from "../components/Composer.tsx";
import { burndownStatus } from "../components/Burndown.tsx";
import { GoalPanel } from "../components/GoalPanel.tsx";
import { DoneCard } from "../components/DoneCard.tsx";
import { MilestoneCard, PausedBar } from "../components/MilestoneCard.tsx";
import { leftOutFor, OutlineCard, ShapingContext, type Shaping } from "../components/OutlineCard.tsx";
import { PlanCard } from "../components/PlanCard.tsx";
import { startBlocked, useTreeActions, type TreeActions } from "../components/TreeActions.tsx";
import { TreePlan } from "../components/TreePlan.tsx";
import { cx } from "../lib/format.ts";
import { Markdown } from "../lib/markdown.tsx";
import { shortDay } from "../lib/dates.ts";
import { rpc, useAction, useRpc, useServerEvent } from "../lib/rpc.ts";
import { plural, selectedMilestone as pickMilestone } from "../lib/tree.ts";
import { useNarrow } from "../lib/useNarrow.ts";

interface Streaming {
  messageId: string;
  partIndex: number;
  text: string;
}

export function ChatPage() {
  const { chatId } = useParams({ from: "/chat/$chatId" });
  const { data, error, reload } = useRpc("chats.get", { chatId }, (e) => (e.type === "chat.changed" && e.chatId === chatId) || e.type === "graph.changed");
  // The target falls continuously and "today" is a local day: refresh every few minutes while the window is
  // visible (so a goal left open never shows a stale status, including across midnight), and on coming back.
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
  // Open chat = read chat: clear its unread dot whenever new messages land while it's on screen.
  const lastMessageId = data?.messages.at(-1)?.id;
  useEffect(() => {
    if (data) void rpc("chats.read", { chatId }).catch(() => {});
  }, [chatId, lastMessageId, Boolean(data)]);

  // A refetch that fails (the chat was just deleted, and the app is on its way Home) keeps what's on screen.
  if (error && !data) return <div className="grid h-full place-items-center text-ink-2">{error}</div>;
  if (!data) return <div className="drag h-[52px]" />;
  // Keyed by chat: nothing in progress (a rename, a menu) carries over to the next chat.
  return <ChatBody key={chatId} view={data} streaming={streaming} />;
}

function ChatBody({ view, streaming }: { view: ChatView; streaming: Streaming | null }) {
  const { chat, messages, job, goal } = view;
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const openCardId = view.openCardId;
  const lastCardId = useMemo(() => findLastCard(messages)?.id ?? null, [messages]);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  const actions = useChatActions();
  const menuButton = useRef<HTMLButtonElement>(null);
  // Finished from the keyboard, focus goes to the "···" that offers Rename.
  const rename = useRename(chat, () => menuButton.current);
  const narrow = useNarrow(1100);
  const [panelOpen, setPanelOpen] = useState<boolean | null>(null);
  // A tree goal once started: Chat | Plan. Plan replaces the transcript with the tree.
  const tree = goal?.tree ?? null;
  const outline = goal?.goal.outline ?? null;
  const started = !!outline?.startedAt && tree !== null;
  const shaping = !!outline && !outline.startedAt;
  const [tab, setTab] = useState<"chat" | "plan">("chat");
  const planView = started && tab === "plan";
  const [planKey, setPlanKey] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const treeActions = useTreeActions(goal);
  const blocked = startBlocked(view);
  const openPlan = (key?: string | null) => {
    if (key !== undefined) setPlanKey(key);
    setTab("plan");
  };
  const finished = goal?.goal.stage === "done";
  const paused = goal?.goal.stage === "paused";
  const showPanel = goal !== null && !planView && (panelOpen ?? !narrow);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, streaming, job?.activity, planView]);

  // A new card to answer is always brought fully into view.
  useEffect(() => {
    if (!openCardId) return;
    const t = setTimeout(() => {
      // While measuring, the skip / change-scope links under the card come into view with it.
      const target = document.querySelector("[data-measure-actions]") ?? document.querySelector(`[data-card-id="${openCardId}"]`);
      target?.scrollIntoView({ block: "end", behavior: "smooth" });
    }, 80);
    return () => clearTimeout(t);
  }, [openCardId]);

  // Late layout (math fonts, images) grows the transcript; stay pinned to the bottom while following.
  useEffect(() => {
    const el = scroller.current;
    const content = el?.firstElementChild;
    if (!el || !content) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
    // The transcript is remounted on coming back from the Plan tab.
  }, [planView]);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const answer = (cardId: string) => (a: CardAnswer) => rpc("chats.answerCard", { chatId: chat.id, cardId, answer: a });

  // Sending: from a send (or Start) until the learner's new message shows, so nothing is sent twice in between. A
  // failure clears it at once; a missed refresh, after a few seconds.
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
  // Taken at once, before React re-renders: a double click or a chip and Start in one frame can't both go.
  const inFlight = useRef(false);
  useEffect(() => {
    if (sendingFrom === null) inFlight.current = false;
  }, [sendingFrom]);
  // A second press while one is in flight does nothing (the first is on its way) and says so: false.
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSendingFrom(userCount);
    try {
      await action();
      return true;
    } catch (e) {
      inFlight.current = false;
      setSendingFrom(null);
      throw e;
    }
  };
  const send = (text: string) =>
    run(() =>
      rpc("chats.send", {
        chatId: chat.id,
        text,
        // While shaping, the message says which card it answers and what was unticked on it.
        ...(shaping && goal ? { shaping: { revision: goal.goal.outlineRevision, leftOut: leftOutFor(goal.goal.id, goal.goal.outlineRevision, outline!.milestones) } } : {}),
      }),
    );
  const [focusSignal, setFocusSignal] = useState(0);
  // A reply that was stopped or failed got no answer: the card's answers come back.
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
  // Paused, a tree goal waits for the learner to pick what's next: never a Continue.
  const resume = job || (paused && view.resume === "continue") ? null : view.resume;
  // Only the latest milestone card can still offer the next step.
  const latestMilestone = useMemo(() => {
    for (const m of messages.toReversed()) {
      const i = m.parts.findLastIndex((p) => p.type === "milestone");
      if (i >= 0) return `${m.id}:${i}`;
    }
    return null;
  }, [messages]);
  // The paused bar stays out of the way while the card that says the same is the last thing in the chat.
  const lastHasMilestone = messages.at(-1)?.parts.some((p) => p.type === "milestone") ?? false;
  const showPausedBar = started && paused && !job && !lastHasMilestone;
  // Show what the tutor is doing whenever no streamed text is actually on screen (e.g. during a search or a card).
  const streamingVisible =
    streaming !== null &&
    streaming.text.trim() !== "" &&
    (messages.find((m) => m.id === streaming.messageId)?.parts.length ?? 0) <= streaming.partIndex;

  const placeholder =
    chat.kind === "free"
      ? "Ask anything…"
      : openCardId
        ? "Answer in the card above, or ask a side question…"
        : goal?.goal.stage === "plan"
          ? "Ask about the plan…"
          : shaping
            ? "Reply to the tutor, or say what to change…"
            : "Message your tutor…";

  // The milestone the Plan shows (a dropped pick falls back to the same default), so Drop names what's on screen.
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
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex h-[52px] shrink-0 items-center gap-3 border-b border-line/70 px-5">
          {rename.renaming ? (
            <form className="no-drag min-w-0 flex-1" onSubmit={rename.onSubmit}>
              <input
                {...rename.inputProps}
                className="w-full max-w-[420px] rounded-md border border-accent/70 bg-surface px-2 py-0.5 text-[13.5px] font-medium text-ink outline-none"
              />
            </form>
          ) : (
            <h1 className="no-drag min-w-0 truncate text-[13.5px] font-medium text-ink" onDoubleClick={() => rename.start()} title="Double-click to rename">
              {chat.title}
            </h1>
          )}
          {chat.kind !== "goal" && <span className="rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink-3 capitalize">{chat.kind === "free" ? "chat" : chat.kind}</span>}
          {started && (
            <div role="tablist" aria-label="View" className="no-drag ml-1 flex shrink-0 gap-0.5 rounded-lg bg-raised p-0.5">
              {(["chat", "plan"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="tab"
                  aria-selected={tab === t}
                  onClick={() => setTab(t)}
                  className={cx("rounded-md px-3 py-0.5 text-[12.5px] capitalize transition", tab === t ? "bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-ink-2 hover:text-ink")}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          <span className="min-w-0 flex-1" />
          {subtitle && <span className="hidden min-w-0 truncate text-[12px] text-ink-3 md:block">{subtitle}</span>}
          {/* With the panel hidden (narrow windows), where the goal stands stays in view and opens it. */}
          {goal?.burndown && !showPanel && (
            <button
              type="button"
              onClick={() => setPanelOpen(true)}
              className="no-drag inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-2 transition hover:border-line-strong hover:text-ink"
              title="Show goal progress"
            >
              <span className="size-1.5 rounded-full bg-[var(--chart-left)]" />
              {burndownStatus(goal.burndown, goal.goal.stage === "done")}
              {goal.goal.endDate && goal.goal.stage !== "done" && !goal.burndown.overdue && goal.burndown.left > 0 && <span className="text-ink-3">· {shortDay(goal.goal.endDate)}</span>}
            </button>
          )}
          {goal && !planView && (
            <button
              type="button"
              onClick={() => setPanelOpen(!showPanel)}
              className={cx("no-drag grid size-7 place-items-center rounded-md transition hover:bg-ink/5", showPanel ? "text-ink" : "text-ink-3")}
              title={showPanel ? "Hide goal progress" : "Show goal progress"}
              aria-pressed={showPanel}
            >
              <PanelRight size={16} />
            </button>
          )}
          <div className="no-drag relative">
            <button
              type="button"
              ref={menuButton}
              onClick={(e) => setMenu(menu ? null : anchorBelow(e.currentTarget))}
              aria-label="Chat actions"
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              className={cx("grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink", menu && "bg-ink/5 text-ink")}
              title="Rename, copy ID, delete"
            >
              <MoreHorizontal size={16} />
            </button>
            {menu && (
              <Menu
                anchor={menu}
                label={chat.title}
                items={[...(goalItems.length ? [...goalItems, "separator" as const] : []), ...actions.itemsFor({ ...chat, running: Boolean(job) }, rename.start)]}
                onClose={() => setMenu(null)}
              />
            )}
            {actions.dialog}
          </div>
          {treeActions.dialog}
        </header>

        {planView && tree ? (
          <TreePlan view={view} tree={tree} actions={treeActions} selected={planKey} onSelect={setPlanKey} adding={adding} onAdding={setAdding} />
        ) : (
          <>
            <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-[720px] px-6 pt-6 pb-10">
                {messages.length === 0 && !job && <EmptyChat kind={chat.kind} />}
                {messages.map((m) => (
                  <MessageRow
                    key={m.id}
                    message={m}
                    streaming={streaming?.messageId === m.id && m.parts.length <= streaming.partIndex ? streaming.text : null}
                    openCardId={openCardId}
                    lastCardId={lastCardId}
                    running={Boolean(job)}
                    onAnswer={answer}
                    onNextProblem={view.ended ? undefined : () => void rpc("chats.nextProblem", { chatId: chat.id })}
                    onShowPlan={() => (started ? openPlan() : goal?.goal.stage === "plan" ? document.querySelector("[data-plan-card]")?.scrollIntoView({ block: "center", behavior: "smooth" }) : setPanelOpen(true))}
                    measureProgress={goal?.measure ? measureLabel(goal.measure) : null}
                    goal={goal}
                    oldGoal={!outline}
                    tree={{ actions: treeActions, blocked, latest: latestMilestone, onOpenPlan: () => openPlan(), lastCardId }}
                  />
                ))}
                {finished && goal?.outcome && <DoneCard key={goal.goal.id} view={goal} actions={treeActions} />}
                {goal?.goal.stage === "plan" && !outline && (
                  <div data-plan-card>
                    <PlanCard key={goal.goal.id} view={goal} onShowPath={showPanel ? undefined : () => setPanelOpen(true)} scope={<ScopeChange key={goal.goal.id} goalId={goal.goal.id} disabled={Boolean(job)} />} />
                  </div>
                )}
                {view.ended && (
                  <p className="mt-2 text-center text-[12.5px] text-ink-3">This session is over: its ideas were deleted from the map.</p>
                )}
                {goal?.goal.stage === "measure" && <MeasureActions key={goal.goal.id} goalId={goal.goal.id} asked={goal.measure?.asked ?? 0} busy={Boolean(job)} rescope={!outline} />}
                {/* While the tutor works, this line stays: what it's doing and for how long, even as text streams in. */}
                {job && <Activity jobId={job.id} label={streamingVisible ? "Writing" : (job.activity ?? "Thinking")} />}
                {resume && (
                  <button
                    type="button"
                    onClick={() => void rpc("chats.retry", { chatId: chat.id })}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] text-ink-2 transition hover:text-ink"
                  >
                    <RotateCw size={13} /> {resume === "retry" ? "Retry" : "Continue"}
                  </button>
                )}
              </div>
            </div>

            <div className="shrink-0 px-6 pb-5">
              <div className="mx-auto max-w-[720px]">
                {showPausedBar && tree && <PausedBar tree={tree} actions={treeActions} blocked={blocked} onOpenPlan={() => openPlan()} />}
                <Composer
                  placeholder={placeholder}
                  running={Boolean(job) || view.queued > 0}
                  sending={sendingFrom !== null}
                  focusSignal={focusSignal}
                  onStop={() => void rpc("chats.cancel", { chatId: chat.id })}
                  onSend={send}
                  // The chat box takes focus only when there's nothing to answer and the tutor is idle; an open card
                  // takes it itself, so the card's keys (A–D, 1–5, ⌘↵) work at once.
                  autoFocus={!openCardId && !job}
                  hint={view.queued > 0 ? `${view.queued} waiting until the tutor finishes` : job ? "The tutor is working. Messages wait their turn." : "Enter to send · Shift+Enter for a new line"}
                />
              </div>
            </div>
          </>
        )}
      </div>
      {goal && showPanel && <GoalPanel view={goal} overlay={narrow} onClose={narrow ? () => setPanelOpen(false) : undefined} onOpenPlan={started ? (key) => openPlan(key) : undefined} />}
    </div>
    </ShapingContext.Provider>
  );
}

/** "Question 2 · at most 3 more" (quick questions; a written one can still follow on the goal itself). */
function measureLabel(m: { asked: number; more: number }): string | null {
  if (m.asked === 0) return null;
  return m.more === 0 ? `Question ${m.asked}` : `Question ${m.asked} · at most ${m.more} more`;
}

/**
 * While measuring: skip the rest ("New to this?") or redraft with a different scope ("Not what you meant?"). Both are
 * quiet links under the transcript, so answering stays the obvious thing to do.
 */
function MeasureActions({ goalId, asked, busy, rescope }: { goalId: string; asked: number; busy: boolean; rescope: boolean }) {
  const skip = useAction(() => rpc("goals.skipMeasure", { goalId }));
  return (
    <div data-measure-actions className="mt-3 mb-2 scroll-mb-4 text-[12.5px] text-ink-3">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="mr-4 inline-flex items-center gap-1.5">
        <span>New to this?</span>
        <button type="button" disabled={skip.busy} onClick={() => void skip.run()} className={LINK}>
          {asked > 1 ? "Skip the rest and start from the basics" : "Skip the questions and start from the basics"}
        </button>
        </span>
        {/* A tree goal is changed from its Plan tab, not redrafted. */}
        {rescope && <ScopeChange goalId={goalId} disabled={busy} inline />}
      </div>
      {skip.error && <p className="mt-1.5 text-warn">{skip.error}</p>}
    </div>
  );
}

const LINK = "text-[12.5px] text-ink-2 underline-offset-2 transition hover:text-ink hover:underline disabled:opacity-60";

/**
 * "Not what you meant? Change the scope": a small panel to say what the goal should cover instead (before teaching,
 * goals from before trees). Sending it redoes the goal as an outline of milestones: the old draft goes, what's known
 * stays in the graph. It stops the tutor's step in flight, quietly.
 */
function ScopeChange({ goalId, disabled = false, inline = false }: { goalId: string; disabled?: boolean; inline?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const rescope = useAction((t: string) => rpc("goals.rescope", { goalId, text: t }));
  if (!open) {
    return (
      <span className={cx("inline-flex items-center gap-1.5 text-[12.5px] text-ink-3", !inline && "mt-3")}>
        Not what you meant?
        <button type="button" onClick={() => setOpen(true)} className={LINK} title={disabled ? "Redoing it stops what the tutor is doing now" : "Redo this goal as an outline of milestones"}>
          Redo as milestones…
        </button>
      </span>
    );
  }
  return (
    <form
      className="mt-2 basis-full rounded-xl border border-line bg-surface p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void rescope.run(text.trim());
      }}
    >
      <label className="text-[11px] font-medium tracking-wide text-ink-2 uppercase" htmlFor={`scope-${goalId}`}>
        Redo as milestones
      </label>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          id={`scope-${goalId}`}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          placeholder="What should the milestones cover? e.g. just the math, not the history"
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-1.5 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-line-strong"
        />
        <button
          type="submit"
          disabled={!text.trim() || rescope.busy}
          className="rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink transition hover:bg-raised disabled:opacity-60"
        >
          {rescope.busy ? "Redoing…" : "Redo as milestones"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={LINK}>
          Cancel
        </button>
      </div>
      <p className="mt-1.5 text-[11.5px] text-ink-2">Lati outlines this goal again as milestones. What you've shown stays in your graph.</p>
      {rescope.error && <p className="mt-1.5 text-[12px] text-warn">{rescope.error}</p>}
    </form>
  );
}

function EmptyChat({ kind }: { kind: ChatView["chat"]["kind"] }) {
  return (
    <div className="mt-16 text-center">
      <Sparkles size={20} className="mx-auto text-ink-3" />
      <p className="mt-3 text-[14px] text-ink-2">{kind === "free" ? "Ask your tutor anything. It can see your knowledge graph." : "Nothing here yet."}</p>
    </div>
  );
}

function Activity({ jobId, label }: { jobId: string; label: string }) {
  // Elapsed time for this job, counted from when this view first saw it.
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

function MessageRow(props: {
  message: Message;
  streaming: string | null;
  openCardId: string | null;
  lastCardId: string | null;
  running: boolean;
  onAnswer: (cardId: string) => (a: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  onShowPlan: () => void;
  measureProgress: string | null;
  goal: GoalView | null;
  oldGoal: boolean;
  tree: TreeProps;
}) {
  const { message } = props;
  if (message.role === "user") {
    return (
      <div className="rise my-4 flex justify-end">
        <div className="selectable max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3.5 py-2 text-[14px] leading-relaxed whitespace-pre-wrap text-ink">
          {message.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n")}
        </div>
      </div>
    );
  }
  if (message.role === "system") {
    return (
      <div className="my-4">
        {message.parts.map((p, i) => (p.type === "notice" ? <Notice key={i} part={p} onShowPlan={props.onShowPlan} /> : null))}
      </div>
    );
  }
  return (
    <div className="my-4 space-y-3">
      {message.parts.map((p, i) => (
        <TutorPart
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
      {props.streaming && <Markdown text={props.streaming} className="caret" />}
    </div>
  );
}

function TutorPart(props: {
  part: MessagePart;
  messageId: string;
  chatId: string;
  openCardId: string | null;
  lastCardId: string | null;
  running: boolean;
  onAnswer: (cardId: string) => (a: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  measureProgress: string | null;
  goal: GoalView | null;
  oldGoal: boolean;
  tree: TreeProps;
  latest: boolean;
  /** This part, as "messageId:partIndex": a text part is marked with it, for "Back to the lesson". */
  lessonId: string;
  /** A card's lesson: the first of the tutor's text parts above it in this message, or null. */
  lessonStart: string | null;
}) {
  const { part, goal, lessonStart } = props;
  if (part.type === "text") {
    return (
      <div data-lesson-part={props.lessonId}>
        <Markdown text={part.text} />
      </div>
    );
  }
  // Retired: the areas picker of goals from before trees.
  if (part.type === "scope") return null;
  if (part.type === "outline") return <OutlineCard part={part} goal={goal} messageId={props.messageId} />;
  if (part.type === "milestone") {
    return <MilestoneCard part={part} goal={goal} latest={props.latest} actions={props.tree.actions} blocked={props.tree.blocked} onOpenPlan={props.tree.onOpenPlan} />;
  }
  if (part.type === "card") {
    const card: Card = part.card;
    return (
      <CardView
        card={card}
        chatId={props.chatId}
        active={card.id === props.openCardId || (card.kind === "problem" && card.id === props.lastCardId)}
        // While the tutor works (say, on a side question) the form stays, with what they've typed; only sending waits.
        locked={props.running}
        progress={card.kind === "measure" ? props.measureProgress : null}
        onAnswer={props.onAnswer(card.id)}
        onNextProblem={props.onNextProblem}
        oldGoal={props.oldGoal}
        onBackToLesson={
          lessonStart ? () => document.querySelector(`[data-lesson-part="${lessonStart}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }) : undefined
        }
        // The final task, missed three times: Wrap up is offered right there, quietly. 3 is the design's rule
        // (goal-tree.md: "after 3 misses"), counted by the server as `capstone.misses`; keep them in step.
        onWrapUp={
          goal?.tree?.capstone && goal.tree.capstone.misses >= 3 && goal.goal.stage !== "done" && card.claimIds[0] === goal.goal.capstoneClaimId && card.id === props.tree.lastCardId
            ? props.tree.actions.askWrapUp
            : undefined
        }
      />
    );
  }
  return <Notice part={part} />;
}

interface TreeProps {
  actions: TreeActions;
  blocked: string | null;
  /** The latest milestone part, as "messageId:partIndex". */
  latest: string | null;
  onOpenPlan: () => void;
  lastCardId: string | null;
}

function Notice({ part, onShowPlan }: { part: Extract<MessagePart, { type: "notice" }>; onShowPlan?: () => void }) {
  const Icon = part.tone === "warning" ? AlertTriangle : part.tone === "progress" ? Sparkles : Info;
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
        <button type="button" onClick={onShowPlan} className="ml-auto shrink-0 font-medium underline-offset-2 hover:underline">
          Show plan
        </button>
      )}
    </div>
  );
}

/** The first text part of the run just above a card in its message (its lesson), as "messageId:partIndex". */
function lessonBefore(message: Message, cardIndex: number): string | null {
  let first: number | null = null;
  for (let i = cardIndex - 1; i >= 0; i--) {
    const type = message.parts[i]!.type;
    // The lesson for this card starts after any card before it.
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
