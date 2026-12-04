import type { ChatView, MilestoneView, Stage, TreeIdea, TreeView } from "@lati/contracts";
import { Check, Lock, Maximize2, Minus, Play, Plus, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../lib/format.ts";
import { rpc } from "../lib/rpc.ts";
import {
  allDropped,
  deriveStates,
  droppedMilestones,
  edgeKey,
  furtherOn,
  joinNames,
  keptMilestones,
  litEdges,
  lowerFirst,
  milestoneName,
  moreToGo,
  plural,
  readyNow,
  restsOn,
  selectedMilestone,
  supports,
  unlocks,
  type IdeaState,
} from "../lib/tree.ts";
import { composePlan, layoutBranch, milestoneArc, pathThrough, type Size } from "../lib/treeLayout.ts";
import { useNarrow } from "../lib/useNarrow.ts";
import { toast } from "./Toaster.tsx";
import { startBlocked, type TreeActions } from "./TreeActions.tsx";

const topic = (order: number) => `var(--color-topic-${((order % 8) + 8) % 8})`;

const IDEA_STATE_LABEL: Record<IdeaState, string> = {
  known: "known",
  placed: "you showed this",
  ready: "ready now",
  now: "learning now",
  locked: "not yet",
  aside: "set aside",
};

/**
 * A started tree goal, drawn as a tree: the final task on top with one stem, the milestones in rows in their order,
 * and the selected milestone's branch in its own panel below (laid out with dagre, premises below what rests on
 * them). Selecting an idea opens a sheet: what it rests on, what learning it unblocks, what's further on.
 */
export function TreePlan(props: {
  view: ChatView;
  tree: TreeView;
  actions: TreeActions;
  selected: string | null;
  onSelect: (key: string) => void;
  adding: boolean;
  onAdding: (open: boolean) => void;
}) {
  const { view, tree, actions } = props;
  const goalId = view.goal?.goal.id ?? "";
  const kept = keptMilestones(tree);
  const dropped = droppedMilestones(tree);
  const milestone = selectedMilestone(tree, props.selected);
  const key = milestone?.key ?? null;
  const ideas = useMemo(() => (key ? (tree.branches[key] ?? null) : null), [tree, key]);
  const [ideaId, setIdeaId] = useState<string | null>(null);
  useEffect(() => setIdeaId(null), [key]);
  const idea = ideas?.find((i) => i.id === ideaId) ?? null;
  const blocked = startBlocked(view);
  // A done goal starts nothing from the Plan: "Keep going" (in ⋯) reopens it first.
  const finished = view.goal?.goal.stage === "done";

  // Escape closes the sheet (menus and dialogs take it first).
  useEffect(() => {
    if (!idea) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA") return;
      setIdeaId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [idea]);

  const select = (k: string) => {
    props.onSelect(k);
    setIdeaId(null);
  };

  const ready = ideas ? readyNow(ideas) : [];
  const narrow = useNarrow(1180);

  return (
    <div className="relative flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* No ideas, nothing to be ready: a milestone not started says what it covers in its panel instead. */}
        {!finished && milestone && ideas && ideas.length > 0 && <Toolbar tree={tree} milestone={milestone} ideas={ideas} ready={ready} selectedIdea={ideaId} onIdea={setIdeaId} />}
        {props.adding && <AddMilestones actions={actions} onClose={() => props.onAdding(false)} />}
        <Canvas
          tree={tree}
          kept={kept}
          dropped={dropped}
          milestone={milestone}
          ideas={ideas}
          ideaId={ideaId}
          onMilestone={select}
          onIdea={(id) => setIdeaId((cur) => (cur === id ? null : id))}
          info={
            kept.length === 0 ? (
              <p className="text-[13px] text-ink-2">{allDropped(view.goal?.goal.stage === "done")}</p>
            ) : milestone && !ideas ? (
              <MilestoneInfo tree={tree} milestone={milestone} actions={actions} blocked={blocked} finished={finished} />
            ) : null
          }
          capstoneAction={
            tree.capstone?.state === "open" && !finished ? (
              <button
                type="button"
                disabled={!!blocked || actions.busy !== null}
                title={blocked ?? undefined}
                onClick={() => void actions.startCapstone()}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1 text-[12.5px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60"
              >
                <Play size={10} fill="currentColor" /> Start the final task
              </button>
            ) : null
          }
          headerAction={
            milestone && ideas && !finished ? (
              milestone.state === "stuck" ? (
                <StuckActions milestone={milestone} actions={actions} blocked={blocked} />
              ) : milestone.state === "ready" ? (
                <ContinueAction tree={tree} milestone={milestone} actions={actions} blocked={blocked} />
              ) : null
            ) : null
          }
        />
      </div>
      {idea && ideas && milestone && (
        <IdeaSheet
          key={idea.id}
          goalId={goalId}
          stage={view.goal?.goal.stage ?? null}
          tree={tree}
          milestone={milestone}
          ideas={ideas}
          idea={idea}
          overlay={narrow}
          onIdea={setIdeaId}
          onMilestone={select}
          onClose={() => setIdeaId(null)}
        />
      )}
    </div>
  );
}

function Toolbar({ tree, milestone, ideas, ready, selectedIdea, onIdea }: { tree: TreeView; milestone: MilestoneView; ideas: TreeIdea[]; ready: TreeIdea[]; selectedIdea: string | null; onIdea: (id: string) => void }) {
  let empty: string | null = null;
  if (milestone.state === "reached") empty = `${milestone.name} is reached`;
  else if (milestone.step === "measure") empty = "Finding where you are first";
  else if (ready.length === 0) empty = moreToGo(ideas) === 0 ? `${milestone.name}'s check is next` : "Nothing ready yet";
  return (
    <div className="flex min-h-[44px] shrink-0 flex-wrap items-center gap-x-1.5 gap-y-1.5 px-4 pt-3 pb-1">
      <span className="mr-1.5 text-[10.5px] font-medium tracking-[0.06em] text-ink-2 uppercase">Ready now</span>
      {empty ? (
        <span className="text-[12px] text-ink-2">{empty}</span>
      ) : (
        ready.map((i) => (
          <button
            key={i.id}
            type="button"
            onClick={() => onIdea(i.id)}
            aria-pressed={selectedIdea === i.id}
            className={cx(
              "rounded-full border bg-surface px-2.5 py-[3px] text-[12px] text-ink transition hover:bg-accent-soft",
              selectedIdea === i.id ? "border-accent bg-accent-soft" : "border-accent/80",
            )}
          >
            {i.name}
          </button>
        ))
      )}
      {tree.capstone?.state === "open" && <span className="ml-auto text-[12px] text-ink-2">Every milestone reached: the final task is open</span>}
    </div>
  );
}

function AddMilestones({ actions, onClose }: { actions: TreeActions; onClose: () => void }) {
  const [text, setText] = useState("");
  const busy = actions.busy === "add";
  return (
    <form
      className="mx-4 mt-1 mb-1 flex shrink-0 items-center gap-2 rounded-xl border border-line bg-surface p-2 pl-3 shadow-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text.trim();
        if (!t) return;
        void actions.addMilestones(t).then((ok) => ok && onClose());
      }}
    >
      <label htmlFor="add-milestones" className="shrink-0 text-[12px] font-medium text-ink-2">
        Add milestones
      </label>
      <input
        id="add-milestones"
        autoFocus
        value={text}
        maxLength={2000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
        placeholder="What else should it cover? e.g. motion, forms"
        className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-line-strong"
      />
      <button type="submit" disabled={!text.trim() || busy} className="rounded-lg bg-accent px-3 py-1 text-[12.5px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60">
        {busy ? "Adding…" : "Add"}
      </button>
      <button type="button" onClick={onClose} className="grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink" aria-label="Cancel">
        <X size={14} />
      </button>
    </form>
  );
}

// ─── The canvas ──────────────────────────────────────────────────────────────

/** Measures the drawn nodes (their real size, text wrapped), so dagre lays them out exactly. */
function useMeasure() {
  const els = useRef(new Map<string, HTMLElement>());
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const [sizes, setSizes] = useState<Map<string, Size>>(new Map());
  const ref = useCallback((id: string) => {
    let r = refs.current.get(id);
    if (!r) {
      r = (el) => {
        if (el) els.current.set(id, el);
        else els.current.delete(id);
      };
      refs.current.set(id, r);
    }
    return r;
  }, []);
  useLayoutEffect(() => {
    let changed = els.current.size !== sizes.size;
    const next = new Map<string, Size>();
    for (const [id, el] of els.current) {
      const s = { w: el.offsetWidth + 2, h: el.offsetHeight + 2 };
      next.set(id, s);
      const old = sizes.get(id);
      if (!old || old.w !== s.w || old.h !== s.h) changed = true;
    }
    if (changed) setSizes(next);
  });
  return { ref, sizes };
}

function Canvas(props: {
  tree: TreeView;
  kept: MilestoneView[];
  dropped: MilestoneView[];
  milestone: MilestoneView | null;
  ideas: TreeIdea[] | null;
  ideaId: string | null;
  onMilestone: (key: string) => void;
  onIdea: (id: string) => void;
  info: ReactNode;
  capstoneAction: ReactNode;
  headerAction: ReactNode;
}) {
  const { tree, kept, milestone, ideas, ideaId } = props;
  const { ref, sizes } = useMeasure();
  const states = useMemo(() => deriveStates(ideas ?? []), [ideas]);
  // Known ideas from other branches sit as chips at the top of the panel, not as nodes.
  const chips = useMemo(() => (ideas ?? []).filter((i) => i.from !== null && i.state === "known" && !i.milestone), [ideas]);
  const nodes = useMemo(() => (ideas ?? []).filter((i) => !chips.includes(i)), [ideas, chips]);
  const root = nodes.find((i) => i.milestone) ?? null;
  const ids = nodes.map((i) => `i:${i.id}`);
  const nodeSet = new Set(nodes.map((i) => i.id));
  const edges = nodes.flatMap((i) => i.premiseIds.filter((p) => nodeSet.has(p)).map((p) => [p, i.id] as const));
  const lit = useMemo(() => litEdges(ideas ?? [], ideaId), [ideas, ideaId]);

  const msIds = kept.map((m) => `ms:${m.key}`);
  const needed = [...(tree.capstone ? ["cap"] : []), ...msIds, ...(props.dropped.length ? ["dropped"] : []), ...(ideas ? [...ids, ...(chips.length || props.headerAction ? ["band"] : [])] : props.info ? ["info"] : [])];
  const ready = needed.every((id) => sizes.has(id));

  const layout = useMemo(() => {
    if (!ready) return null;
    const size = (id: string) => sizes.get(id)!;
    const branch = ideas ? layoutBranch(ids, edges.map(([a, b]) => [`i:${a}`, `i:${b}`] as const), size, { nodesep: 14, ranksep: 38 }) : null;
    const band = ideas && sizes.has("band") ? size("band") : null;
    const bandGap = band ? 16 : 0;
    const panel: Size = branch ? { w: Math.max(branch.w, band?.w ?? 0, 280), h: (band?.h ?? 0) + bandGap + branch.h } : props.info ? size("info") : { w: 280, h: 40 };
    const plan = composePlan({
      capstone: tree.capstone ? size("cap") : null,
      milestones: kept.map((m) => ({ key: m.key, size: size(`ms:${m.key}`) })),
      dropped: props.dropped.length ? size("dropped") : null,
      panel,
    });
    const bx = plan.content.x + (panel.w - (branch?.w ?? 0)) / 2;
    const by = plan.content.y + (band?.h ?? 0) + bandGap;
    return { plan, branch, panel, bx, by };
    // `ids`/`edges` follow `ideas`; sizes carry the rest.
  }, [ready, sizes, ideas, kept, tree.capstone, props.dropped.length, props.info !== null]);

  // Fit the whole plan in view (never enlarging); below MIN_FIT the labels get too small to read, so past it the
  // plan (the branch panel included) scrolls instead. Zoom steps from there.
  const scroller = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(0);
  const [availH, setAvailH] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      setAvail(el.clientWidth);
      setAvailH(el.clientHeight);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);
  const W = layout?.plan.width ?? 0;
  const H = layout?.plan.height ?? 0;
  // The legend and zoom controls sit over the bottom 56px.
  const fit = W && avail ? Math.max(MIN_FIT, Math.min(1, (avail - 24) / W, availH ? (availH - 56) / H : 1)) : 1;
  const k = zoom ?? fit;

  const pos = (id: string) => {
    if (!layout) return { left: 0, top: 0 };
    const { plan, branch, bx, by } = layout;
    if (id === "cap" && plan.cap) return { left: plan.cap.x, top: plan.cap.y };
    if (id.startsWith("ms:")) {
      const r = plan.milestones.get(id.slice(3));
      return r ? { left: r.x, top: r.y } : { left: 0, top: 0 };
    }
    if (id === "dropped" && plan.dropped) return { left: plan.dropped.x, top: plan.dropped.y };
    if (id.startsWith("i:") && branch) {
      const p = branch.pos.get(id);
      return p ? { left: bx + p.x, top: by + p.y } : { left: 0, top: 0 };
    }
    return { left: 0, top: 0 };
  };
  const place = (id: string) => ({ ...pos(id), visibility: ready ? ("visible" as const) : ("hidden" as const) });

  const sel = milestone ? layout?.plan.milestones.get(milestone.key) : undefined;
  const arcs = milestone
    ? [
        ...milestone.after.filter((a) => kept.some((m) => m.key === a)).map((a) => [a, milestone.key] as const),
        ...kept.filter((m) => m.after.includes(milestone.key)).map((m) => [milestone.key, m.key] as const),
      ]
    : [];

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} className="absolute inset-0 overflow-auto pb-14">
        <div className="relative mx-auto" style={{ width: W * k, height: H * k, minWidth: "100%" }}>
          <div className="absolute top-0 origin-top-left" style={{ width: W, height: H, transform: `scale(${k})`, left: Math.max(0, ((avail || W * k) - W * k) / 2) }}>
            {/* With every milestone dropped there's no branch to frame: just its line, no empty box. */}
            {layout && kept.length > 0 && (
              <div
                className="absolute rounded-[14px] border border-line bg-surface/70"
                style={{ left: layout.plan.panel.x - layout.plan.panel.w / 2, top: layout.plan.panel.y - layout.plan.panel.h / 2, width: layout.plan.panel.w, height: layout.plan.panel.h }}
              />
            )}
            {layout && (
              <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={W} height={H} aria-hidden>
                <defs>
                  <marker id="tree-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,0 L10,5 L0,10 z" fill="var(--color-accent)" />
                  </marker>
                  <marker id="tree-arrow-quiet" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,0 L10,5 L0,10 z" fill="var(--color-ink-3)" />
                  </marker>
                </defs>
                {/* One stem from the capstone to the row: it needs all of them. */}
                {layout.plan.cap && kept.length > 0 && (
                  <path d={`M${layout.plan.cap.x},${layout.plan.cap.y + layout.plan.cap.h / 2} L${layout.plan.cap.x},${layout.plan.lineY}`} stroke="var(--color-edge)" strokeWidth={1.2} opacity={0.7} fill="none" />
                )}
                {layout.plan.cap && layout.plan.line && (
                  <path d={`M${layout.plan.line.x1},${layout.plan.lineY} L${layout.plan.line.x2},${layout.plan.lineY}`} stroke="var(--color-edge)" strokeWidth={1.2} opacity={0.45} fill="none" />
                )}
                {/* "Comes after" arcs only for the selected milestone; the others say "needs X" on the node. */}
                {arcs.map(([a, b]) => {
                  const ra = layout.plan.milestones.get(a);
                  const rb = layout.plan.milestones.get(b);
                  if (!ra || !rb) return null;
                  return <path key={`${a}>${b}`} d={milestoneArc(ra, rb)} stroke="var(--color-ink-3)" strokeWidth={1.3} strokeDasharray="4 3" fill="none" markerEnd="url(#tree-arrow-quiet)" />;
                })}
                {sel && <circle cx={sel.x} cy={sel.y + sel.h / 2 + 9} r={3} fill="var(--color-accent)" />}
                {layout.branch?.edges.map((e) => {
                  const on = lit.has(edgeKey(e.from.slice(2), e.to.slice(2)));
                  const d = pathThrough(e.points.map((p) => ({ x: layout.bx + p.x, y: layout.by + p.y })));
                  return (
                    <path
                      key={`${e.from}>${e.to}`}
                      d={d}
                      fill="none"
                      stroke={on ? "var(--color-accent)" : "var(--color-edge)"}
                      strokeWidth={on ? 2 : 1.2}
                      opacity={on ? 1 : 0.75}
                      markerEnd={on ? "url(#tree-arrow)" : undefined}
                    />
                  );
                })}
              </svg>
            )}

            {tree.capstone && (
              <div ref={ref("cap")} style={place("cap")} className={cx(NODE, "max-w-[380px] rounded-[10px] border-2 px-4 py-[9px] text-[13.5px] font-semibold text-ink", tree.capstone.state === "reached" ? "border-known bg-known-soft" : tree.capstone.state === "current" ? "border-accent bg-surface" : "border-ink bg-surface")} title={tree.capstone.canDo}>
                {tree.capstone.name}
                <span className="block text-[11px] font-medium text-ink-2">
                  {tree.capstone.state === "reached"
                    ? "the final task · passed"
                    : tree.capstone.state === "unreached"
                      ? "the final task · not taken"
                      : tree.capstone.state === "current"
                        ? "final task · now"
                      : tree.capstone.state === "open"
                        ? "how it all connects · every milestone is reached"
                        : tree.kept === 0
                          ? "how it all connects"
                          : `how it all connects · opens when all ${plural(tree.kept, "milestone")} are reached`}
                </span>
                {props.capstoneAction}
                {tree.capstone.state === "reached" && <Tick />}
              </div>
            )}

            {kept.map((m) => (
              <MilestoneNode key={m.key} tree={tree} m={m} selected={m.key === milestone?.key} nodeRef={ref(`ms:${m.key}`)} style={place(`ms:${m.key}`)} onClick={() => props.onMilestone(m.key)} />
            ))}
            {props.dropped.length > 0 && (
              <p ref={ref("dropped")} style={place("dropped")} className={cx(NODE, "text-[11.5px] text-ink-2")}>
                Dropped: {props.dropped.map((m) => m.name).join(", ")}
              </p>
            )}

            {ideas && (chips.length > 0 || props.headerAction) && (
              <div
                ref={ref("band")}
                className="absolute flex flex-col items-start gap-1.5"
                style={layout ? { left: layout.plan.content.x, top: layout.plan.content.y } : { left: 0, top: 0, visibility: "hidden" }}
              >
                {props.headerAction}
                {chips.length > 0 && (
                  <>
                    <span className="text-[10px] font-medium tracking-[0.05em] text-ink-2 uppercase">Already known</span>
                    <div className="flex max-w-[640px] flex-wrap gap-1.5">
                      {chips.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => props.onIdea(c.id)}
                          aria-pressed={ideaId === c.id}
                          className={cx("rounded-full border-[1.5px] border-known bg-known-soft px-[9px] py-[2px] text-[11px] whitespace-nowrap text-ink transition hover:brightness-[0.97]", ideaId === c.id && "outline-2 outline-offset-2 outline-ink")}
                        >
                          ✓ {c.name}
                          <span className="text-ink-2"> · {c.from ? milestoneName(tree, c.from) : ""}</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}

            {ideas &&
              nodes.map((i) =>
                i === root && milestone ? (
                  <button
                    key={i.id}
                    ref={ref(`i:${i.id}`)}
                    type="button"
                    style={place(`i:${i.id}`)}
                    onClick={() => props.onIdea(i.id)}
                    aria-pressed={ideaId === i.id}
                    className={cx(NODE, MS_BASE, milestone.state === "reached" ? "border-known bg-known-soft" : "border-accent bg-surface", ideaId === i.id && SEL)}
                  >
                    <span className="-mx-1 -mt-0.5 mb-[5px] block h-[3px] rounded-sm" style={{ background: topic(milestone.order) }} />
                    {milestone.name}
                    <span className="block text-[10.5px] font-medium text-ink-2">
                      its branch · {milestone.known} of {plural(milestone.ideas, "idea")}
                    </span>
                  </button>
                ) : (
                  <IdeaNode key={i.id} tree={tree} idea={i} state={states.get(i.id) ?? i.state} selected={ideaId === i.id} nodeRef={ref(`i:${i.id}`)} style={place(`i:${i.id}`)} onClick={() => props.onIdea(i.id)} />
                ),
              )}
            {!ideas && props.info && (
              <div ref={ref("info")} className="absolute" style={layout ? { left: layout.plan.content.x, top: layout.plan.content.y } : { left: 0, top: 0, visibility: "hidden" }}>
                {props.info}
              </div>
            )}
          </div>
        </div>
      </div>

      <Legend aside={(ideas ?? []).some((i) => i.state === "aside")} />
      <div className="absolute right-4 bottom-3 z-10 flex flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
        <ZoomButton label="Zoom in" onClick={() => setZoom(Math.min(1.6, k * 1.2))}>
          <Plus size={13} />
        </ZoomButton>
        <ZoomButton label="Zoom out" onClick={() => setZoom(Math.max(0.4, k / 1.2))}>
          <Minus size={13} />
        </ZoomButton>
        <ZoomButton label="Fit to width" onClick={() => setZoom(null)}>
          <Maximize2 size={12} />
        </ZoomButton>
      </div>
    </div>
  );
}

/** The smallest zoom fitting may pick: below it, labels stop being readable. */
const MIN_FIT = 0.85;

const NODE = "absolute -translate-x-1/2 -translate-y-1/2 w-max text-center leading-[1.25]";
const MS_BASE = "max-w-[150px] rounded-[9px] border-2 px-2.5 py-[7px] text-[12px] font-semibold text-ink";
const SEL = "outline-2 outline-offset-[3px] outline-ink";

function MilestoneNode({ tree, m, selected, nodeRef, style, onClick }: { tree: TreeView; m: MilestoneView; selected: boolean; nodeRef: (el: HTMLElement | null) => void; style: React.CSSProperties; onClick: () => void }) {
  const waits = m.waitsOn.map((k) => milestoneName(tree, k));
  const sub =
    m.state === "reached" ? (
      `reached · ${plural(m.ideas, "idea")}`
    ) : m.state === "current" ? (
      m.step === "expand" ? (
        "drafting its ideas · now"
      ) : m.step === "measure" ? (
        "finding where you are · now"
      ) : (
        `${m.known} of ${plural(m.ideas, "idea")} · now`
      )
    ) : m.state === "stuck" ? (
      "Stuck: try again or drop"
    ) : m.state === "unreached" ? (
      "not reached"
    ) : m.state === "waiting" ? (
      <>
        <Lock size={9} className="mr-0.5 inline -translate-y-px" aria-hidden />
        needs {waits.join(", ")}
      </>
    ) : (
      "ready to start"
    );
  return (
    <button
      ref={nodeRef}
      type="button"
      style={style}
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${m.name}: ${typeof sub === "string" ? sub : `needs ${joinNames(waits)}`}`}
      title={m.canDo}
      className={cx(
        NODE,
        MS_BASE,
        "transition hover:brightness-[0.98]",
        m.state === "reached"
          ? "border-known bg-known-soft"
          : m.state === "current"
            ? "border-accent bg-surface"
            : m.state === "stuck"
              ? "border-parked bg-parked-soft"
              : m.state === "waiting" || m.state === "unreached"
                ? "border-dashed border-line-strong bg-canvas text-ink-2"
                : "border-ink-3 bg-surface",
        selected && m.state !== "current" && SEL,
      )}
    >
      <span className="-mx-1 -mt-0.5 mb-[5px] block h-[3px] rounded-sm" style={{ background: topic(m.order) }} />
      {m.name}
      <span className={cx("block text-[10.5px] font-medium", m.state === "stuck" ? "text-parked" : "text-ink-2")}>{sub}</span>
      {m.state === "current" && m.step === "teach" && (
        <span className="mt-[5px] block h-[3px] overflow-hidden rounded-sm bg-line">
          <span className="block h-full rounded-sm bg-accent" style={{ width: `${m.ideas ? (m.known / m.ideas) * 100 : 0}%` }} />
        </span>
      )}
      {m.state === "reached" && <Tick />}
    </button>
  );
}

function IdeaNode({ tree, idea, state, selected, nodeRef, style, onClick }: { tree: TreeView; idea: TreeIdea; state: IdeaState; selected: boolean; nodeRef: (el: HTMLElement | null) => void; style: React.CSSProperties; onClick: () => void }) {
  const sub = state === "now" ? "learning now" : state === "placed" ? "you showed this" : state === "aside" ? "set aside" : null;
  return (
    <button
      ref={nodeRef}
      type="button"
      style={style}
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${idea.name}, ${IDEA_STATE_LABEL[state]}${idea.from ? `, from ${milestoneName(tree, idea.from)}` : ""}`}
      className={cx(
        NODE,
        "max-w-[132px] rounded-[9px] border-[1.5px] px-[9px] py-[5px] text-[11.5px] transition",
        state === "known"
          ? "border-known bg-known-soft text-ink"
          : state === "placed"
            ? "border-known/50 bg-known-soft/50 text-ink"
            : state === "ready"
              ? "border-2 border-accent bg-accent-soft font-medium text-ink"
              : state === "now"
                ? "border-accent bg-accent font-semibold text-accent-ink shadow-[0_0_0_4px_var(--color-accent-soft)]"
                : state === "aside"
                  ? "border-dashed border-parked bg-parked-soft text-ink"
                  : "border-line-strong bg-canvas text-ink-2 hover:border-ink-3",
        selected && SEL,
      )}
    >
      {idea.name}
      {sub && <span className={cx("block text-[10.5px] font-medium", state === "now" ? "text-accent-ink/85" : state === "aside" ? "text-parked" : "text-ink-2")}>{sub}</span>}
      {idea.from && <span className={cx("block text-[9.5px] font-normal", state === "now" ? "text-accent-ink/85" : "text-ink-2")}>from {milestoneName(tree, idea.from)}</span>}
      {state === "known" && <Tick />}
    </button>
  );
}

function Tick() {
  return (
    <span className="absolute -top-[7px] -right-[7px] grid size-[15px] place-items-center rounded-full bg-known text-canvas" aria-hidden>
      <Check size={9} strokeWidth={3.4} />
    </span>
  );
}

function Legend({ aside }: { aside: boolean }) {
  const item = (cls: string, label: string) => (
    <span className="inline-flex items-center gap-[5px]">
      <i className={cx("inline-block size-2.5 rounded-[3px] border-[1.5px]", cls)} />
      {label}
    </span>
  );
  return (
    <div className="absolute bottom-3 left-4 z-10 flex flex-wrap gap-x-3.5 gap-y-1 rounded-lg border border-line bg-surface px-2.5 py-[5px] text-[11.5px] text-ink-2 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      {item("border-known bg-known-soft", "Known")}
      {item("border-2 border-accent", "Ready now")}
      {item("border-accent bg-accent", "Learning")}
      {item("border-line-strong bg-canvas", "Locked")}
      {aside && item("border-dashed border-parked bg-parked-soft", "Set aside")}
      {item("border-dashed border-line-strong", "Not started")}
    </div>
  );
}

function ZoomButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid h-7 w-[30px] place-items-center text-ink-2 transition not-first:border-t not-first:border-line hover:bg-raised hover:text-ink">
      {children}
    </button>
  );
}

// ─── Panels ──────────────────────────────────────────────────────────────────

/** A milestone that hasn't started: what it covers, and Start (or what it waits on). */
function MilestoneInfo({ tree, milestone: m, actions, blocked, finished }: { tree: TreeView; milestone: MilestoneView; actions: TreeActions; blocked: string | null; finished: boolean }) {
  const current = keptMilestones(tree).find((x) => x.state === "current" && x.key !== m.key);
  const waits = m.waitsOn.map((k) => milestoneName(tree, k));
  return (
    <div className="w-[440px] max-w-full text-left">
      <p className="text-[10.5px] font-medium tracking-[0.06em] text-ink-2 uppercase">
        {m.state === "current" ? "Starting" : m.state === "waiting" ? "Not started · waits" : m.state === "stuck" ? "Stuck" : m.state === "unreached" ? "Not reached" : "Not started"}
      </p>
      <h3 className="mt-1 text-[16px] font-semibold text-ink">{m.name}</h3>
      {m.canDo && <p className="mt-0.5 text-[13px] text-ink-2">You'll {lowerFirst(m.canDo)}</p>}
      {m.preview.length > 0 && (
        <ul className="mt-2.5 space-y-1">
          {m.preview.map((p) => (
            <li key={p} className="flex items-baseline gap-2 text-[12.5px] text-ink">
              <span className="size-1 shrink-0 -translate-y-0.5 rounded-full bg-ink-3" />
              {p}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2.5 text-[12px] text-ink-2">Its ideas are mapped when it starts, so they're grounded in where you are by then.</p>
      {finished ? (
        <p className="mt-3 text-[12.5px] text-ink-2">This goal is wrapped up. Keep going (in ⋯) to start it.</p>
      ) : m.state === "current" ? (
        <p className="mt-3 text-[12.5px] text-ink-2">The tutor is drafting its ideas now.</p>
      ) : m.state === "stuck" ? (
        <div className="mt-3">
          <StuckActions milestone={m} actions={actions} blocked={blocked} />
        </div>
      ) : m.state === "waiting" ? (
        <p className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
          <Lock size={12} /> Starts once {joinNames(waits)} {waits.length === 1 ? "is" : "are"} reached.
        </p>
      ) : (
        <div className="mt-3">
          <StartButton label="Start this milestone" milestone={m} actions={actions} blocked={blocked} current={current ?? null} />
        </div>
      )}
    </div>
  );
}

/** A milestone started before and paused (its branch is kept): pick it up where it was. */
function ContinueAction({ tree, milestone: m, actions, blocked }: { tree: TreeView; milestone: MilestoneView; actions: TreeActions; blocked: string | null }) {
  const current = keptMilestones(tree).find((x) => x.state === "current" && x.key !== m.key);
  return <StartButton label="Continue this milestone" milestone={m} actions={actions} blocked={blocked} current={current ?? null} />;
}

/** Start (or continue) a milestone, with why it can't right now, or what pauses if it does. */
function StartButton({ label, milestone: m, actions, blocked, current }: { label: string; milestone: MilestoneView; actions: TreeActions; blocked: string | null; current: MilestoneView | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <button
        type="button"
        disabled={!!blocked || actions.busy !== null}
        onClick={() => void actions.startMilestone(m.key)}
        className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60"
      >
        <Play size={11} fill="currentColor" /> {actions.busy === `start:${m.key}` ? "Starting…" : label}
      </button>
      {blocked ? <span className="text-[12px] text-ink-2">{blocked}.</span> : current && <span className="text-[12px] text-ink-2">{current.name} pauses where it is.</span>}
    </div>
  );
}

function StuckActions({ milestone, actions, blocked }: { milestone: MilestoneView; actions: TreeActions; blocked: string | null }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-parked/40 bg-parked-soft px-2.5 py-1.5 text-[12px] text-ink">
      <span className="font-medium text-parked">Stuck:</span>
      <span className="text-ink-2">the last checks didn't land.</span>
      <button
        type="button"
        disabled={!!blocked || actions.busy !== null}
        title={blocked ?? undefined}
        onClick={() => void actions.retry(milestone.key)}
        className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-0.5 font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
      >
        <RotateCcw size={11} /> Try again
      </button>
      <button type="button" onClick={() => actions.askDrop(milestone.key)} className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-ink transition hover:border-line-strong">
        Drop it
      </button>
    </div>
  );
}

// ─── The sheet ───────────────────────────────────────────────────────────────

function IdeaSheet(props: {
  goalId: string;
  stage: Stage | null;
  tree: TreeView;
  milestone: MilestoneView;
  ideas: TreeIdea[];
  idea: TreeIdea;
  overlay: boolean;
  onIdea: (id: string) => void;
  onMilestone: (key: string) => void;
  onClose: () => void;
}) {
  const { tree, milestone: m, ideas, idea } = props;
  const state = deriveStates(ideas).get(idea.id) ?? idea.state;
  const [busy, setBusy] = useState(false);
  const act = async (action: "know" | "unknow" | "park" | "unpark") => {
    setBusy(true);
    try {
      await rpc("goals.planAction", { goalId: props.goalId, claimId: idea.id, action });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);

  const held = state === "known" || state === "placed";
  const rests = restsOn(ideas, idea.id);
  const missing = rests.filter((p) => p.state !== "known" && p.state !== "placed");
  const next = held ? [] : unlocks(ideas, idea.id);
  const further = held ? [] : furtherOn(ideas, idea.id);
  const left = moreToGo(ideas);
  const name = (i: TreeIdea) => i.name;
  // The server changes nothing in a tree goal's plan while a milestone's questions are asked (the goal is at
  // "measure"), or once the goal is done: no actions then, not even Undo or Bring back.
  const frozen = props.stage === "measure" || props.stage === "done";

  const button = "rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] text-ink transition hover:border-line-strong disabled:opacity-60";
  const primary = "rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60";

  return (
    <aside
      aria-label={`${idea.name}, details`}
      className={cx(
        "flex w-[300px] shrink-0 flex-col border-l border-line bg-surface",
        props.overlay && "absolute inset-y-0 right-0 z-20 shadow-2xl",
      )}
    >
      <div className="flex items-start gap-2 px-[18px] pt-[18px]">
        <p className="min-w-0 flex-1 text-[10.5px] font-medium tracking-[0.06em] text-ink-2 uppercase">
          {idea.milestone ? `Milestone · ${m.state === "reached" ? "reached" : "its check"}` : `${m.name} · ${IDEA_STATE_LABEL[state]}`}
        </p>
        <button type="button" onClick={props.onClose} className="-mt-1 -mr-1 grid size-6 shrink-0 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink" aria-label="Close (Escape)" title="Close (Esc)">
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px]">
        <h3 ref={heading} tabIndex={-1} className="mt-1 text-[16px] font-semibold text-ink outline-none">
          {idea.name}
        </h3>
        {idea.statement ? (
          <p className="selectable mt-1 text-[13px] leading-relaxed text-ink-2">{idea.statement}</p>
        ) : (
          <p className="mt-1 text-[13px] text-ink-2 italic">Hidden until the questions are done</p>
        )}
        {idea.from && (
          <p className="mt-1.5 text-[12px] text-ink-2">
            From{" "}
            {/* A dropped milestone has no branch to open: its name is plain text. */}
            {tree.branches[idea.from] && tree.milestones.some((x) => x.key === idea.from && x.state !== "dropped") ? (
              <button type="button" onClick={() => props.onMilestone(idea.from!)} className="font-medium text-accent underline-offset-2 hover:underline">
                {milestoneName(tree, idea.from)}
              </button>
            ) : (
              milestoneName(tree, idea.from)
            )}
            {state !== "known" && ", taught here"}
          </p>
        )}
        {!idea.milestone && <StatePill state={state} missing={missing.length} />}

        {idea.milestone ? (
          <>
            {m.canDo && <Section title="Once it's reached">You'll {lowerFirst(m.canDo)}</Section>}
            <Section title="Progress">
              {m.state === "reached" ? "Reached in writing." : left > 0 ? `${plural(left, "more idea")}, then its check.` : "Its check is next."}
            </Section>
          </>
        ) : (
          <>
            {rests.length > 0 && (
              <List title="Rests on">
                {rests.map((p) => (
                  <Row key={p.id} onClick={() => props.onIdea(p.id)} label={p.name} sub={p.state === "known" ? "known" : p.state === "placed" ? "you showed this" : p.state === "aside" ? "set aside" : "still to learn"} ok={p.state === "known" || p.state === "placed"} />
                ))}
              </List>
            )}
            {held ? (
              supports(ideas, idea.id).length > 0 && (
                <List title="Supports">
                  {supports(ideas, idea.id).map((d) => (
                    <Row key={d.id} onClick={() => props.onIdea(d.id)} label={d.milestone ? `${d.name} (the milestone)` : d.name} />
                  ))}
                </List>
              )
            ) : (
              props.stage !== "done" && <List title="Learning this unblocks">
                {next.length ? (
                  next.map((u) => <Row key={u.id} onClick={() => props.onIdea(u.id)} label={u.milestone ? `${u.name}'s check` : u.name} sub="ready right after this" accent />)
                ) : (
                  <li className="border-b border-line py-[5px] text-[12.5px] text-ink-2">Nothing new yet{further.length ? ": see Further on" : ""}</li>
                )}
              </List>
            )}
            {props.stage !== "done" && further.length > 0 && (
              <List title="Further on">
                {further.map((f) => (
                  <Row key={f.idea.id} onClick={() => props.onIdea(f.idea.id)} label={f.idea.name} sub={f.alsoNeeds.length ? `also needs ${joinNames(f.alsoNeeds.map(name))}` : undefined} />
                ))}
              </List>
            )}
            {props.stage !== "done" && (
              <List title="Towards">
                <Row label={m.name} sub={m.state === "reached" ? "reached" : left > 0 ? `${plural(left, "more idea")}, then its check` : "its check is next"} />
              </List>
            )}
          </>
        )}

        {!idea.milestone && !frozen && (
          <div className="mt-3.5 flex flex-wrap gap-1.5">
            {state === "known" && idea.selfReported ? (
              <button type="button" disabled={busy} onClick={() => void act("unknow")} className={button}>
                Undo “I know this”
              </button>
            ) : state === "aside" ? (
              <button type="button" disabled={busy} onClick={() => void act("unpark")} className={button}>
                Bring back
              </button>
            ) : state !== "known" ? (
              <>
                <button type="button" disabled={busy} onClick={() => void act("know")} className={primary}>
                  I know this
                </button>
                {/* A borrowed idea belongs to another branch: it's never set aside from here. */}
                {idea.from === null && (
                  <button type="button" disabled={busy} onClick={() => void act("park")} className={button} title="Moves it aside, for another go later">
                    Set aside
                  </button>
                )}
              </>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}

function StatePill({ state, missing }: { state: IdeaState; missing: number }) {
  const text =
    state === "ready" ? "Nothing it rests on is missing" : state === "now" ? "Learning now" : state === "locked" ? `${plural(missing, "idea")} under it first` : state === "known" ? "Known" : state === "placed" ? "You showed this" : "Set aside, for another go";
  return (
    <span
      className={cx(
        "mt-2 inline-block rounded-full px-2 py-px text-[11px] font-semibold",
        state === "ready" || state === "now" ? "bg-accent-soft text-accent" : state === "known" || state === "placed" ? "bg-known-soft text-known" : state === "aside" ? "bg-parked-soft text-parked" : "bg-raised text-ink-2",
      )}
    >
      {text}
    </span>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <p className="text-[10.5px] font-medium tracking-[0.06em] text-ink-2 uppercase">{title}</p>
      <p className="mt-1 text-[12.5px] text-ink">{children}</p>
    </div>
  );
}

function List({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <p className="text-[10.5px] font-medium tracking-[0.06em] text-ink-2 uppercase">{title}</p>
      <ul className="mt-1">{children}</ul>
    </div>
  );
}

function Row({ label, sub, accent, ok, onClick }: { label: string; sub?: string | undefined; accent?: boolean; ok?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <span className="block text-[12.5px] text-ink">{label}</span>
      {sub && <span className={cx("block text-[11.5px]", accent ? "text-accent" : ok ? "text-known" : "text-ink-2")}>{sub}</span>}
    </>
  );
  return (
    <li className="border-b border-line">
      {onClick ? (
        <button type="button" onClick={onClick} className="-mx-1.5 block w-[calc(100%+12px)] rounded-md px-1.5 py-[5px] text-left transition hover:bg-raised">
          {body}
        </button>
      ) : (
        <div className="py-[5px]">{body}</div>
      )}
    </li>
  );
}
