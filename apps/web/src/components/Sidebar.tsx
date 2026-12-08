import type { ChatSummary, ServerEvent } from "@lati/contracts";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronRight, Dumbbell, LoaderCircle, MessageSquare, MoreHorizontal, Network, Plus, Settings, Target, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cx, relativeTime, STAGES } from "../lib/format.ts";
import { rpc, useRpc } from "../lib/rpc.ts";
import { useChatActions, useRename } from "./ChatActions.tsx";
import { anchorBelow, anchorUnder, Menu, type MenuAnchor, type MenuItem } from "./Menu.tsx";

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
  // The provider the tutor runs on.
  const chosen = data?.settings.provider ?? "claude";
  const claude = data?.providers.find((p) => p.id === chosen);
  const claudeOk = claude?.installed && (chosen === "antigravity" ? claude.authenticated === true && !claude.message : claude.authenticated !== false);
  const actions = useChatActions();
  const row = (c: ChatSummary) => <ChatRow key={c.id} chat={c} active={path === `/chat/${c.id}`} actions={actions} />;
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
            goals.map(row)
          )}
        </Section>
        {finished.length > 0 && (
          <div className="mb-4">
            <div className="group/section relative flex h-6 items-center">
              <button
                type="button"
                onClick={toggleFinished}
                aria-expanded={showFinished}
                className="flex h-full min-w-0 flex-1 items-center gap-1 px-2.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase transition hover:text-ink-2"
              >
                <ChevronRight size={12} className={cx("transition", showFinished && "rotate-90")} />
                Finished
                {/* Right-aligned with the rows' times; the "···" takes this spot on hover. */}
                <span className={cx("ml-auto font-normal tabular-nums", finished.length > 1 && "group-hover/section:invisible group-has-[[aria-haspopup]:focus-visible]/section:invisible group-has-[[aria-haspopup][aria-expanded=true]]/section:invisible")}>
                  {finished.length}
                </span>
              </button>
              {finished.length > 1 && <SectionMenu label="Finished goals" items={[{ label: `Delete all ${finished.length} finished goals…`, icon: <Trash2 size={13} />, danger: true, onSelect: () => actions.askDelete(finished, "finished goals") }]} />}
            </div>
            {/* The open chat stays listed even while the section is folded. */}
            <div className="mt-1 space-y-px">{finished.filter((c) => showFinished || path === `/chat/${c.id}`).map(row)}</div>
          </div>
        )}
        {others.length > 0 && (
          <Section
            title="Sessions"
            menu={others.length > 1 && <SectionMenu label="Sessions" items={[{ label: `Delete all ${others.length} sessions…`, icon: <Trash2 size={13} />, danger: true, onSelect: () => actions.askDelete(others, "sessions") }]} />}
          >
            {others.map(row)}
          </Section>
        )}
      </div>
      {actions.dialog}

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
            {claudeOk ? (chosen === "antigravity" ? "Antigravity" : "Claude") : "Set up"}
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

function Section({ title, menu, children }: { title: string; menu?: ReactNode; children: ReactNode }) {
  return (
    <div className="mb-4">
      <div className="group/section relative flex h-6 items-center">
        <h3 className="min-w-0 flex-1 px-2.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">{title}</h3>
        {menu}
      </div>
      <div className="mt-1 space-y-px">{children}</div>
    </div>
  );
}

/** A section's own actions ("Delete all…"), behind a "···" that shows on hover, where the rows show their "···". */
function SectionMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={(e) => setAnchor(anchor ? null : anchorBelow(e.currentTarget, e.currentTarget.parentElement))}
        aria-label={`${label}: more`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="More"
        className={cx(
          "absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-ink-3 opacity-0 transition group-hover/section:opacity-100 hover:bg-ink/10 hover:text-ink focus-visible:opacity-100",
          anchor && "bg-ink/10 text-ink opacity-100",
        )}
      >
        <MoreHorizontal size={14} />
      </button>
      {anchor && <Menu anchor={anchor} items={items} label={label} onClose={() => setAnchor(null)} />}
    </>
  );
}

function ChatRow({ chat, active, actions }: { chat: ChatSummary; active: boolean; actions: ReturnType<typeof useChatActions> }) {
  // Paused (a tree goal between milestones) sits at Teach, drawn quiet: nothing runs until a milestone starts.
  const paused = chat.stage === "paused";
  const stageIndex = chat.stage ? STAGES.findIndex((s) => s.id === (paused ? "teach" : chat.stage)) : -1;
  const Icon = chat.kind === "goal" ? Target : chat.kind === "practice" ? Dumbbell : MessageSquare;
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  // Finished from the keyboard, focus goes back to the row.
  const rename = useRename(chat, () => document.querySelector<HTMLElement>(`[data-chat-row="${chat.id}"]`));
  // A started tree goal: one segment per kept milestone, the reached ones filled. Its stage is the current
  // milestone's step, so the 5-stage bar would run backwards on every milestone.
  const ms = chat.kind === "goal" ? chat.milestones : null;
  const stages = ms && ms.kept > 0 ? (
    <div
      className="mt-1 flex items-center gap-[3px]"
      aria-label={`${ms.reached} of ${ms.kept} milestones reached${paused ? ", paused" : ""}`}
      title={paused ? `${ms.reached} of ${ms.kept} milestones · paused: start the next one` : `${ms.reached} of ${ms.kept} milestones`}
    >
      {/* Each segment is its own milestone, in order: reached ones filled, the one being learned tinted as GoalPanel
          tints its row (so nothing reached yet isn't all grey). */}
      {Array.from({ length: ms.kept }, (_, i) => {
        const state = ms.states[i];
        return <span key={i} className={cx("h-[3px] flex-1 rounded-full", state === "current" ? "bg-accent" : state === "reached" ? "bg-known/70" : "bg-line-strong/60")} />;
      })}
    </div>
  ) : chat.kind === "goal" && stageIndex >= 0 && (
    <div className="mt-1 flex items-center gap-[3px]" aria-label={`Stage: ${chat.stage}`} title={paused ? "Paused: start the next milestone" : undefined}>
      {STAGES.map((s, i) => (
        <span key={s.id} className={cx("h-[3px] flex-1 rounded-full", i < stageIndex || chat.stage === "done" ? "bg-known/70" : i === stageIndex ? (paused ? "bg-ink-3/70" : "bg-accent") : "bg-line-strong/60")} />
      ))}
    </div>
  );
  const icon = <Icon size={14} className={cx("shrink-0", active || rename.renaming ? "text-ink-2" : "text-ink-3")} />;

  // Same box and height as the row, so nothing below it moves. The box runs into the time's spot; the stage bar
  // stops short of it, as in the row.
  if (rename.renaming) {
    return (
      <form className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-md bg-ink/[0.07] px-2.5 py-1.5" onSubmit={rename.onSubmit}>
        <span className={cx("flex", stages && "row-span-2")}>{icon}</span>
        <input
          {...rename.inputProps}
          className="col-span-2 -mx-1.5 -my-px block min-w-0 rounded border border-accent/70 bg-surface px-1.5 text-[13px] leading-[18px] text-ink outline-none"
        />
        {stages && <div className="col-start-2">{stages}</div>}
        {stages && <span className="min-w-6" />}
      </form>
    );
  }

  return (
    <div
      className="group relative"
      onContextMenu={(e) => {
        e.preventDefault();
        setAnchor(anchorUnder(e.currentTarget));
      }}
    >
      <Link
        to="/chat/$chatId"
        params={{ chatId: chat.id }}
        data-chat-row={chat.id}
        className={cx("flex items-center gap-2.5 rounded-md px-2.5 py-1.5 transition hover:bg-ink/5", (active || anchor) && "bg-ink/[0.07]")}
      >
        {icon}
        <div className="min-w-0 flex-1">
          <div
            className={cx("truncate text-[13px] leading-[18px]", active ? "text-ink" : "text-ink-2 group-hover:text-ink")}
            onDoubleClick={(e) => {
              e.preventDefault();
              rename.start();
            }}
            title="Double-click to rename"
          >
            {chat.title}
          </div>
          {stages}
        </div>
        {/* Working: a spinner. A reply you haven't opened: the blue dot. Otherwise: when it last changed. The "···"
            takes this spot on hover. */}
        <span className={cx("flex min-w-6 shrink-0 justify-end group-hover:invisible group-has-[:focus-visible]:invisible", anchor?.trigger && "invisible")}>
          {chat.running ? (
            <LoaderCircle size={13} className="animate-spin text-ink-3" aria-label="Working" />
          ) : chat.unread && !active ? (
            <span className="size-2 rounded-full bg-accent" aria-label="Unread reply" title="Unread reply" />
          ) : (
            <span className="text-[11px] text-ink-3 tabular-nums">{relativeTime(chat.updatedAt)}</span>
          )}
        </span>
      </Link>
      <button
        type="button"
        onClick={(e) => setAnchor(anchor ? null : anchorBelow(e.currentTarget, e.currentTarget.parentElement))}
        aria-label={`${chat.title}: more`}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="Rename, copy ID, delete"
        className={cx(
          "absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-ink-3 opacity-0 transition group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 hover:bg-ink/10 hover:text-ink",
          // Lit while its own menu is open; a right-click menu leaves it quiet.
          anchor?.trigger && "bg-ink/10 text-ink opacity-100",
        )}
      >
        <MoreHorizontal size={14} />
      </button>
      {anchor && <Menu anchor={anchor} label={chat.title} items={actions.itemsFor(chat, rename.start)} onClose={() => setAnchor(null)} />}
    </div>
  );
}
