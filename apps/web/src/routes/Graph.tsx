import type { Claim, GraphNodeView, ServerEvent } from "@lati/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowLeftRight, ChevronLeft, ChevronRight, Dumbbell, Network, Search, Target, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ClaimPanel } from "../components/ClaimPanel.tsx";
import { FactDetails, FactList, FactScoreBadge, PracticeFacts } from "../components/Facts.tsx";
import { factMatchesFilter, FILTERS, IslandMap, matchesFilter, topicColor, type MapFilter } from "../components/IslandMap.tsx";
import { useMapMenu } from "../components/MapMenu.tsx";
import { NavButton, useMobileNav } from "../components/MobileNav.tsx";
import { factNodes, nodeOfFact } from "../lib/factMap.ts";
import { factMatches } from "../lib/facts.ts";
import { cx } from "../lib/format.ts";
import { usePractice } from "../lib/practice.ts";
import { errorText, remote, rpc, useRpc } from "../lib/rpc.ts";
import { plural } from "../lib/tree.ts";

type GraphSearch = { goal?: string; topic?: string; claim?: string; fact?: string; set?: string };

const PANEL_W = 320;

const refresh = (e: ServerEvent) => e.type === "graph.changed" || e.type === "chats.changed";

export function GraphPage() {
  const search = useSearch({ from: "/graph" });
  const navigate = useNavigate({ from: "/graph" });
  const goalId = search.goal ?? null;
  const selected = search.claim ?? null;
  // Past the size cap, the server keeps the open claim in the map only if asked.
  const [keepId, setKeepId] = useState<string | null>(null);
  const { data: fresh } = useRpc("graph.get", { goalId, claimId: keepId }, refresh);
  // The last graph stays while a new one loads, so the map and its camera stay put.
  const last = useRef(fresh);
  if (fresh) last.current = fresh;
  const data = fresh ?? last.current;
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
  // Measured before paint, so the first fit knows how tall a wrapped toolbar is.
  useLayoutEffect(() => {
    const el = toolbar.current;
    if (!el) return;
    setToolbarH(el.offsetHeight);
    const ro = new ResizeObserver(() => setToolbarH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasMap]);

  useEffect(() => {
    const el = chips.current;
    if (!el) return;
    el.querySelector<HTMLElement>("[aria-pressed='true']")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    updateChipFade();
    const ro = new ResizeObserver(updateChipFade);
    ro.observe(el);
    return () => ro.disconnect();
  }, [search.topic, goalId, data?.focusTopicId, data?.topics.length, data !== undefined]);

  const drawnTopics = useMemo(() => new Set([...(data?.nodes ?? []), ...(data?.collections ?? [])].map((n) => n.topicId)), [data]);
  const factGroups = useMemo(() => (data ? factNodes(data) : []), [data]);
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
        if (patch.fact === undefined) delete next.fact;
        if (patch.set === undefined) delete next.set;
        if (patch.fact || patch.set) delete next.claim;
        return next;
      },
    });
  const topicOfClaim = (id: string | null) => (id ? (data?.nodes.find((n) => n.id === id)?.topicId ?? null) : null);
  const setFocus = (topicId: string | null) =>
    go(topicId !== null && selected && topicOfClaim(selected) !== topicId ? { topic: topicId, claim: undefined } : { topic: topicId ?? undefined });
  const fact = search.fact ? data?.facts.find((f) => f.id === search.fact) : undefined;
  const factNode = fact ? nodeOfFact(factGroups, fact.id) : search.set ? (factGroups.find((n) => n.id === `set:${search.set}`) ?? null) : null;
  const openFact = (factId: string) => {
    const t = nodeOfFact(factGroups, factId)?.topicId;
    go({ fact: factId, ...(focus && t && t !== focus ? { topic: t } : {}) });
  };
  const openFactNode = (nodeId: string) => {
    const t = factGroups.find((n) => n.id === nodeId)?.topicId;
    const topic = focus && t && t !== focus ? { topic: t } : {};
    if (nodeId.startsWith("fact:")) go({ fact: nodeId.slice(5), ...topic });
    else go({ set: nodeId.slice(4), ...topic });
  };
  const setSelected = (claimId: string | null) => {
    const t = topicOfClaim(claimId);
    go(claimId && focus && t && t !== focus ? { claim: claimId, topic: t } : { claim: claimId ?? undefined });
  };

  const mapMenu = useMapMenu({
    view: data,
    onOpen: (t) => ("claimId" in t ? setSelected(t.claimId) : setFocus(t.topicId)),
    onDeleted: (t) => {
      if ("claimId" in t && t.claimId === selected) go({ claim: undefined });
      if ("topicId" in t && (t.topicId === focus || topicOfClaim(selected) === t.topicId)) go({ topic: undefined, claim: undefined });
    },
  });

  useEffect(() => {
    if (!selected || keepId !== selected || !focus) return;
    const t = topicOfClaim(selected);
    if (t && t !== focus) go({ topic: t });
  }, [data, keepId]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return [];
    return data.nodes.filter((n) => matchesFilter(n, filter) && (n.name.toLowerCase().includes(q) || n.statement.toLowerCase().includes(q)));
  }, [query, data, filter]);
  const factHits = useMemo(() => (query.trim() && data ? data.facts.filter((f) => factMatchesFilter(f, filter) && factMatches(f, query)) : []), [query, data, filter]);
  const hits = matches.length + factHits.length;
  const [offMap, setOffMapState] = useState<{ query: string; items: Claim[]; error?: string }>({ query: "", items: [] });
  const setOffMap = (items: Claim[], q = query.trim(), error?: string) => setOffMapState({ query: q, items, error });
  const [dismissed, setDismissed] = useState<string | null>(null);
  const showFacts = factHits.length > 0 && dismissed !== query;
  const showOffMap = (offMap.items.length > 0 || offMap.error) && offMap.query === query.trim() && dismissed !== query;
  useEffect(() => {
    const q = query.trim();
    if (!data?.truncated || q.length < 2) return setOffMap([]);
    let live = true;
    const t = setTimeout(() => {
      // Excluded before the server's limit, so drawn ideas can't crowd out undrawn ones.
      void rpc("graph.search", { query: q, limit: 8, exclude: data.nodes.map((n) => n.id) })
        .then((found) => live && setOffMap(found, q))
        .catch((e: unknown) => live && setOffMap([], q, errorText(e)));
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, data]);
  const [matchIndex, setMatchIndex] = useState(-1);
  useEffect(() => setMatchIndex(-1), [query, filter]);
  useEffect(() => setMatchIndex((i) => (i >= hits ? hits - 1 : i)), [hits]);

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
      if (selected || factNode) setSelected(null);
      else if (focus) setFocus(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const jumpToMatch = (back: boolean) => {
    if (hits === 0) return;
    const i = matchIndex < 0 ? (back ? hits - 1 : 0) : (matchIndex + (back ? -1 : 1) + hits) % hits;
    setMatchIndex(i);
    if (i < matches.length) setSelected(matches[i]!.id);
    else openFact(factHits[i - matches.length]!.id);
  };

  const totals = useMemo(() => {
    const t = { known: 0, due: 0, parked: 0, toLearn: 0, facts: 0, factsHeld: 0 };
    for (const x of data?.topics ?? []) {
      if (focus && x.id !== focus) continue;
      t.known += x.known;
      t.due += x.due + x.factsDue;
      t.facts += x.facts;
      t.factsHeld += x.factsHeld;
      t.parked += x.parked;
      t.toLearn += x.claims - x.known - x.parked;
    }
    return t;
  }, [data, focus]);

  const empty = data && data.nodes.length === 0;
  const { phone } = useMobileNav();
  const panelInset = (selected || factNode) && !phone ? PANEL_W + 12 : 0;

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex h-[52px] shrink-0 items-center gap-2 border-b border-line/70 px-5 max-md:h-14 max-md:gap-1 max-md:px-2">
          <NavButton />
          <nav className="no-drag flex min-w-0 items-center gap-1 text-[13.5px]">
            <button
              type="button"
              onClick={() => setFocus(null)}
              className={cx("shrink-0 rounded-md px-1.5 py-0.5 font-medium", focusTopic ? "text-ink-2 hover:bg-ink/5 hover:text-ink" : "cursor-default text-ink")}
            >
              {phone && focusTopic ? "Map" : "Knowledge map"}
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
          {focusTopic && focusTopic.practicable + focusTopic.facts > 0 && <PracticeTopic topicId={focusTopic.id} name={focusTopic.name} />}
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
              {totals.facts > 0 && ` · ${totals.factsHeld}/${totals.facts} facts`}
            </span>
          )}
          <div
            className="no-drag relative ml-auto w-56 shrink-0 max-md:w-auto max-md:min-w-[7.5rem] max-md:flex-1 max-md:basis-0"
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
                if (e.key === "Escape" && (showOffMap || showFacts)) {
                  e.preventDefault();
                  setDismissed(query);
                }
              }}
              onFocus={() => setDismissed(null)}
              placeholder={data?.facts.length ? "Find an idea or fact…" : "Find an idea…"}
              aria-label="Find an idea or fact"
              className={cx("w-full rounded-md border border-line bg-surface py-1 pl-7 text-[12.5px] outline-none placeholder:text-ink-3 focus:border-line-strong max-md:py-2", query ? "pr-16" : phone || remote ? "pr-3" : "pr-9")}
            />
            {query ? (
              <span className="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1.5">
                <span className="text-[11px] text-ink-3 tabular-nums">{matchIndex >= 0 ? `${matchIndex + 1}/${hits}` : hits}</span>
                <button type="button" onClick={() => setQuery("")} className="text-ink-3 hover:text-ink" aria-label="Clear search">
                  <X size={12} />
                </button>
              </span>
            ) : phone || remote ? null : (
              <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 font-sans text-[10.5px] text-ink-3 [@media(hover:none)]:hidden">⌘F</kbd>
            )}
            {(showOffMap || showFacts) && (
              <div className="absolute top-full right-0 z-30 mt-1 max-h-[60vh] w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-lg">
                {showFacts && <p className="px-2 pt-1 pb-1.5 text-[11px] text-ink-2">Facts</p>}
                {showFacts && factHits.slice(0, 8).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      openFact(f.id);
                      setDismissed(query);
                    }}
                    className="tap flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left hover:bg-raised"
                  >
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{f.cue} <span className="text-ink-2">· {f.answer}</span></span>
                    <FactScoreBadge fact={f} />
                  </button>
                ))}
                {showFacts && factHits.length > 8 && <p className="px-2 py-1.5 text-[11.5px] text-ink-2">{factHits.length - 8} more. Press Enter to go through them.</p>}
                {showOffMap && <p className="px-2 pt-1 pb-1.5 text-[11px] text-ink-3">{offMap.error ? `Couldn't search beyond the map: ${offMap.error}` : "Not drawn on the map"}</p>}
                {showOffMap && offMap.items.map((c) => (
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
                <p className="mt-1 text-[12.5px] text-ink-3">{remote ? "Start a goal to grow it." : "Start a goal, or import your LearnHarness graph in Settings."}</p>
              </div>
            </div>
          ) : data ? (
            <>
              <IslandMap
                view={data}
                focus={focus}
                selected={selected}
                selectedFact={factNode && { node: factNode.id, factId: fact?.id ?? null }}
                onSelectFact={openFactNode}
                query={query}
                filter={filter}
                crossLinks={crossLinks}
                onFocus={setFocus}
                onSelect={setSelected}
                onCrossLinks={setCrossLinks}
                goalLinked={goalId !== null && data.goal?.id === goalId}
                insetTop={toolbarH + 20 + (data.truncated ? 32 : 0)}
                insetRight={panelInset}
                onMenu={mapMenu.open}
              />
              {mapMenu.element}
              <div ref={toolbar} className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-2">
                <div
                  ref={chips}
                  onScroll={updateChipFade}
                  className="pointer-events-auto flex max-w-full min-w-0 [scrollbar-width:none] gap-1 overflow-x-auto rounded-lg border border-line bg-surface/85 p-1 backdrop-blur"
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
                      const n = f.id === "due" ? totals.due : f.id === "parked" ? totals.parked : f.id === "unchecked" ? totals.toLearn : f.id === "facts" ? totals.facts : null;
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
              {(selected || factNode) && (
                // Below the toolbar, so opening it never reflows the toolbar or moves the map.
                <div
                  className="absolute right-3 bottom-3 z-20 max-md:right-2 max-md:bottom-[max(0.5rem,env(safe-area-inset-bottom))] max-md:left-2"
                  style={phone ? { top: `max(${toolbarH + 18}px, 42%)` } : { width: PANEL_W, top: toolbarH + 18 }}
                >
                  {selected ? (
                    <ClaimPanel overlay claimId={selected} onClose={() => setSelected(null)} onSelect={(id) => setSelected(id)} onFact={openFact} />
                  ) : (
                    <FactPanel
                      key={search.fact ?? search.set}
                      node={factNode!}
                      factId={fact?.id ?? null}
                      ideas={data.nodes}
                      onFact={openFact}
                      onIdea={(id) => setSelected(id)}
                      onSet={() => openFactNode(factNode!.id)}
                      onClose={() => setSelected(null)}
                    />
                  )}
                </div>
              )}
              {data.truncated && (
                <p
                  className="pointer-events-none absolute -translate-x-1/2 rounded-full border border-line bg-surface/90 px-2.5 py-1 text-[11.5px] whitespace-nowrap text-ink-3"
                  style={{ top: toolbarH + 18, left: `calc((100% - ${panelInset}px) / 2)` }}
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

/** One fact, or a set to look through: how recall is going, and the ideas that use it. */
function FactPanel({ node, factId, ideas, onFact, onIdea, onSet, onClose }: { node: ReturnType<typeof factNodes>[number]; factId: string | null; ideas: GraphNodeView[]; onFact: (id: string) => void; onIdea: (id: string) => void; onSet: () => void; onClose: () => void }) {
  const inSet = node.facts.length > 1;
  const names = new Map(ideas.map((n) => [n.id, n.name]));
  return (
    <aside aria-label={factId ? "Fact" : "Set of facts"} className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-line-strong bg-surface/95 shadow-[0_16px_40px_rgb(0_0_0/0.28)] backdrop-blur" onPointerDown={(e) => e.stopPropagation()}>
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        {factId && inSet ? (
          <button type="button" onClick={onSet} className="tap inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 text-[12.5px] text-ink-2 hover:text-ink">
            <ChevronLeft size={14} className="shrink-0" /> <span className="truncate">{node.name}</span>
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={onClose} className="grid size-7 shrink-0 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink max-md:size-10" title="Close" aria-label="Close">
          <X size={15} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {factId ? (
          <FactDetails factId={factId} titled onIdea={onIdea} onDeleted={onClose} />
        ) : (
          <>
            <h2 className="font-reading text-[24px] leading-tight tracking-tight break-words text-ink">{node.name}</h2>
            <p className="mt-1 mb-3 text-[13px] text-ink-2">
              {node.held} of {plural(node.facts.length, "fact")} held
            </p>
            <PracticeFacts factIds={node.facts.map((f) => f.id)} title={node.name} label="Practice this set" />
            {node.claimIds.length > 0 && (
              <section className="mt-5">
                <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-2 uppercase">Used in</h4>
                <ul className="space-y-1">
                  {node.claimIds.map((id) => (
                    <li key={id}>
                      <button type="button" onClick={() => onIdea(id)} className="tap flex w-full items-baseline gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[13px] font-medium text-ink transition hover:border-line-strong">
                        <span className="min-w-0 flex-1 break-words">{names.get(id)}</span>
                        <span className="text-[12px] font-normal text-ink-2 tabular-nums">{plural(node.facts.filter((f) => f.claimIds.includes(id)).length, "fact")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section className="mt-5">
              <h4 className="mb-1 text-[11px] font-medium tracking-wide text-ink-2 uppercase">Facts</h4>
              <FactList facts={node.facts} onOpen={onFact} />
            </section>
          </>
        )}
      </div>
    </aside>
  );
}

function PracticeTopic({ topicId, name }: { topicId: string; name: string }) {
  const practice = usePractice();
  return (
    <button
      type="button"
      disabled={practice.busy}
      onClick={() => void practice.run({ topicId, title: name })}
      className="no-drag inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-2 transition hover:border-line-strong hover:text-ink disabled:opacity-60 max-md:py-2"
      title="A practice session on this topic's ideas and facts"
    >
      <Dumbbell size={12} className="text-accent" /> <span className="max-md:hidden">Practice this topic</span>
      <span className="md:hidden">Practice</span>
    </button>
  );
}

function TopicChip({ label, color, progress, active, onClick }: { label: string; color?: string; progress?: number; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cx("relative flex max-w-[190px] shrink-0 items-center gap-1.5 overflow-hidden rounded-md px-2 py-0.5 text-[12px] whitespace-nowrap transition max-md:py-1.5 max-md:text-[13px]", active ? "bg-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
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
