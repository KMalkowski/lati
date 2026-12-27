import type { ChatSummary, ServerEvent } from "@lati/contracts";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { CalendarDays, ChevronRight, Dumbbell, LibraryBig, LoaderCircle, MessageSquare, MoreHorizontal, Network, Plus, Search, Settings, Target, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useAction } from "../lib/action.ts";
import { cx, relativeTime } from "../lib/format.ts";
import { usePractice } from "../lib/practice.ts";
import { remote, rpc, useRpc } from "../lib/rpc.ts";
import { useChatActions, useRename } from "./ChatActions.tsx";
import { anchorBelow, anchorUnder, Menu, type MenuAnchor, type MenuItem } from "./Menu.tsx";
import { useMobileNav } from "./MobileNav.tsx";

const refresh = (e: ServerEvent) => e.type === "chats.changed" || e.type === "providers.changed" || e.type === "graph.changed";

export function Sidebar() {
  const { data } = useRpc("app.bootstrap", {}, refresh);
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const chats = data?.chats ?? [];
  const [query, search] = useState("");
  const q = query.trim().toLocaleLowerCase();
  const matches = q ? chats.filter((chat) => chat.title.toLocaleLowerCase().includes(q)) : [];
  const goals = chats.filter((c) => c.kind === "goal" && c.stage !== "done");
  const finished = chats.filter((c) => c.kind === "goal" && c.stage === "done");
  const [showFinished, setShowFinished] = useState(() => localStorage.getItem("lati.sidebar.finished") === "open");
  const toggleFinished = () => {
    localStorage.setItem("lati.sidebar.finished", showFinished ? "closed" : "open");
    setShowFinished(!showFinished);
  };
  const others = chats.filter((c) => c.kind !== "goal");
  const chosen = data?.settings.provider ?? "claude";
  const claude = data?.providers.find((p) => p.id === chosen);
  const claudeOk = claude?.ready;
  const actions = useChatActions();
  const nav = useMobileNav();
  const row = (c: ChatSummary) => <ChatRow key={c.id} chat={c} active={path === `/chat/${c.id}`} actions={actions} />;
  const facts = data?.practice.facts;
  const due = (data?.practice.due ?? 0) + (facts?.due ?? 0);
  const fresh = (data?.practice.fresh ?? 0) + (facts?.fresh ?? 0);

  const practice = usePractice();
  const newChat = useAction(async () => {
    const { chatId } = await rpc("chats.createFree", {});
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  });

  return (
    <aside className="flex w-[248px] shrink-0 flex-col bg-sunken max-md:h-full max-md:w-full">
      <div className="drag flex h-[52px] shrink-0 items-center justify-end gap-1.5 pr-5 text-lg font-semibold tracking-tight max-md:h-14 max-md:flex-row-reverse max-md:justify-between max-md:pr-2 max-md:pl-4">
        {nav.phone && (
          <button type="button" onClick={() => nav.setOpen(false)} aria-label="Close navigation" className="order-first grid size-10 place-items-center rounded-lg text-ink-2 hover:bg-ink/5">
            <X size={20} />
          </button>
        )}
        <span className="flex items-center gap-1.5">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M3 4v15l6 1.5m0-16v12l6 1.5m0-14v11l6 1.5" />
          </svg>
          Lati
        </span>
      </div>
      <div className="px-3">
        <Link
          to="/new"
          className="no-drag flex h-8 w-full items-center gap-2 rounded-lg bg-surface/70 px-2.5 text-[13px] font-medium text-ink shadow-[0_0_0_1px_var(--color-line),0_1px_2px_rgb(0_0_0/0.04)] transition hover:bg-surface max-md:h-11 max-md:text-[15px]"
        >
          <Plus size={15} strokeWidth={2.2} className="text-accent" />
          New goal
          {!nav.phone && !remote && <kbd className="ml-auto font-sans text-[11px] text-ink-3 [@media(hover:none)]:hidden">⌘N</kbd>}
        </Link>
      </div>

      <nav className="mt-3 space-y-px px-2" hidden={nav.phone && !!query}>
        <NavItem icon={<CalendarDays size={15} />} label="Today" to="/" active={path === "/"} />
        <NavItem icon={<LibraryBig size={15} />} label="Library" to="/library" active={path === "/library"} />
        <NavItem
          icon={<Dumbbell size={15} />}
          label="Practice"
          onClick={() => void practice.run()}
          disabled={!data?.practice.available && due + fresh === 0}
          badge={due > 0 ? String(due) : fresh > 0 ? `${fresh} new` : null}
          badgeTitle={due > 0 ? `${due} due for review` : fresh > 0 ? `${fresh} ideas and facts not practiced yet` : undefined}
          muted={due === 0}
        />
        <NavItem icon={<Network size={15} />} label="Knowledge graph" to="/graph" active={path === "/graph"} badge={data ? String(data.claimCount) : null} muted />
        <NavItem icon={<MessageSquare size={15} />} label="Free chat" onClick={() => void newChat.run()} />
      </nav>

      {(chats.length >= 4 || query) && (
        <label className="mx-3 mt-4 flex shrink-0 items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-ink-2 focus-within:border-accent max-md:py-2.5">
          <Search size={14} />
          <input
            type="search"
            aria-label="Find a thread"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none! max-md:text-base"
            placeholder="Find a thread"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      )}
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {q ? (
          <Section title="Matching threads">
            {matches.length ? matches.map(row) : <p className="px-2.5 py-2 text-sm text-ink-2">No matching threads.</p>}
          </Section>
        ) : (
          <>
            {(goals.length > 0 || !chats.length) && (
              <Section title="Goals">
                {goals.length === 0 ? (
                  <p className="px-2.5 py-1 text-[12.5px] text-ink-3">{finished.length > 0 ? "None in progress." : "No goals yet."}</p>
                ) : (
                  goals.map(row)
                )}
              </Section>
            )}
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
                    <span className={cx("ml-auto font-normal tabular-nums", finished.length > 1 && "group-hover/section:invisible group-has-[[aria-haspopup]:focus-visible]/section:invisible group-has-[[aria-haspopup][aria-expanded=true]]/section:invisible")}>
                      {finished.length}
                    </span>
                  </button>
                  {finished.length > 1 && <SectionMenu label="Finished goals" items={[{ label: `Delete all ${finished.length} finished goals…`, icon: <Trash2 size={13} />, danger: true, onSelect: () => actions.askDelete(finished, "finished goals") }]} />}
                </div>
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
          </>
        )}
      </div>
      {actions.dialog}

      <div className="border-t border-line/70 p-2 max-md:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <Link
          to="/settings"
          className={cx(
            "flex h-8 items-center gap-2 rounded-md px-2.5 text-[13px] text-ink-2 transition hover:bg-ink/5 max-md:h-11 max-md:text-[15px]",
            path === "/settings" && "bg-ink/[0.07] text-ink",
          )}
        >
          <Settings size={15} />
          Settings
          {!remote && (
            <span className="ml-auto flex items-center gap-1.5 text-[11.5px] text-ink-3" title={claude?.message ?? undefined}>
              <span className={cx("size-1.5 rounded-full", claudeOk ? "bg-known" : "bg-parked")} />
              {claudeOk ? (chosen === "antigravity" ? "Antigravity" : "Claude") : "Set up"}
            </span>
          )}
        </Link>
      </div>
    </aside>
  );
}

function NavItem(props: { icon: ReactNode; label: string; to?: string; onClick?: () => void; active?: boolean; badge?: string | null; badgeTitle?: string; muted?: boolean; disabled?: boolean }) {
  const cls = cx(
    "flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-ink-2 transition hover:bg-ink/5 hover:text-ink max-md:h-11 max-md:text-[15px]",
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
    <button type="button" disabled={props.disabled} title={props.disabled ? "Learn an idea first to unlock Practice" : undefined} onClick={props.onClick} className={cls + " disabled:opacity-50"}>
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
        data-row-more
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
  const Icon = chat.kind === "goal" ? Target : chat.kind === "practice" ? Dumbbell : MessageSquare;
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const rename = useRename(chat, () => document.querySelector<HTMLElement>(`[data-chat-row="${chat.id}"]`));
  const paused = chat.stage === "paused";
  const ms = chat.milestones;
  const states = ms?.kept ? ms.states : (["open"] as const);
  const reached = ms?.kept ? `${ms.reached} of ${ms.kept} milestones` : null;
  const progress =
    active && chat.kind === "goal" ? (
      <div
        className="mt-1 flex items-center gap-[3px]"
        aria-label={reached ? `${reached} reached${paused ? ", paused" : ""}` : ms ? "No milestones left" : "Not started"}
        title={reached ? `${reached}${paused ? " · paused: start the next one" : ""}` : ms ? "No milestones left" : "Not started"}
      >
        {states.map((state, i) => (
          <span key={i} className={cx("h-[3px] flex-1 rounded-full", state === "current" ? "bg-accent" : state === "reached" ? "bg-known/70" : "bg-line-strong/60")} />
        ))}
      </div>
    ) : null;
  const icon = <Icon size={14} className={cx("shrink-0", active || rename.renaming ? "text-ink-2" : "text-ink-3")} />;

  // Same box and height as the row, so nothing below it moves.
  if (rename.renaming) {
    return (
      <form className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-md bg-ink/[0.07] px-2.5 py-1.5" onSubmit={rename.onSubmit}>
        <span className={cx("flex", progress && "row-span-2")}>{icon}</span>
        <input
          {...rename.inputProps}
          className="col-span-2 -mx-1.5 -my-px block min-w-0 rounded border border-accent/70 bg-surface px-1.5 text-[13px] leading-[18px] text-ink outline-none"
        />
        {progress && <div className="col-start-2">{progress}</div>}
        {progress && <span className="min-w-6" />}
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
        className={cx("flex items-center gap-2.5 rounded-md px-2.5 py-1.5 transition hover:bg-ink/5 max-md:py-2.5 max-md:pr-11", (active || anchor) && "bg-ink/[0.07]")}
      >
        {icon}
        <div className="min-w-0 flex-1">
          <div
            className={cx("truncate text-[13px] leading-[18px] max-md:text-[15px] max-md:leading-[21px]", active ? "text-ink" : "text-ink-2 group-hover:text-ink")}
            onDoubleClick={(e) => {
              e.preventDefault();
              rename.start();
            }}
            title={`${chat.title} · Double-click to rename`}
          >
            {chat.title}
          </div>
          {progress}
        </div>
        <span data-row-meta className={cx("flex min-w-6 shrink-0 justify-end group-hover:invisible group-has-[:focus-visible]:invisible", anchor?.trigger && "invisible")}>
          {chat.running ? (
            <LoaderCircle size={13} className="animate-spin text-ink-3" aria-label="Working" />
          ) : chat.unread && !active ? (
            <span className="size-2 rounded-full bg-accent" aria-label="Unread reply" title="Unread reply" />
          ) : (
            <span className="text-[11px] text-ink-2 tabular-nums">{relativeTime(chat.updatedAt)}</span>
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
        data-row-more
        className={cx(
          "absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded text-ink-3 opacity-0 transition group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 hover:bg-ink/10 hover:text-ink",
          anchor?.trigger && "bg-ink/10 text-ink opacity-100",
        )}
      >
        <MoreHorizontal size={14} />
      </button>
      {anchor && <Menu anchor={anchor} label={chat.title} items={actions.itemsFor(chat, rename.start)} onClose={() => setAnchor(null)} />}
    </div>
  );
}
