import type { ChatSummary, ServerEvent } from "@lati/contracts";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronRight, Dumbbell, LoaderCircle, MessageSquare, Network, Plus, Settings, Target } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cx, relativeTime, STAGES } from "../lib/format.ts";
import { rpc, useRpc } from "../lib/rpc.ts";

const refresh = (e: ServerEvent) => e.type === "chats.changed" || e.type === "providers.changed" || e.type === "graph.changed";

export function Sidebar() {
  const { data } = useRpc("app.bootstrap", {}, refresh);
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const chats = data?.chats ?? [];
  const goals = chats.filter((c) => c.kind === "goal" && c.stage !== "done");
  // Finished goals fold away, so the goals still in progress stay at hand as the list grows.
  const finished = chats.filter((c) => c.kind === "goal" && c.stage === "done");
  const [showFinished, setShowFinished] = useState(() => localStorage.getItem("lati.sidebar.finished") === "open");
  const toggleFinished = () => {
    localStorage.setItem("lati.sidebar.finished", showFinished ? "closed" : "open");
    setShowFinished(!showFinished);
  };
  const others = chats.filter((c) => c.kind !== "goal");
  const claude = data?.providers.find((p) => p.id === "claude");
  const claudeOk = claude?.installed && claude.authenticated !== false;
  const due = data?.practice.due ?? 0;
  const fresh = data?.practice.fresh ?? 0;

  const startPractice = async () => {
    const { chatId } = await rpc("chats.createPractice", {});
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  };
  const newChat = async () => {
    const { chatId } = await rpc("chats.createFree", {});
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  };

  return (
    <aside className="flex w-[248px] shrink-0 flex-col bg-sunken">
      <div className="drag h-[52px] shrink-0" />
      <div className="px-3">
        <Link
          to="/"
          className="no-drag flex h-8 w-full items-center gap-2 rounded-lg bg-surface/70 px-2.5 text-[13px] font-medium text-ink shadow-[0_0_0_1px_var(--color-line),0_1px_2px_rgb(0_0_0/0.04)] transition hover:bg-surface"
        >
          <Plus size={15} strokeWidth={2.2} className="text-accent" />
          New goal
          <kbd className="ml-auto font-sans text-[11px] text-ink-3">⌘N</kbd>
        </Link>
      </div>

      <nav className="mt-3 space-y-px px-2">
        {/* Due reviews get the loud badge; with none due, ideas from the graph not practiced yet get a quiet one. */}
        <NavItem
          icon={<Dumbbell size={15} />}
          label="Practice"
          onClick={startPractice}
          badge={due > 0 ? String(due) : fresh > 0 ? `${fresh} new` : null}
          badgeTitle={due > 0 ? `${due} due for review` : fresh > 0 ? `${fresh} ideas in your graph not practiced yet` : undefined}
          muted={due === 0}
        />
        <NavItem icon={<Network size={15} />} label="Knowledge graph" to="/graph" active={path === "/graph"} badge={data ? String(data.claimCount) : null} muted />
        <NavItem icon={<MessageSquare size={15} />} label="Free chat" onClick={newChat} />
      </nav>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <Section title="Goals">
          {goals.length === 0 ? (
            <p className="px-2.5 py-1 text-[12.5px] text-ink-3">{finished.length > 0 ? "None in progress." : "No goals yet."}</p>
          ) : (
            goals.map((c) => <ChatRow key={c.id} chat={c} active={path === `/chat/${c.id}`} />)
          )}
        </Section>
        {finished.length > 0 && (
          <div className="mb-4">
            <button
              type="button"
              onClick={toggleFinished}
              aria-expanded={showFinished}
              className="flex w-full items-center gap-1 px-2.5 pb-1 text-[11px] font-medium tracking-wide text-ink-3 uppercase transition hover:text-ink-2"
            >
              <ChevronRight size={12} className={cx("transition", showFinished && "rotate-90")} />
              Finished
              <span className="ml-auto font-normal tabular-nums">{finished.length}</span>
            </button>
            {/* The open chat stays listed even while the section is folded. */}
            <div className="space-y-px">
              {finished
                .filter((c) => showFinished || path === `/chat/${c.id}`)
                .map((c) => (
                  <ChatRow key={c.id} chat={c} active={path === `/chat/${c.id}`} />
                ))}
            </div>
          </div>
        )}
        {others.length > 0 && (
          <Section title="Sessions">
            {others.map((c) => (
              <ChatRow key={c.id} chat={c} active={path === `/chat/${c.id}`} />
            ))}
          </Section>
        )}
      </div>

      <div className="border-t border-line/70 p-2">
        <Link
          to="/settings"
          className={cx(
            "flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] text-ink-2 transition hover:bg-ink/5",
            path === "/settings" && "bg-ink/[0.07] text-ink",
          )}
        >
          <Settings size={15} />
          Settings
          <span className="ml-auto flex items-center gap-1.5 text-[11.5px] text-ink-3" title={claude?.message ?? undefined}>
            <span className={cx("size-1.5 rounded-full", claudeOk ? "bg-known" : "bg-parked")} />
            {claudeOk ? "Claude" : "Set up"}
          </span>
        </Link>
      </div>
    </aside>
  );
}

function NavItem(props: { icon: ReactNode; label: string; to?: string; onClick?: () => void; active?: boolean; badge?: string | null; badgeTitle?: string; muted?: boolean }) {
  const cls = cx(
    "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-ink-2 transition hover:bg-ink/5 hover:text-ink",
    props.active && "bg-ink/[0.07] text-ink",
  );
  const inner = (
    <>
      <span className="text-ink-3">{props.icon}</span>
      {props.label}
      {props.badge && (
        <span title={props.badgeTitle} className={cx("ml-auto rounded-full px-1.5 text-[11px] tabular-nums", props.muted ? "text-ink-3" : "bg-accent text-accent-ink")}>
          {props.badge}
        </span>
      )}
    </>
  );
  return props.to ? (
    <Link to={props.to} className={cls}>
      {inner}
    </Link>
  ) : (
    <button type="button" onClick={props.onClick} className={cls}>
      {inner}
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4">
      <h3 className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-ink-3 uppercase">{title}</h3>
      <div className="space-y-px">{children}</div>
    </div>
  );
}

function ChatRow({ chat, active }: { chat: ChatSummary; active: boolean }) {
  const stageIndex = chat.stage ? STAGES.findIndex((s) => s.id === chat.stage) : -1;
  const Icon = chat.kind === "goal" ? Target : chat.kind === "practice" ? Dumbbell : MessageSquare;
  return (
    <Link
      to="/chat/$chatId"
      params={{ chatId: chat.id }}
      className={cx(
        "group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 transition hover:bg-ink/5",
        active && "bg-ink/[0.07]",
      )}
    >
      <Icon size={14} className={cx("shrink-0", active ? "text-ink-2" : "text-ink-3")} />
      <div className="min-w-0 flex-1">
        <div className={cx("truncate text-[13px]", active ? "text-ink" : "text-ink-2 group-hover:text-ink")}>{chat.title}</div>
        {chat.kind === "goal" && stageIndex >= 0 && (
          <div className="mt-1 flex items-center gap-[3px]" aria-label={`Stage: ${chat.stage}`}>
            {STAGES.map((s, i) => (
              <span key={s.id} className={cx("h-[3px] flex-1 rounded-full", i < stageIndex ? "bg-known/70" : i === stageIndex ? "bg-accent" : "bg-line-strong/60")} />
            ))}
          </div>
        )}
      </div>
      {/* Working: a spinner. A reply you haven't opened: the blue dot. Otherwise: when it last changed. */}
      {chat.running ? (
        <LoaderCircle size={13} className="shrink-0 animate-spin text-ink-3" aria-label="Working" />
      ) : chat.unread && !active ? (
        <span className="size-2 shrink-0 rounded-full bg-accent" aria-label="Unread reply" title="Unread reply" />
      ) : (
        <span className="shrink-0 text-[11px] text-ink-3 tabular-nums">{relativeTime(chat.updatedAt)}</span>
      )}
    </Link>
  );
}
