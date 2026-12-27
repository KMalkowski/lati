import { Check, Crosshair, Flag, Maximize2, Minus, Plus, RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../lib/format.ts";
import { connectedPath, topic, type PlanGraph, type PlanNode } from "../lib/planGraph.ts";
import { edgeKey } from "../lib/tree.ts";
import { layoutBranch, pathThrough } from "../lib/treeLayout.ts";
import { usePhone } from "../lib/useNarrow.ts";

export type Camera = { zoom: number; left: number; top: number };
const MAX = 2;
const MIN = 0.25;


export function PlanCanvas({ graph, full, selected, onOpen, toolbar, floating, cameras, address }: {
  graph: PlanGraph;
  full: boolean;
  selected?: string;
  onOpen: (node: PlanNode) => void;
  toolbar: ReactNode;
  /** Small screens: the zoom controls sit over the diagram's corner instead of taking a row. */
  floating: boolean;
  cameras: Map<string, Camera>;
  address: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(() => cameras.get(address)?.zoom ?? 1);
  const [hover, setHover] = useState<string | null>(null);
  const highlight = hover ?? selected ?? graph.center;
  const factIds = useMemo(() => new Set(graph.nodes.filter((n) => n.facts).map((n) => n.id)), [graph.nodes]);
  const lit = useMemo(() => connectedPath(graph.edges, highlight), [graph.edges, highlight]);
  const [layout, setLayout] = useState<ReturnType<typeof layoutBranch> | null>(null);

  const [compact, setCompact] = useState(false);
  // An upright phone has more height than width, so the full map grows downwards.
  const upright = usePhone();
  const shape = `${compact} ${upright}`;
  const margin = compact ? 12 : 36;
  useLayoutEffect(() => {
    if (full) return;
    const el = scroller.current!;
    const resize = () => setCompact(el.clientWidth < 550);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [full]);

  // Measure unscaled text so changing the zoom never relays out the graph.
  useLayoutEffect(() => {
    const buttons = surface.current!.querySelectorAll<HTMLButtonElement>("[data-plan-node]");
    const sizes = new Map(Array.from(buttons, (el) => [el.dataset.planNode!, { w: el.offsetWidth, h: el.offsetHeight }]));
    setLayout(layoutBranch(graph.nodes.map((n) => n.id), graph.edges, (id) => sizes.get(id)!,
      full ? (upright ? { direction: "TB", ranksep: 64, nodesep: 16 } : { direction: "LR", ranksep: 95, nodesep: 32 }) : { direction: "TB", ranksep: compact ? 64 : 80, nodesep: compact ? 14 : 28 }));
  }, [graph, full, compact, upright]);

  const width = (layout?.w ?? 0) + 2 * margin;
  const height = (layout?.h ?? 0) + 2 * margin;
  const initialized = useRef(false);
  const anchor = useRef<{ x: number; y: number; left: number; top: number; old: number; fit: boolean } | null>(null);
  const lastShape = useRef(shape);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const gesture = useRef<{ d: number; zoom: number } | null>(null);
  const save = () => {
    const el = scroller.current;
    if (initialized.current && el) cameras.set(address, { zoom, left: el.scrollLeft, top: el.scrollTop });
  };

  useLayoutEffect(() => {
    if (!layout) return;
    const el = scroller.current!;
    const p = layout.pos.get(graph.center);
    const a = anchor.current;
    if (!initialized.current || a?.fit || lastShape.current !== shape) {
      const prior = !initialized.current && cameras.get(address);
      const x = a?.fit || !p ? width / 2 : p.x + margin;
      const y = a?.fit || !p ? height / 2 : p.y + margin;
      el.scrollLeft = prior ? prior.left : x * zoom - el.clientWidth / 2;
      el.scrollTop = prior ? prior.top : y * zoom - el.clientHeight / 2;
      initialized.current = true;
    } else if (a) {
      // Preserve the graph point under the pointer, including centered diagrams smaller than the window.
      const offset = (pos: number, cursor: number, size: number, viewport: number) =>
        (pos + cursor - Math.max(0, viewport - size * a.old) / 2) * zoom / a.old - cursor;
      el.scrollLeft = offset(a.left, a.x, width, el.clientWidth);
      el.scrollTop = offset(a.top, a.y, height, el.clientHeight);
    }
    lastShape.current = shape;
    anchor.current = null;
    save();
  }, [zoom, layout]);

  const change = (value: number | "fit", event?: { clientX: number; clientY: number }) => {
    const el = scroller.current!;
    const fit = value === "fit";
    const next = fit ? Math.min(MAX, el.clientWidth / width, el.clientHeight / height)
      : Math.max(Math.min(MIN, zoom), Math.min(MAX, value));
    if (next === zoom) return;
    const rect = el.getBoundingClientRect();
    anchor.current = { old: zoom, fit, left: el.scrollLeft, top: el.scrollTop,
      x: event ? event.clientX - rect.left : el.clientWidth / 2, y: event ? event.clientY - rect.top : el.clientHeight / 2 };
    setZoom(next);
  };
  useEffect(() => {
    const el = scroller.current!;
    const pinch = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      change(zoom * Math.exp(-e.deltaY * 0.01), e);
    };
    const shortcuts = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !(e.target instanceof Element) ||
          e.target.closest("textarea, input, select, [contenteditable], [role=dialog], [role=menu], [data-plan-details]")) return;
      if (e.key === "+" || e.key === "=") change(zoom * 1.2);
      else if (e.key === "-") change(zoom / 1.2);
      else if (e.key === "0") change(1);
      else if (e.key.toLowerCase() === "f") change("fit");
      else return;
      e.preventDefault();
    };
    // Two fingers pinch to zoom around their midpoint; one finger scrolls natively.
    const spread = (t: TouchList) => {
      const a = t[0]!;
      const b = t[1]!;
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 };
    };
    const touchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) gesture.current = { d: spread(e.touches).d, zoom };
    };
    const touchMove = (e: TouchEvent) => {
      const g = gesture.current;
      if (!g || e.touches.length !== 2) return;
      e.preventDefault();
      const s = spread(e.touches);
      if (g.d > 0) change(g.zoom * (s.d / g.d), s);
    };
    const touchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) gesture.current = null;
    };
    el.addEventListener("wheel", pinch, { passive: false });
    el.addEventListener("touchstart", touchStart, { passive: true });
    el.addEventListener("touchmove", touchMove, { passive: false });
    el.addEventListener("touchend", touchEnd);
    el.addEventListener("touchcancel", touchEnd);
    window.addEventListener("keydown", shortcuts);
    return () => {
      el.removeEventListener("wheel", pinch);
      el.removeEventListener("touchstart", touchStart);
      el.removeEventListener("touchmove", touchMove);
      el.removeEventListener("touchend", touchEnd);
      el.removeEventListener("touchcancel", touchEnd);
      window.removeEventListener("keydown", shortcuts);
    };
  }, [zoom, width, height]);

  const preview = zoom < 0.8 && graph.nodes.find((node) => node.id === hover);
  const controls = <div role="group" aria-label="Map zoom" className={cx("plan-zoom", floating && "plan-zoom-floating")}>
    <button type="button" aria-label="Zoom out" title="Zoom out (−)" disabled={zoom <= MIN} onClick={() => change(zoom / 1.2)}><Minus size={17} /></button>
    <button type="button" title="Reset zoom (0)" aria-label="Reset zoom" className="w-14 tabular-nums" onClick={() => change(1)}>{Math.round(zoom * 100)}%</button>
    <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={zoom >= MAX} onClick={() => change(zoom * 1.2)}><Plus size={17} /></button>
    <button type="button" title="Fit map (F)" onClick={() => change("fit")}><Maximize2 size={15} /> Fit</button>
  </div>;
  return <>
    <div className="plan-toolbar">
      {toolbar}
      {!floating && controls}
    </div>
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={scroller} tabIndex={0} role="region" aria-label={full ? "Full dependency map" : "Focused connections"}
      className={cx("plan-viewport min-h-0 flex-1 overflow-auto overscroll-contain", compact && "plan-compact")} onScroll={save}
      onPointerDown={(e) => {
        // Touch scrolls the viewport natively.
        if (e.button !== 0 || e.pointerType === "touch" || (e.target as Element).closest("button")) return;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        e.currentTarget.scrollLeft = d.left + d.x - e.clientX;
        e.currentTarget.scrollTop = d.top + d.y - e.clientY;
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="grid min-h-full min-w-full place-items-center overflow-clip" style={{ width: width * zoom, height: height * zoom }}>
        <div className="relative overflow-clip" style={{ width: width * zoom, height: height * zoom }}>
          <div ref={surface} className="absolute origin-top-left" style={{ width, height, transform: `scale(${zoom})`, visibility: layout ? "visible" : "hidden" }}>
            <svg width={width} height={height} aria-hidden="true" className="pointer-events-none absolute inset-0">
              <defs>
                {["accent", "edge"].map((tone) => <marker key={tone} id={"plan-" + tone} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0 0L10 5 0 10Z" fill={`var(--color-${tone})`} />
                </marker>)}
              </defs>
              <g transform={`translate(${margin} ${margin})`}>
                {layout?.edges.map((e) => {
                  const key = edgeKey(e.from, e.to);
                  const on = lit.has(key);
                  const tone = on ? "accent" : "edge";
                  // A fact is used by an idea, not something it rests on: dashed, with no arrow.
                  if (factIds.has(e.from)) return <path key={key} d={pathThrough(e.points)} fill="none" stroke="var(--color-fact)" strokeWidth={1.6} strokeDasharray="5 5" opacity={hover && !on ? 0.4 : 1} />;
                  return <path key={key} d={pathThrough(e.points)} fill="none" stroke={`var(--color-${tone})`}
                    strokeWidth={on ? 2 : 1.5} opacity={on ? 1 : hover ? 0.28 : 0.78} markerEnd={`url(#plan-${tone})`} />;
                })}
              </g>
            </svg>
            {graph.nodes.map((n) => {
              const point = layout?.pos.get(n.id);
              const center = n.id === graph.center;
              const done = n.state === "known" || n.state === "placed" || n.milestone?.state === "reached";
              return (
                <button key={n.id} data-plan-node={n.id} type="button" aria-pressed={selected === n.id}
                  className={cx("plan-node", !full && center && "plan-center", n.state === "now" && "plan-now", n.facts && "plan-facts",
                    full && center && "plan-anchor", selected === n.id && "plan-selected")}
                  style={{ left: (point?.x ?? 0) + margin, top: (point?.y ?? 0) + margin }}
                  onPointerEnter={() => setHover(n.id)} onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(n.id)} onBlur={() => setHover(null)} onClick={() => onOpen(n)}>
                  <span className="mb-1.5 flex items-center justify-center gap-1.5 text-[13px] font-medium text-ink-2">
                    {n.milestone ? <i className="size-2.5 rounded-full" style={{ background: topic(n.milestone.order) }} />
                      : n.facts ? <RotateCcw size={14} /> : n.final ? <Flag size={14} /> : done ? <Check size={15} /> : n.state === "now" ? <Crosshair size={15} /> : null}
                    {n.label}
                  </span>
                  {n.name}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
    {floating && controls}
    </div>
    {preview && <div aria-hidden="true" className="pointer-events-none absolute inset-x-4 bottom-20 mx-auto w-fit max-w-[90%] rounded-lg border border-line bg-surface px-4 py-2 text-center text-base font-medium shadow-md">
      <span className="mr-2 text-sm text-ink-2">{preview.label}</span>{preview.name}
    </div>}
  </>;
}
