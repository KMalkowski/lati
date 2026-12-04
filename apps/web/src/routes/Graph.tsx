import type { Claim, ServerEvent } from "@lati/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeftRight, ChevronRight, Dumbbell, Network, Search, Target, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ClaimPanel } from "../components/ClaimPanel.tsx";
import { FILTERS, IslandMap, matchesFilter, topicColor, type MapFilter } from "../components/IslandMap.tsx";
import { useMapMenu } from "../components/MapMenu.tsx";
import { cx } from "../lib/format.ts";
import { rpc, useAction, useRpc } from "../lib/rpc.ts";

type GraphSearch = { goal?: string; topic?: string; claim?: string };

/** Width of the claim panel, which floats over the map's right edge. */
const PANEL_W = 320;

const refresh = (e: ServerEvent) => e.type === "graph.changed" || e.type === "chats.changed";

export function GraphPage() {
  const search = useSearch({ from: "/graph" });
  const navigate = useNavigate({ from: "/graph" });
  const goalId = search.goal ?? null;
  const selected = search.claim ?? null;
  // Past the size cap, ask the server to keep the open claim in the map (only when it's missing).
  const [keepId, setKeepId] = useState<string | null>(null);
  const { data: fresh } = useRpc("graph.get", { goalId, claimId: keepId }, refresh);
  // Keep showing the last graph while a new one loads, so the map (and its camera) stays put.
  const last = useRef(fresh);
  if (fresh) last.current = fresh;
  const data = fresh ?? last.current;
  // Pin only a claim that's open and missing; release it once it's closed or already drawn.
  useEffect(() => {
    if (!data) return;
    const missing = data.truncated && selected !== null && !data.nodes.some((n) => n.id === selected);
    setKeepId((cur) => (missing ? selected : cur !== null && cur === selected ? cur : null));
  }, [selected, data]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<MapFilter>("all");
  const [crossLinks, setCrossLinks] = useState(false);
  const searchBox = useRef<HTMLInputElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const [chipFade, setChipFade] = useState({ left: false, right: false });
  const updateChipFade = () => {
    const el = chips.current;
    if (!el) return;
    setChipFade({ left: el.scrollLeft > 6, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 6 });
  };
  const chipMask =
    chipFade.left || chipFade.right
      ? `linear-gradient(to right, ${chipFade.left ? "transparent, black 28px" : "black"}, ${chipFade.right ? "black calc(100% - 28px), transparent" : "black"})`
      : undefined;
  const [toolbarH, setToolbarH] = useState(44);
  const hasMap = Boolean(data && data.nodes.length > 0);
  // Measured before paint, so the first fit already knows how tall a wrapped toolbar is.
  useLayoutEffect(() => {
    const el = toolbar.current;
    if (!el) return;
    setToolbarH(el.offsetHeight);
    const ro = new ResizeObserver(() => setToolbarH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMap]);

  // Keep the active topic chip in view, and the fade honest, as focus and width change.
  useEffect(() => {
    const el = chips.current;
    if (!el) return;
    el.querySelector<HTMLElement>("[aria-pressed='true']")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    updateChipFade();
    const ro = new ResizeObserver(updateChipFade);
    ro.observe(el);
    return () => ro.disconnect();
  }, [search.topic, goalId, data?.focusTopicId, data?.topics.length, data !== undefined]);

  // A goal link (from a goal's plan) opens that goal's island once, by writing it into the URL.
  // After that the user's choice wins, so "All" really shows all.
  // Past the size cap a topic can have no drawn claims: it counts in totals but gets no chip or island.
  const drawnTopics = useMemo(() => new Set((data?.nodes ?? []).map((n) => n.topicId)), [data]);
  // A topic in the URL that isn't drawn (trimmed, or gone after a change) means the overview, everywhere.
  const focus = search.topic && (!data || drawnTopics.has(search.topic)) ? search.topic : null;
  const openedGoal = useRef<string | null>(null);
  useEffect(() => {
    if (!goalId) {
      openedGoal.current = null;
      return;
    }
    // Wait for this goal's own response, not the previous graph still on screen.
    if (!fresh || fresh.goal?.id !== goalId || openedGoal.current === goalId) return;
    openedGoal.current = goalId;
    const topic = fresh.focusTopicId;
    if (!search.topic && topic) void navigate({ search: (s: GraphSearch) => ({ ...s, topic }), replace: true });
  }, [goalId, fresh]);
  const focusTopic = data?.topics.find((t) => t.id === focus) ?? null;

  const go = (patch: Partial<GraphSearch>) =>
    void navigate({
      search: (s: GraphSearch) => {
        const next: GraphSearch = { ...s, ...patch };
        if (patch.topic === undefined && "topic" in patch) delete next.topic;
        if (patch.claim === undefined && "claim" in patch) delete next.claim;
        if (patch.goal === undefined && "goal" in patch) delete next.goal;
        return next;
      },
    });
  const topicOfClaim = (id: string | null) => (id ? (data?.nodes.find((n) => n.id === id)?.topicId ?? null) : null);
  // Switching island drops a selection that lives elsewhere, so the camera lands where you asked.
  const setFocus = (topicId: string | null) =>
    go(topicId !== null && selected && topicOfClaim(selected) !== topicId ? { topic: topicId, claim: undefined } : { topic: topicId ?? undefined });
  // Selecting a claim in another island while zoomed in follows it there.
  const setSelected = (claimId: string | null) => {
    const t = topicOfClaim(claimId);
    go(claimId && focus && t && t !== focus ? { claim: claimId, topic: t } : { claim: claimId ?? undefined });
  };

  const mapMenu = useMapMenu({
    view: data,
    onOpen: (t) => ("claimId" in t ? setSelected(t.claimId) : setFocus(t.topicId)),
    // What's gone closes: the idea's panel, or the island you were in.
    onDeleted: (t) => {
      if ("claimId" in t && t.claimId === selected) go({ claim: undefined });
      if ("topicId" in t && (t.topicId === focus || topicOfClaim(selected) === t.topicId)) go({ topic: undefined, claim: undefined });
    },
  });

  // A claim the server just added past the cap lives in another island: follow it there.
  useEffect(() => {
    if (!selected || keepId !== selected || !focus) return;
    const t = topicOfClaim(selected);
    if (t && t !== focus) go({ topic: t });
  }, [data, keepId]);

  // One result set for the count, Enter and the map: search within the active filter.
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return [];
    return data.nodes.filter((n) => matchesFilter(n, filter) && (n.name.toLowerCase().includes(q) || n.statement.toLowerCase().includes(q)));
  }, [query, data, filter]);
  // Past the size cap, the map doesn't draw every idea: ask the server too, and offer what it finds off the map.
  // Results belong to the query that produced them, so an edit never shows the previous query's list.
  const [offMap, setOffMapState] = useState<{ query: string; items: Claim[] }>({ query: "", items: [] });
  const setOffMap = (items: Claim[], q = query.trim()) => setOffMapState({ query: q, items });
  // A dismissed result list (Escape, a pick, leaving the box) stays closed until the query changes.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const showOffMap = offMap.items.length > 0 && offMap.query === query.trim() && dismissed !== query;
  useEffect(() => {
    const q = query.trim();
    if (!data?.truncated || q.length < 2) return setOffMap([]);
    let live = true;
    const t = setTimeout(() => {
      // Drawn ideas are excluded on the server, before its limit, so they can't crowd out the undrawn ones.
      void rpc("graph.search", { query: q, limit: 8, exclude: data.nodes.map((n) => n.id) })
        .then((found) => live && setOffMap(found, q))
        .catch(() => live && setOffMap([]));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, data]);
  const [matchIndex, setMatchIndex] = useState(-1);
  useEffect(() => setMatchIndex(-1), [query, filter]);
  // A refresh can shrink the result set; never point past its end.
  useEffect(() => setMatchIndex((i) => (i >= matches.length ? matches.length - 1 : i)), [matches.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "f") {
        e.preventDefault();
        searchBox.current?.focus();
        searchBox.current?.select();
        return;
      }
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const typing = document.activeElement instanceof HTMLInputElement;
      if (typing && query) return setQuery("");
      if (typing) return searchBox.current?.blur();
      if (selected) setSelected(null);
      else if (focus) setFocus(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Enter steps through the matches, ⇧Enter steps back.
  const jumpToMatch = (back: boolean) => {
    if (matches.length === 0) return;
    const i = matchIndex < 0 ? (back ? matches.length - 1 : 0) : (matchIndex + (back ? -1 : 1) + matches.length) % matches.length;
    setMatchIndex(i);
    setSelected(matches[i]!.id);
  };

  // Counts follow the island you're in.
  const totals = useMemo(() => {
    const t = { known: 0, due: 0, parked: 0, toLearn: 0 };
    for (const x of data?.topics ?? []) {
      if (focus && x.id !== focus) continue;
      t.known += x.known;
      t.due += x.due;
      t.parked += x.parked;
      t.toLearn += x.claims - x.known - x.parked;
    }
    return t;
  }, [data, focus]);

  const empty = data && data.nodes.length === 0;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex h-[52px] shrink-0 items-center gap-2 border-b border-line/70 px-5">
          <nav className="no-drag flex min-w-0 items-center gap-1 text-[13.5px]">
            <button
              type="button"
              onClick={() => setFocus(null)}
              className={cx("shrink-0 rounded-md px-1.5 py-0.5 font-medium", focusTopic ? "text-ink-2 hover:bg-ink/5 hover:text-ink" : "cursor-default text-ink")}
            >
              Knowledge map
            </button>
            {focusTopic && (
              <>
                <ChevronRight size={13} className="shrink-0 text-ink-3" />
                <span className="flex min-w-0 items-center gap-1.5 px-1 font-medium text-ink">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: topicColor(data!.topics, focusTopic.id) }} />
                  <span className="truncate">{focusTopic.name}</span>
                </span>
              </>
            )}
          </nav>
          {focusTopic && focusTopic.practicable > 0 && <PracticeTopic topicId={focusTopic.id} name={focusTopic.name} />}
          {data && !empty && (
            <span className="hidden shrink-0 text-[12px] text-ink-3 tabular-nums lg:inline">
              {focusTopic ? (
                <>
                  {focusTopic.known}/{focusTopic.claims} known
                </>
              ) : (
                <>
                  {totals.known}/{data.totalClaims} known · {data.topics.length} {data.topics.length === 1 ? "topic" : "topics"}
                </>
              )}
            </span>
          )}
          <div
            className="no-drag relative ml-auto w-56 shrink-0"
            // The list closes when focus leaves the whole search control (the box and its results), not the box alone.
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDismissed(query);
            }}
          >
            <Search size={13} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              ref={searchBox}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setDismissed(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") jumpToMatch(e.shiftKey);
                if (e.key === "Escape" && showOffMap) {
                  e.preventDefault();
                  setDismissed(query);
                }
              }}
              onFocus={() => setDismissed(null)}
              placeholder="Find an idea…"
              aria-label="Find an idea"
              className={cx("w-full rounded-md border border-line bg-surface py-1 pl-7 text-[12.5px] outline-none placeholder:text-ink-3 focus:border-line-strong", query ? "pr-16" : "pr-9")}
            />
            {query ? (
              <span className="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1.5">
                <span className="text-[11px] text-ink-3 tabular-nums">{matchIndex >= 0 ? `${matchIndex + 1}/${matches.length}` : matches.length}</span>
                <button type="button" onClick={() => setQuery("")} className="text-ink-3 hover:text-ink" aria-label="Clear search">
                  <X size={12} />
                </button>
              </span>
            ) : (
              <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 font-sans text-[10.5px] text-ink-3">⌘F</kbd>
            )}
            {showOffMap && (
              <div className="absolute top-full right-0 z-30 mt-1 w-72 rounded-lg border border-line bg-surface p-1 shadow-lg">
                <p className="px-2 pt-1 pb-1.5 text-[11px] text-ink-3">Not drawn on the map</p>
                {offMap.items.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setSelected(c.id);
                      setDismissed(query);
                    }}
                    className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-raised"
                  >
                    <span className="block truncate text-[12.5px] text-ink">{c.name}</span>
                    <span className="block truncate text-[11.5px] text-ink-3">{c.statement}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          {empty ? (
            <div className="grid h-full place-items-center text-center">
              <div>
                <Network size={22} className="mx-auto text-ink-3" />
                <p className="mt-3 text-[14px] text-ink-2">Your map is empty.</p>
                <p className="mt-1 text-[12.5px] text-ink-3">Start a goal, or import your LearnHarness graph in Settings.</p>
              </div>
            </div>
          ) : data ? (
            <>
              <IslandMap
                view={data}
                focus={focus}
                selected={selected}
                query={query}
                filter={filter}
                crossLinks={crossLinks}
                onFocus={setFocus}
                onSelect={setSelected}
                onCrossLinks={setCrossLinks}
                goalLinked={goalId !== null && data.goal?.id === goalId}
                insetTop={toolbarH + 20 + (data.truncated ? 32 : 0)}
                insetRight={selected ? PANEL_W + 12 : 0}
                onMenu={mapMenu.open}
              />
              {mapMenu.element}
              <div ref={toolbar} className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
                {/* Topic switcher: jump between islands without backing out. */}
                <div
                  ref={chips}
                  onScroll={updateChipFade}
                  className="pointer-events-auto flex max-w-full min-w-0 [scrollbar-width:none] gap-1 overflow-x-auto rounded-lg border border-line bg-surface/85 p-1 backdrop-blur"
                  // Fade the edges that have more chips beyond them, so the row reads as scrollable.
                  style={{ maskImage: chipMask, WebkitMaskImage: chipMask }}
                >
                  <TopicChip label="All" active={!focus} onClick={() => setFocus(null)} />
                  {data.topics.filter((t) => drawnTopics.has(t.id)).map((t) => (
                    <TopicChip
                      key={t.id}
                      label={t.name}
                      color={topicColor(data.topics, t.id)}
                      progress={t.claims ? t.known / t.claims : 0}
                      active={focus === t.id}
                      onClick={() => setFocus(focus === t.id ? null : t.id)}
                    />
                  ))}
                </div>
                <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                  {data.goal && goalId === data.goal.id && (
                    // Opened from a goal's plan: say so, and offer a way out.
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-accent/40 bg-accent-soft px-2.5 py-1.5 text-[12px] text-ink">
                      <Target size={12} className="text-accent" />
                      <span className="max-w-[180px] truncate">{data.goal.title}</span>
                      <span className="text-ink-3 tabular-nums">
                        {data.goal.claims} {data.goal.claims === 1 ? "idea" : "ideas"}
                      </span>
                      <button type="button" onClick={() => go({ goal: undefined })} className="-mr-1 rounded p-0.5 text-ink-3 hover:text-ink" aria-label="Stop highlighting this goal" title="Stop highlighting this goal">
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  <div className="flex rounded-lg border border-line bg-surface/85 p-1 backdrop-blur" role="radiogroup" aria-label="Show">
                    {FILTERS.map((f) => {
                      const n = f.id === "due" ? totals.due : f.id === "parked" ? totals.parked : f.id === "unchecked" ? totals.toLearn : null;
                      if (n === 0 && filter !== f.id) return null;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          role="radio"
                          aria-checked={filter === f.id}
                          onClick={() => setFilter(f.id)}
                          className={cx("rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap transition", filter === f.id ? "bg-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
                        >
                          {f.label}
                          {n ? <span className="ml-1 text-ink-3 tabular-nums">{n}</span> : null}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    aria-pressed={crossLinks}
                    onClick={() => setCrossLinks(!crossLinks)}
                    className={cx(
                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] whitespace-nowrap backdrop-blur transition",
                      crossLinks ? "border-accent/50 bg-accent-soft text-ink" : "border-line bg-surface/85 text-ink-3 hover:text-ink",
                    )}
                    title="Show every link between topics"
                  >
                    <ArrowLeftRight size={12} />
                    Cross-links
                  </button>
                </div>
              </div>
              {selected && (
                // Below the toolbar, so opening it never reflows the toolbar or moves the map.
                <div className="absolute right-3 bottom-3 z-20" style={{ width: PANEL_W, top: toolbarH + 18 }}>
                  <ClaimPanel overlay claimId={selected} onClose={() => setSelected(null)} onSelect={(id) => setSelected(id)} />
                </div>
              )}
              {data.truncated && (
                <p
                  className="pointer-events-none absolute -translate-x-1/2 rounded-full border border-line bg-surface/90 px-2.5 py-1 text-[11.5px] whitespace-nowrap text-ink-3"
                  style={{ top: toolbarH + 18, left: `calc((100% - ${selected ? PANEL_W + 12 : 0}px) / 2)` }}
                >
                  Showing the {data.nodes.length} most connected of {data.totalClaims} ideas
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>

    </div>
  );
}

/** Practice every idea in this island that's been learned or brought in (worked out on the server, past the cap). */
function PracticeTopic({ topicId, name }: { topicId: string; name: string }) {
  const navigate = useNavigate();
  const go = useAction(async () => {
    const { chatId } = await rpc("chats.createPractice", { topicId, title: name.length > 60 ? `${name.slice(0, 57)}…` : name });
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  });
  return (
    <button
      type="button"
      disabled={go.busy}
      onClick={() => void go.run()}
      className="no-drag inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-2 transition hover:border-line-strong hover:text-ink disabled:opacity-60"
      title="A practice session on this topic's ideas"
    >
      <Dumbbell size={12} className="text-accent" /> Practice this topic
    </button>
  );
}

function TopicChip({ label, color, progress, active, onClick }: { label: string; color?: string; progress?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx("relative flex max-w-[190px] shrink-0 items-center gap-1.5 overflow-hidden rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap transition", active ? "bg-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
      title={label}
    >
      {color && <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />}
      <span className="truncate">{label}</span>
      {color && progress !== undefined && (
        <span className="absolute inset-x-2 bottom-0 h-[2px] rounded-full bg-line">
          <span className="block h-full rounded-full" style={{ width: `${Math.round(progress * 100)}%`, background: color }} />
        </span>
      )}
    </button>
  );
}
