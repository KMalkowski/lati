import type { Card, CardAnswer, ChatView, GoalView, Message, MessagePart, ServerEvent } from "@lati/contracts";
import { useParams } from "@tanstack/react-router";
import { AlertTriangle, Info, MoreHorizontal, PanelRight, RotateCw, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CardView } from "../components/CardView.tsx";
import { useChatActions, useRename } from "../components/ChatActions.tsx";
import { anchorBelow, Menu, type MenuAnchor } from "../components/Menu.tsx";
import { Composer } from "../components/Composer.tsx";
import { burndownStatus } from "../components/Burndown.tsx";
import { GoalPanel } from "../components/GoalPanel.tsx";
import { DoneCard } from "../components/DoneCard.tsx";
import { PlanCard } from "../components/PlanCard.tsx";
import { ScopeCard } from "../components/ScopeCard.tsx";
import { cx } from "../lib/format.ts";
import { Markdown } from "../lib/markdown.tsx";
import { shortDay } from "../lib/dates.ts";
import { rpc, useAction, useRpc, useServerEvent } from "../lib/rpc.ts";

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
  const showPanel = goal !== null && (panelOpen ?? !narrow);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, streaming, job?.activity]);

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
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const answer = (cardId: string) => (a: CardAnswer) => rpc("chats.answerCard", { chatId: chat.id, cardId, answer: a });
  const resume = job ? null : view.resume;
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
          : goal?.goal.stage === "draft" && goal.goal.scope && !goal.goal.scope.confirmedAt
            ? "Or say what to change… (\"just typography\", \"add accessibility\")"
            : "Message your tutor…";

  return (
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
          {/* With the panel hidden (narrow windows), where the goal stands stays in view and opens it. */}
          {goal?.burndown && !showPanel && (
            <button
              type="button"
              onClick={() => setPanelOpen(true)}
              className="no-drag ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-2 transition hover:border-line-strong hover:text-ink"
              title="Show goal progress"
            >
              <span className="size-1.5 rounded-full bg-[var(--chart-left)]" />
              {burndownStatus(goal.burndown, goal.goal.stage === "done")}
              {goal.goal.endDate && goal.goal.stage !== "done" && !goal.burndown.overdue && goal.burndown.left > 0 && <span className="text-ink-3">· {shortDay(goal.goal.endDate)}</span>}
            </button>
          )}
          {goal && (
            <button
              type="button"
              onClick={() => setPanelOpen(!showPanel)}
              className={cx("no-drag grid size-7 place-items-center rounded-md transition hover:bg-ink/5", !(goal.burndown && !showPanel) && "ml-auto", showPanel ? "text-ink" : "text-ink-3")}
              title={showPanel ? "Hide goal progress" : "Show goal progress"}
              aria-pressed={showPanel}
            >
              <PanelRight size={16} />
            </button>
          )}
          <div className={cx("no-drag relative", !goal && "ml-auto")}>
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
            {menu && <Menu anchor={menu} label={chat.title} items={actions.itemsFor({ ...chat, running: Boolean(job) }, rename.start)} onClose={() => setMenu(null)} />}
            {actions.dialog}
          </div>
        </header>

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
                onShowPlan={() => (goal?.goal.stage === "plan" ? document.querySelector("[data-plan-card]")?.scrollIntoView({ block: "center", behavior: "smooth" }) : setPanelOpen(true))}
                measureProgress={goal?.measure ? measureLabel(goal.measure) : null}
                goal={goal}
              />
            ))}
            {goal?.goal.stage === "done" && goal.outcome && <DoneCard key={goal.goal.id} view={goal} />}
            {goal?.goal.stage === "plan" && (
              <div data-plan-card>
                <PlanCard key={goal.goal.id} view={goal} onShowPath={showPanel ? undefined : () => setPanelOpen(true)} scope={<ScopeChange key={goal.goal.id} goalId={goal.goal.id} mapped={Boolean(goal.goal.scope)} disabled={Boolean(job)} />} />
              </div>
            )}
            {view.ended && (
              <p className="mt-2 text-center text-[12.5px] text-ink-3">This session is over: its ideas were deleted from the map.</p>
            )}
            {goal?.goal.stage === "measure" && <MeasureActions key={goal.goal.id} goalId={goal.goal.id} asked={goal.measure?.asked ?? 0} busy={Boolean(job)} mapped={Boolean(goal.goal.scope)} />}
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
            <Composer
              placeholder={placeholder}
              running={Boolean(job)}
              onStop={() => void rpc("chats.cancel", { chatId: chat.id })}
              onSend={(text) => rpc("chats.send", { chatId: chat.id, text })}
              // The chat box takes focus only when there's nothing to answer and the tutor is idle; an open card
              // takes it itself, so the card's keys (A–D, 1–5, ⌘↵) work at once.
              autoFocus={!openCardId && !job}
              hint={view.queued > 0 ? `${view.queued} waiting until the tutor finishes` : job ? "The tutor is working. Messages wait their turn." : "Enter to send · Shift+Enter for a new line"}
            />
          </div>
        </div>
      </div>
      {goal && showPanel && <GoalPanel view={goal} overlay={narrow} onClose={narrow ? () => setPanelOpen(false) : undefined} />}
    </div>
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
function MeasureActions({ goalId, asked, busy, mapped }: { goalId: string; asked: number; busy: boolean; mapped: boolean }) {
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
        <ScopeChange goalId={goalId} mapped={mapped} disabled={busy} inline />
      </div>
      {skip.error && <p className="mt-1.5 text-warn">{skip.error}</p>}
    </div>
  );
}

const LINK = "text-[12.5px] text-ink-2 underline-offset-2 transition hover:text-ink hover:underline disabled:opacity-60";

/**
 * "Not what you meant? Change the scope": a small panel to say what the goal should cover instead; the goal is
 * redrafted from it (before teaching). Skipping and redrafting stop the tutor's step in flight, quietly.
 */
function ScopeChange({ goalId, disabled = false, inline = false, mapped = false }: { goalId: string; disabled?: boolean; inline?: boolean; mapped?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const rescope = useAction((t: string) => rpc("goals.rescope", { goalId, text: t }));
  // A mapped goal goes back to its areas to pick again; one from before areas is redrafted from what's typed.
  if (mapped) {
    return (
      <span className={cx("inline-flex items-center gap-1.5 text-[12.5px] text-ink-3", !inline && "mt-3")}>
        Not what you meant?
        <button
          type="button"
          disabled={rescope.busy}
          onClick={() => void rescope.run("")}
          className={LINK}
          title={disabled ? "Changing the scope stops what the tutor is doing now" : "Back to the subject's areas, to pick again"}
        >
          Change the scope
        </button>
        {rescope.error && <span className="text-warn">{rescope.error}</span>}
      </span>
    );
  }
  if (!open) {
    return (
      <span className={cx("inline-flex items-center gap-1.5 text-[12.5px] text-ink-3", !inline && "mt-3")}>
        Not what you meant?
        <button type="button" onClick={() => setOpen(true)} className={LINK} title={disabled ? "Redrafting stops what the tutor is doing now" : undefined}>
          Change the scope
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
        New scope
      </label>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          id={`scope-${goalId}`}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
          placeholder="What should it cover instead? e.g. just the math, not the history"
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-1.5 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-line-strong"
        />
        <button
          type="submit"
          disabled={!text.trim() || rescope.busy}
          className="rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink transition hover:bg-raised disabled:opacity-60"
        >
          Redraft
        </button>
        <button type="button" onClick={() => setOpen(false)} className={LINK}>
          Cancel
        </button>
      </div>
      <p className="mt-1.5 text-[11.5px] text-ink-2">The tutor drafts the goal again from this. Ideas you've shown you know stay in your graph.</p>
      {rescope.error && <p className="mt-1.5 text-[12px] text-warn">{rescope.error}</p>}
    </form>
  );
}

function useNarrow(width: number): boolean {
  const query = `(max-width: ${width}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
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
        <TutorPart key={i} part={p} {...props} />
      ))}
      {props.streaming && <Markdown text={props.streaming} className="caret" />}
    </div>
  );
}

function TutorPart(props: {
  part: MessagePart;
  openCardId: string | null;
  lastCardId: string | null;
  running: boolean;
  onAnswer: (cardId: string) => (a: CardAnswer) => Promise<unknown>;
  onNextProblem?: () => void;
  measureProgress: string | null;
  goal: GoalView | null;
}) {
  const { part } = props;
  if (part.type === "text") return <Markdown text={part.text} />;
  if (part.type === "scope") return <ScopeCard part={part} goal={props.goal} />;
  if (part.type === "card") {
    const card: Card = part.card;
    return (
      <CardView
        card={card}
        active={card.id === props.openCardId || (card.kind === "problem" && card.id === props.lastCardId)}
        // While the tutor works (say, on a side question) the form stays, with what they've typed; only sending waits.
        locked={props.running}
        progress={card.kind === "measure" ? props.measureProgress : null}
        onAnswer={props.onAnswer(card.id)}
        onNextProblem={props.onNextProblem}
      />
    );
  }
  return <Notice part={part} />;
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

function findLastCard(messages: Message[]): Card | null {
  for (const m of messages.toReversed()) {
    for (const p of m.parts.toReversed()) if (p.type === "card") return p.card;
  }
  return null;
}
