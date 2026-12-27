import type { GraphFactView, GraphNodeView, GraphTopicView, GraphView } from "@lati/contracts";
import {
  ArrowLeftRight,
  Atom,
  BookOpen,
  Brain,
  Cpu,
  Database,
  FlaskConical,
  Globe,
  Landmark,
  Languages,
  Layers,
  Maximize2,
  Minus,
  Music,
  Plus,
  Server,
  ShieldCheck,
  Sigma,
  type LucideIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { islandBounds, layoutIslands, onTrail, pairKey, pathThrough, trailOf, type Island, type IslandLayout, type PlacedNode, type Point, type Trail } from "../lib/islands.ts";
import { factEdges, factNodes, factTrail, isFactNode, type FactEdge, type FactNode } from "../lib/factMap.ts";
import { factMatches } from "../lib/facts.ts";
import { cx } from "../lib/format.ts";

export type MapFilter = "all" | "due" | "parked" | "unchecked" | "facts";

export const FILTERS: { id: MapFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "due", label: "Due" },
  { id: "parked", label: "Still to crack" },
  { id: "unchecked", label: "To learn" },
  { id: "facts", label: "Facts" },
];

export const matchesFilter = (n: GraphNodeView, f: MapFilter) =>
  f === "all" || (f === "facts" ? false : f === "due" ? n.due : f === "parked" ? n.status === "parked" : !n.factsOnly && (n.status === "unknown" || n.status === "pending"));

export const factMatchesFilter = (f: Pick<GraphFactView, "due" | "state">, filter: MapFilter) =>
  filter === "all" || filter === "facts" || (filter === "due" ? f.due : filter === "unchecked" ? f.state === "new" : false);

export function topicColor(topics: readonly GraphTopicView[], id: string | null): string {
  const i = topics.findIndex((t) => t.id === id);
  if (i < 0 || topics[i]!.kind === "other") return "var(--color-topic-x)";
  const coloured = topics.slice(0, i).filter((t) => t.kind !== "other").length;
  return `var(--color-topic-${coloured % 8})`;
}

const ICONS: [RegExp, LucideIcon][] = [
  [/secur|auth|crypt|attack|threat|privacy/i, ShieldCheck],
  [/cach|storage|memo/i, Layers],
  [/server|ssr|render|backend|infra|kubernetes|cloud|deploy/i, Server],
  [/data|sql|database|query/i, Database],
  [/math|algebra|calculus|statistic|probab|geometry/i, Sigma],
  [/physic|quantum|mechanic/i, Atom],
  [/chem|biolog|science/i, FlaskConical],
  [/language|spanish|french|german|english|grammar|vocab/i, Languages],
  [/history|politic|econom|law/i, Landmark],
  [/music|guitar|piano/i, Music],
  [/mind|psycholog|neuro|learn/i, Brain],
  [/network|web|http|internet|browser/i, Globe],
  [/cpu|hardware|compiler|system|program|code|react|next|javascript|typescript/i, Cpu],
];
const iconFor = (name: string): LucideIcon => ICONS.find(([re]) => re.test(name))?.[1] ?? BookOpen;

interface Camera {
  x: number;
  y: number;
  k: number;
}

const MIN_K = 0.12;
const FIT_MIN_K = 0.005;
const READ_K = 1.05;
const MAX_K = 3;
const LABEL_PX = 11.5;
const LABEL_FONT = `500 ${LABEL_PX}px -apple-system, BlinkMacSystemFont, "SF Pro Text", Inter, system-ui, sans-serif`;
const LABEL_LINE = 14;
const LABEL_MAX_W = 156;
const NODE_R = 6.5;
const LOOSE_R = 4.6;
const CAPTION_PX = 58;
const PILL_NAME_MAX = 180;

const SET_R = 11;

const nodeR = (p: PlacedNode) => (p.id.startsWith("set:") ? SET_R : p.unlinked ? LOOSE_R : NODE_R);

let measureCtx: CanvasRenderingContext2D | null = null;
const widthCache = new Map<string, number>();
function textWidth(s: string): number {
  const hit = widthCache.get(s);
  if (hit !== undefined) return hit;
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (measureCtx) measureCtx.font = LABEL_FONT;
  const w = measureCtx ? measureCtx.measureText(s).width : s.length * 6.4;
  widthCache.set(s, w);
  return w;
}

function wrap(name: string): string[] {
  if (textWidth(name) <= LABEL_MAX_W) return [name];
  const words = name.split(/\s+/);
  let first = "";
  let i = 0;
  for (; i < words.length; i++) {
    const next = first ? `${first} ${words[i]}` : words[i]!;
    if (textWidth(next) > LABEL_MAX_W && first) break;
    first = next;
  }
  let second = words.slice(i).join(" ");
  if (textWidth(second) > LABEL_MAX_W) {
    while (second.length > 1 && textWidth(`${second}…`) > LABEL_MAX_W) second = second.slice(0, -1).trimEnd();
    second = `${second}…`;
  }
  return second ? [first, second] : [first];
}

interface PlacedLabel {
  id: string;
  lines: string[];
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  tone: "normal" | "strong" | "selected";
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function treeEdgePath(island: Island, a: PlacedNode, b: PlacedNode, trim = 0): string {
  const ra = Math.hypot(a.x - island.x, a.y - island.y);
  const rb = Math.hypot(b.x - island.x, b.y - island.y);
  const rm = (ra + rb) / 2;
  const c1x = island.x + Math.cos(a.angle) * rm;
  const c1y = island.y + Math.sin(a.angle) * rm;
  const c2x = island.x + Math.cos(b.angle) * rm;
  const c2y = island.y + Math.sin(b.angle) * rm;
  const [ex, ey] = pullBack(c2x, c2y, b.x, b.y, trim);
  return `M${a.x},${a.y} C${c1x},${c1y} ${c2x},${c2y} ${ex},${ey}`;
}

function bundledPath(a: PlacedNode, b: PlacedNode, rimA: Point, mid: Point, rimB: Point, trim = 0): string {
  const [ex, ey] = pullBack(rimB.x, rimB.y, b.x, b.y, trim);
  return `M${a.x},${a.y} Q${rimA.x},${rimA.y} ${mid.x},${mid.y} Q${rimB.x},${rimB.y} ${ex},${ey}`;
}

function crossEdgePath(a: PlacedNode, b: PlacedNode, via: { x: number; y: number }, trim = 0): string {
  const [ex, ey] = pullBack(via.x, via.y, b.x, b.y, trim);
  return `M${a.x},${a.y} Q${via.x},${via.y} ${ex},${ey}`;
}

function pullBack(cx0: number, cy0: number, x: number, y: number, by: number): [number, number] {
  if (by === 0) return [x, y];
  const d = Math.hypot(x - cx0, y - cy0) || 1;
  return [x - ((x - cx0) / d) * by, y - ((y - cy0) / d) * by];
}

interface IslandMapProps {
  view: GraphView;
  focus: string | null;
  selected: string | null;
  /** A fact or set picked on the map (its node), and the one fact within it. */
  selectedFact: { node: string; factId: string | null } | null;
  onSelectFact: (node: string) => void;
  query: string;
  filter: MapFilter;
  crossLinks: boolean;
  onFocus: (topicId: string | null) => void;
  onSelect: (claimId: string | null) => void;
  onCrossLinks: (on: boolean) => void;
  insetTop?: number;
  insetRight?: number;
  goalLinked?: boolean;
  onMenu?: (target: MapMenuTarget, x: number, y: number) => void;
}

export type MapMenuTarget = { claimId: string } | { topicId: string };

export function IslandMap({ view, focus, selected, selectedFact, onSelectFact, query, filter, crossLinks, onFocus, onSelect, onCrossLinks, insetTop = 56, insetRight = 0, goalLinked = false, onMenu }: IslandMapProps) {
  const menuRef = useRef(onMenu);
  menuRef.current = onMenu;
  const onMenuStable = useCallback((target: MapMenuTarget, x: number, y: number) => menuRef.current?.(target, x, y), []);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, k: 1 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const anim = useRef<number | null>(null);
  // Where the camera is heading; equals `cam` when nothing is animating.
  const goal = useRef<Camera>(cam);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [unlinkedOpen, setUnlinkedOpen] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const aspect = size.w > 0 && size.h > 0 ? Math.min(2.2, Math.max(0.8, size.w / size.h)) : 1.5;
  // Only the graph's shape re-arranges the map, not every refresh.
  const aspectBucket = Math.round(aspect * 2) / 2;
  const shape = useMemo(
    () => `${view.topics.map((t) => t.id).join("\u0000")}|${view.nodes.map((n) => `${n.id}:${n.topicId}:${n.links}`).join(",")}|${view.edges.map((e) => `${e.premiseId}>${e.claimId}`).join(",")}|${view.facts.map((f) => `${f.id}:${f.collectionId}:${f.claimIds.join("+")}`).join(",")}`,
    [view],
  );
  const facts = useMemo(() => factNodes(view), [view]);
  const factById = useMemo(() => new Map(facts.map((f) => [f.id, f])), [facts]);
  const usedIn = useMemo(() => factEdges(facts), [facts]);
  const factsRef = useRef({ facts, usedIn });
  factsRef.current = { facts, usedIn };
  const viewRef = useRef(view);
  viewRef.current = view;
  const layout: IslandLayout = useMemo(() => {
    const v = viewRef.current;
    const drawn = new Map<string, number>();
    for (const e of v.edges) {
      drawn.set(e.premiseId, (drawn.get(e.premiseId) ?? 0) + 1);
      drawn.set(e.claimId, (drawn.get(e.claimId) ?? 0) + 1);
    }
    // Facts hang outside the ideas that use them, so no idea changes ring.
    const topicOf = new Map(v.nodes.map((n) => [n.id, n.topicId ?? "other"]));
    const { facts: hung, usedIn: used } = factsRef.current;
    const home = new Map(hung.map((f) => [f.id, f.topicId]));
    return layoutIslands(
      v.topics,
      [
        ...v.nodes.map((n) => ({ id: n.id, topicId: n.topicId ?? "other", hiddenLinks: n.links > (drawn.get(n.id) ?? 0) })),
        ...hung.map((f) => ({ id: f.id, topicId: f.topicId, hiddenLinks: true })),
      ],
      [...v.edges, ...used.filter((e) => topicOf.get(e.claimId) === home.get(e.factNode)).map((e) => ({ premiseId: e.claimId, claimId: e.factNode }))],
      aspectBucket,
    );
  }, [shape, aspectBucket]);

  const nodeById = useMemo(() => new Map(view.nodes.map((n) => [n.id, n])), [view]);
  const topicById = useMemo(() => new Map(view.topics.map((t) => [t.id, t])), [view]);
  const color = useCallback((topicId: string | null) => topicColor(view.topics, topicId), [view.topics]);

  const fitTo = useCallback(
    (b: IslandLayout["bounds"], animate: boolean, pad = 48) => {
      if (size.w === 0 || size.h === 0) return;
      const bw = Math.max(1, b.maxX - b.minX);
      const bh = Math.max(1, b.maxY - b.minY);
      const top = insetTop + CAPTION_PX;
      const bottom = 52;
      const w = size.w - insetRight;
      // Fitting may zoom out further than the wheel allows, so very large maps still fit.
      const k = Math.min(MAX_K, Math.max(FIT_MIN_K, Math.min((w - pad * 2) / bw, (size.h - top - bottom - pad) / bh)));
      const target = { k, x: w / 2 - ((b.minX + b.maxX) / 2) * k, y: top + (size.h - top - bottom) / 2 - ((b.minY + b.maxY) / 2) * k };
      flyTo(target, animate);
    },
    [size.w, size.h, insetTop, insetRight],
  );

  const flyTo = (target: Camera, animate: boolean) => {
    goal.current = target;
    if (anim.current !== null) cancelAnimationFrame(anim.current);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate || reduce) {
      setCam(target);
      return;
    }
    const from = camRef.current;
    const start = performance.now();
    const dur = 480;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / dur);
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      // Zoom moves geometrically so it feels even.
      const k = from.k * (target.k / from.k) ** e;
      setCam({ k, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e });
      anim.current = t < 1 ? requestAnimationFrame(step) : null;
    };
    anim.current = requestAnimationFrame(step);
  };

  const focusIsland = focus ? layout.islands.get(focus) : undefined;
  const goalBounds = useMemo(() => {
    if (!goalLinked) return null;
    const ids = new Set(view.nodes.filter((n) => n.inGoal).map((n) => n.topicId ?? "other"));
    const list = [...ids].map((id) => layout.islands.get(id)).filter((i): i is Island => i !== undefined);
    if (list.length === 0) return null;
    const bs = list.map(islandBounds);
    return { minX: Math.min(...bs.map((b) => b.minX)), minY: Math.min(...bs.map((b) => b.minY)), maxX: Math.max(...bs.map((b) => b.maxX)), maxY: Math.max(...bs.map((b) => b.maxY)) };
  }, [goalLinked, view.nodes, layout]);
  const goalIslands = useMemo(
    () => (goalLinked && !selected && !selectedFact && !query.trim() && filter === "all" && view.nodes.some((n) => n.inGoal) ? new Set(view.nodes.filter((n) => n.inGoal).map((n) => n.topicId ?? "other")) : null),
    [goalLinked, view.nodes, selected, selectedFact, query, filter],
  );
  const fitCurrent = useCallback(
    (animate: boolean) => fitTo(focusIsland ? islandBounds(focusIsland) : (goalBounds ?? layout.bounds), animate, focusIsland ? 32 : 48),
    [fitTo, focusIsland, layout.bounds, goalBounds],
  );

  const picked = selected ?? selectedFact?.node ?? null;
  const revealSelected = useCallback(
    (animate: boolean) => {
      if (!picked || !layout.nodes.has(picked)) return;
      const links = selected ? view.edges : usedIn.map((e) => ({ premiseId: e.factNode, claimId: e.claimId }));
      const ids = [...pathThrough(picked, links)].filter((id) => layout.nodes.has(id));
      const c = goal.current;
      const w = size.w - insetRight;
      const top = insetTop + (focus !== null ? CAPTION_PX : 0);
      const padX = Math.min(LABEL_MAX_W + 16, w / 4);
      const padY = 36;
      const off = (id: string) => {
        const p = layout.nodes.get(id)!;
        const sx = p.x * c.k + c.x;
        const sy = p.y * c.k + c.y;
        return sx < padX || sx > w - padX || sy < top + padY || sy > size.h - 52 - padY;
      };
      const boxOf = (list: string[]) => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const id of list) {
          const p = layout.nodes.get(id)!;
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        }
        const k = Math.min((w - 2 * padX) / Math.max(1, maxX - minX), (size.h - top - 52 - 2 * padY) / Math.max(1, maxY - minY));
        return { minX, minY, maxX, maxY, k };
      };
      let frame = ids;
      let frameBox = boxOf(ids);
      if (frameBox.k < READ_K * 0.85) {
        const me = layout.nodes.get(picked)!;
        const near = links
          .flatMap((e) => (e.premiseId === picked ? [e.claimId] : e.claimId === picked ? [e.premiseId] : []))
          .filter((id) => layout.nodes.has(id))
          .toSorted((a, b) => Math.hypot(layout.nodes.get(a)!.x - me.x, layout.nodes.get(a)!.y - me.y) - Math.hypot(layout.nodes.get(b)!.x - me.x, layout.nodes.get(b)!.y - me.y));
        frame = [picked, ...near];
        frameBox = boxOf(frame);
        while (frameBox.k < READ_K * 0.85 && frame.length > 2) {
          frame = frame.slice(0, -1);
          frameBox = boxOf(frame);
        }
      }
      if (!frame.some(off) && c.k >= READ_K * 0.85) return;
      const { minX, minY, maxX, maxY } = frameBox;
      const fitK = frameBox.k;
      const k = Math.max(FIT_MIN_K, Math.min(fitK, Math.max(c.k, READ_K)));
      autoMoved.current = true;
      flyTo({ k, x: w / 2 - ((minX + maxX) / 2) * k, y: top + (size.h - top - 52) / 2 - ((minY + maxY) / 2) * k }, animate);
    },
    [picked, selected, usedIn, layout, view.edges, size.w, size.h, insetTop, insetRight, focus],
  );

  // A data refresh alone never moves the camera, so exploring isn't interrupted.
  const framed = useRef<{ focus: string | null; goal: string | null; islands: number; w: number; h: number; top: number; right: number } | null>(null);
  const autoMoved = useRef(false);
  const userMoved = useRef(false);
  useEffect(() => {
    if (size.w === 0) return;
    const prev = framed.current;
    const goalKey = goalLinked ? (view.goal?.id ?? "goal") : null;
    framed.current = { focus, goal: goalKey, islands: layout.islands.size, w: size.w, h: size.h, top: insetTop, right: insetRight };
    if (prev && prev.focus === focus && prev.goal === goalKey && prev.islands === layout.islands.size && prev.w === size.w && prev.h === size.h) {
      if (prev.top !== insetTop) {
        if (!userMoved.current) fitCurrent(false);
        else {
          const c = goal.current;
          flyTo({ ...c, y: c.y + (insetTop - prev.top) }, false);
        }
      }
      if (prev.right > 0 && insetRight === 0 && autoMoved.current) fitCurrent(true);
      return;
    }
    const animate = prev !== null && (prev.focus !== focus || prev.goal !== goalKey);
    fitCurrent(animate);
    autoMoved.current = false;
    userMoved.current = false;
    revealSelected(animate);
  }, [focus, layout, size.w, size.h, insetTop, insetRight, goalLinked, view.goal?.id]);

  const selectedPlaced = picked !== null && layout.nodes.has(picked);
  const revealedOnce = useRef(false);
  useEffect(() => {
    if (size.w === 0) return;
    if (!revealedOnce.current) {
      revealedOnce.current = true;
      if (framed.current !== null) return;
    }
    revealSelected(true);
  }, [picked, selectedPlaced, size.w > 0]);

  useEffect(() => setUnlinkedOpen(null), [focus]);
  useEffect(() => {
    if (!unlinkedOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setUnlinkedOpen(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [unlinkedOpen]);

  useEffect(() => () => void (anim.current !== null && cancelAnimationFrame(anim.current)), []);

  const stopFlight = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current);
    anim.current = null;
    autoMoved.current = false;
    userMoved.current = true;
  };
  const zoomAt = (factor: number, sx: number, sy: number) => {
    stopFlight();
    const c = camRef.current;
    const k = Math.min(MAX_K, Math.max(Math.min(MIN_K, c.k), c.k * factor));
    const f = k / c.k;
    const next = { k, x: sx - (sx - c.x) * f, y: sy - (sy - c.y) * f };
    goal.current = next;
    setCam(next);
  };

  // A trackpad pinch arrives as ctrl+wheel; plain scrolling pans, as in other macOS canvases.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-map-scroll]")) return;
      e.preventDefault();
      if (anim.current !== null) {
        cancelAnimationFrame(anim.current);
        anim.current = null;
      }
      autoMoved.current = false;
      userMoved.current = true;
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        zoomAt(Math.exp(-step * (e.ctrlKey ? 0.01 : 0.003)), e.clientX - rect.left, e.clientY - rect.top);
      } else {
        const c = camRef.current;
        const unit = e.deltaMode === 1 ? 16 : 1;
        const next = { ...c, x: c.x - e.deltaX * unit, y: c.y - e.deltaY * unit };
        goal.current = next;
        setCam(next);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const drag = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<number | null>(null);
  const spread = () => {
    const [a, b] = [...touches.current.values()];
    return a && b ? { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (e.pointerType === "touch") {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        pinch.current = spread()?.d ?? null;
        stopFlight();
        setHover(null);
        if (drag.current) drag.current.moved = true;
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        return;
      }
    }
    drag.current = { x: e.clientX, y: e.clientY, cx: camRef.current.x, cy: camRef.current.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const s = pinch.current !== null ? spread() : null;
      if (s && pinch.current) {
        const rect = (e.currentTarget as Element).getBoundingClientRect();
        if (s.d > 0) zoomAt(s.d / pinch.current, s.x - rect.left, s.y - rect.top);
        pinch.current = s.d;
        return;
      }
    }
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 4) {
      d.moved = true;
      setDragging(true);
      stopFlight();
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      setHover(null);
    }
    if (d.moved) {
      const next = { ...camRef.current, x: d.cx + dx, y: d.cy + dy };
      goal.current = next;
      setCam(next);
    }
  };
  const wasDrag = () => drag.current?.moved === true;
  const onPointerUp = (e: React.PointerEvent) => {
    touches.current.delete(e.pointerId);
    if (pinch.current !== null) {
      pinch.current = null;
      const [rest] = [...touches.current.values()];
      if (rest) {
        drag.current = { x: rest.x, y: rest.y, cx: camRef.current.x, cy: camRef.current.y, moved: true };
        return;
      }
    }
    setDragging(false);
    setTimeout(() => (drag.current = null), 0);
  };

  const trail = useMemo(() => (selected && nodeById.has(selected) ? trailOf(selected, view.edges) : null), [selected, view.edges, nodeById]);
  const path = useMemo(() => {
    if (trail && selected) return new Set([...trail.all, ...usedIn.filter((e) => e.claimId === selected).map((e) => e.factNode)]);
    const node = selectedFact && factById.get(selectedFact.node);
    return node ? factTrail(node, selectedFact.factId) : null;
  }, [trail, selected, selectedFact?.node, selectedFact?.factId, usedIn, factById]);
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!q && filter === "all") {
      const goalIdeas = new Set(goalLinked ? view.nodes.filter((n) => n.inGoal).map((n) => n.id) : []);
      return goalIdeas.size > 0 ? new Set([...goalIdeas, ...facts.filter((f) => f.claimIds.some((id) => goalIdeas.has(id))).map((f) => f.id)]) : null;
    }
    const s = new Set<string>();
    for (const n of view.nodes) {
      if (!matchesFilter(n, filter)) continue;
      if (q && !n.name.toLowerCase().includes(q) && !n.statement.toLowerCase().includes(q)) continue;
      s.add(n.id);
    }
    for (const n of facts) {
      if (!n.facts.some((f) => factMatchesFilter(f, filter) && (!q || factMatches(f, q) || n.name.toLowerCase().includes(q)))) continue;
      s.add(n.id);
      if (filter === "facts" && !q) for (const id of n.claimIds) s.add(id);
    }
    return s;
  }, [view.nodes, facts, q, filter, goalLinked]);
  const lit = useCallback((id: string) => (path || matches ? Boolean(path?.has(id) || matches?.has(id)) : true), [path, matches]);
  const degree = useMemo(() => {
    const d = new Map<string, number>();
    for (const e of view.edges) {
      d.set(e.premiseId, (d.get(e.premiseId) ?? 0) + 1);
      d.set(e.claimId, (d.get(e.claimId) ?? 0) + 1);
    }
    return d;
  }, [view.edges]);
  const ranked = useMemo(
    () =>
      [...layout.nodes.values()]
        .map((p) => ({ p, d: degree.get(p.id) ?? 0, known: nodeById.get(p.id)?.status === "known" ? 1 : 0 }))
        .toSorted((a, b) => b.d - a.d || b.known - a.known || (a.p.id < b.p.id ? -1 : 1)),
    [layout, degree, nodeById],
  );

  const unlinkedCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of layout.nodes.values()) if (p.unlinked && !isFactNode(p.id)) m.set(p.topicId, (m.get(p.topicId) ?? 0) + 1);
    return m;
  }, [layout]);

  const captionRect = useCallback(
    (id: string): Rect => {
      const i = layout.islands.get(id)!;
      const t = topicById.get(id);
      const stats = t ? `${t.known}/${t.claims} known   ${t.due} due   ${t.parked} still to crack   ${unlinkedCount.get(id) ?? 0} unlinked   ${t.facts} facts recalled` : "";
      const half = Math.max(textWidth(t?.name ?? "") * 1.18 + 44, textWidth(stats)) / 2 + 10;
      let ix = i.x * cam.k + cam.x;
      let top = (i.y - i.r) * cam.k + cam.y;
      if (focus === id) {
        ix = Math.min(Math.max(ix, half + 8), Math.max(half + 8, size.w - insetRight - half - 8));
        top = Math.max(top, insetTop + CAPTION_PX);
      }
      return { x0: ix - half, y0: top - 62, x1: ix + half, y1: top + 2 };
    },
    [layout, topicById, cam, unlinkedCount, focus, size.w, insetRight, insetTop],
  );

  const pillHalf = useCallback(
    (b: IslandLayout["bridges"][number], compact = false) => {
      const other = compact ? null : focus === b.a ? b.b : focus === b.b ? b.a : null;
      const count = textWidth(`${b.edges.length} links${other ? " to " : ""}`);
      const name = other ? Math.min(textWidth(topicById.get(other)?.name ?? "") * 1.08, PILL_NAME_MAX) : 0;
      return (count + name) / 2 + 22;
    },
    [focus, topicById],
  );

  const pills = useMemo(() => {
    const out = new Map<string, { x: number; y: number; anchor: { x: number; y: number }; half: number; compact: boolean; hidden: boolean }>();
    const placedPills: Rect[] = [];
    const dots: Rect[] = [];
    for (const p of layout.nodes.values()) {
      if (focus !== null && p.topicId !== focus && !path?.has(p.id)) continue;
      const x = p.x * cam.k + cam.x;
      const y = p.y * cam.k + cam.y;
      if (x < -20 || y < -20 || x > size.w + 20 || y > size.h + 20) continue;
      const r = nodeR(p) * cam.k + 3;
      dots.push({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
    }
    for (const b of layout.bridges) {
      const ax = b.pa.x * cam.k + cam.x;
      const ay = b.pa.y * cam.k + cam.y;
      const bx = b.pb.x * cam.k + cam.x;
      const by = b.pb.y * cam.k + cam.y;
      const captionRects = [b.a, b.b].filter((id) => focus === null || focus === id).map((id) => captionRect(id));
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = -(by - ay) / len;
      const ny = (bx - ax) / len;
      const named = focus === b.a || focus === b.b;
      const along: [number, number][] = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9].map((t) => [t, 0]);
      const aside: [number, number][] = [1, -1].flatMap((side) => [60, 90, 120].map((off) => [0.5, side * off] as [number, number]));
      const forms = named ? [false, true] : [false];
      const clampX = (x: number, h: number) => Math.min(Math.max(x, h + 8), Math.max(h + 8, size.w - insetRight - h - 8));
      const clampY = (y: number) => Math.min(Math.max(y, insetTop + 14), size.h - 64);
      const fits = (x: number, y: number, h: number) => {
        const r = { x0: x - h, y0: y - 14, x1: x + h, y1: y + 14 };
        const onIsland = [...layout.islands.values()].some((i) => Math.hypot(x - (i.x * cam.k + cam.x), y - (i.y * cam.k + cam.y)) < i.r * cam.k + 4);
        return !onIsland && !dots.some((d) => overlaps(d, r)) && !captionRects.some((c) => overlaps(c, r)) && !placedPills.some((other) => overlaps(other, r));
      };
      let chosen: { x: number; y: number; half: number; compact: boolean } | null = null;
      search: for (const spots of [along, aside]) {
        for (const compact of forms) {
          const h = pillHalf(b, compact);
          for (const [t, off] of spots) {
            const x = clampX(ax + (bx - ax) * t + nx * off, h);
            const y = clampY(ay + (by - ay) * t + ny * off);
            if (fits(x, y, h)) {
              chosen = { x, y, half: h, compact };
              break search;
            }
          }
        }
      }
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const w0 = size.w - insetRight;
      const offscreen = [ax, bx, mx].every((x) => x < 0) || [ax, bx, mx].every((x) => x > w0) || [ay, by, my].every((y) => y < insetTop) || [ay, by, my].every((y) => y > size.h);
      if (!chosen || offscreen) {
        out.set(b.key, { x: mx, y: my, anchor: { x: mx, y: my }, half: 0, compact: true, hidden: true });
        continue;
      }
      placedPills.push({ x0: chosen.x - chosen.half, y0: chosen.y - 14, x1: chosen.x + chosen.half, y1: chosen.y + 14 });
      out.set(b.key, { ...chosen, anchor: { x: mx, y: my }, hidden: false });
    }
    return out;
  }, [layout, cam, captionRect, pillHalf, size.w, size.h, insetTop, insetRight, focus, path]);

  const labels = useMemo(() => {
    if (size.w === 0) return [] as PlacedLabel[];
    const { k, x: ox, y: oy } = cam;
    const detailed = focus !== null || k >= 1.05;
    const w0 = size.w - insetRight;
    // The legend, then the zoom controls.
    const blocked: Rect[] = [
      { x0: 0, y0: size.h - 52, x1: Math.min(w0, 640), y1: size.h },
      { x0: w0 - 56, y0: size.h - 120, x1: w0, y1: size.h },
    ];
    for (const i of layout.islands.values()) if (focus === null || focus === i.topicId) blocked.push(captionRect(i.topicId));
    for (const b of layout.bridges) {
      if (focus !== null && focus !== b.a && focus !== b.b) continue;
      const { x: sx, y: sy, half, hidden } = pills.get(b.key)!;
      if (!hidden) blocked.push({ x0: sx - half, y0: sy - 14, x1: sx + half, y1: sy + 14 });
    }
    const inBounds = (r: Rect) => r.x0 >= 4 && r.x1 <= w0 - 4 && r.y0 >= insetTop - 8 && r.y1 <= size.h - 4 && !blocked.some((b) => overlaps(b, r));
    const taken: Rect[] = [];
    for (const p of layout.nodes.values()) {
      if (focus && p.topicId !== focus && !path?.has(p.id)) continue;
      if ((path || matches) && !lit(p.id)) continue;
      const sx = p.x * k + ox;
      const sy = p.y * k + oy;
      const r = nodeR(p) * k + 1.5;
      taken.push({ x0: sx - r, y0: sy - r, x1: sx + r, y1: sy + r });
    }
    for (const i of layout.islands.values()) {
      const sx = i.x * k + ox;
      const sy = i.y * k + oy;
      const r = i.coreR * k + 4;
      taken.push({ x0: sx - r, y0: sy - r, x1: sx + r, y1: sy + r });
    }
    const rims = [...layout.islands.values()].map((i) => ({ x: i.x * k + ox, y: i.y * k + oy, r: i.r * k }));
    const crossesRim = (rect: Rect) =>
      rims.some(({ x, y, r }) => {
        const near = Math.hypot(Math.max(rect.x0 - x, 0, x - rect.x1), Math.max(rect.y0 - y, 0, y - rect.y1));
        const far = Math.hypot(Math.max(Math.abs(rect.x0 - x), Math.abs(rect.x1 - x)), Math.max(Math.abs(rect.y0 - y), Math.abs(rect.y1 - y)));
        return near < r + 2 && far > r - 2;
      });

    const candidates: { p: PlacedNode; prio: number }[] = [];
    for (const { p, d } of ranked) {
      const sx = p.x * k + ox;
      const sy = p.y * k + oy;
      if (sx < -40 || sy < -40 || sx > w0 + 40 || sy > size.h + 40) continue;
      let prio: number;
      if (p.id === picked) prio = 1e6;
      else if (trail?.direct.has(p.id) || (isFactNode(p.id) !== isFactNode(picked ?? "") && path?.has(p.id))) prio = 2e5 + d;
      else if (path?.has(p.id)) prio = 1e5 + d;
      else if (focus && p.topicId !== focus) continue;
      else if (matches?.has(p.id)) prio = 1e4 + d;
      else if (path) continue;
      else if (matches || !detailed) continue;
      else prio = p.unlinked ? d : 1e3 + d;
      candidates.push({ p, prio });
    }
    candidates.sort((a, b) => b.prio - a.prio);
    const out: PlacedLabel[] = [];
    const placed: Rect[] = [];
    const brightDots: { id: string; rect: Rect }[] = [];
    for (const p of layout.nodes.values()) {
      if (!lit(p.id) || (focus && p.topicId !== focus && !path?.has(p.id))) continue;
      const sx = p.x * k + ox;
      const sy = p.y * k + oy;
      const r = nodeR(p) * k + 1;
      brightDots.push({ id: p.id, rect: { x0: sx - r, y0: sy - r, x1: sx + r, y1: sy + r } });
    }
    for (const { p, prio } of candidates) {
      const name = nodeById.get(p.id)?.name ?? factLabel(factById.get(p.id));
      const lines = wrap(name);
      const w = Math.max(...lines.map(textWidth));
      const h = lines.length * LABEL_LINE;
      const sx = p.x * k + ox;
      const sy = p.y * k + oy;
      const side = nodeR(p) * k + 6;
      const gap = nodeR(p) * k + 3;
      const cos = Math.cos(p.angle);
      const sin = Math.sin(p.angle);
      type Spot = { anchor: PlacedLabel["anchor"]; x: number; top: number };
      const right: Spot = { anchor: "start", x: sx + side, top: sy - h / 2 };
      const left: Spot = { anchor: "end", x: sx - side, top: sy - h / 2 };
      const above: Spot = { anchor: "middle", x: sx, top: sy - gap - h };
      const below: Spot = { anchor: "middle", x: sx, top: sy + gap };
      const aboveRight: Spot = { anchor: "start", x: sx + gap * 0.6, top: sy - gap - h };
      const aboveLeft: Spot = { anchor: "end", x: sx - gap * 0.6, top: sy - gap - h };
      const belowRight: Spot = { anchor: "start", x: sx + gap * 0.6, top: sy + gap };
      const belowLeft: Spot = { anchor: "end", x: sx - gap * 0.6, top: sy + gap };
      const outSide = cos >= 0 ? right : left;
      const inSide = cos >= 0 ? left : right;
      const outVert = sin < 0 ? above : below;
      const order = p.unlinked
        ? [inSide, outVert === above ? below : above, outSide, outVert]
        : Math.abs(cos) < 0.3
          ? [outVert, outSide, inSide]
          : [outSide, inSide, outVert];
      const spots = [...order, right, left, above, below, aboveRight, aboveLeft, belowRight, belowLeft].filter((v, j, all) => all.indexOf(v) === j);
      const rectOf = ({ anchor, x, top }: Spot): Rect =>
        anchor === "start" ? { x0: x - 2, y0: top - 1, x1: x + w + 2, y1: top + h + 1 } : anchor === "end" ? { x0: x - w - 2, y0: top - 1, x1: x + 2, y1: top + h + 1 } : { x0: x - w / 2 - 2, y0: top - 1, x1: x + w / 2 + 2, y1: top + h + 1 };
      const clear = (rect: Rect) => !taken.some((t) => overlaps(t, rect));
      const pad = (r: Rect, by: number): Rect => ({ x0: r.x0 - by, y0: r.y0 - by, x1: r.x1 + by, y1: r.y1 + by });
      const apart = (rect: Rect, by: number) => !placed.some((t) => overlaps(t, pad(rect, by)));
      const clearOfLabels = (sp: Spot, rect: Rect) => apart(owned(sp, rect), 3) && !brightDots.some((d) => d.id !== p.id && overlaps(d.rect, owned(sp, rect)));
      const diagonal = (sp: Spot) => sp === aboveRight || sp === aboveLeft || sp === belowRight || sp === belowLeft;
      // Not right beside the next dot either, or it's unclear whose label it is.
      const owned = (sp: Spot, rect: Rect) => {
        if (sp === right || sp === left) return rect;
        const v = sp.top < sy ? { ...rect, y0: rect.y0 - 8 } : { ...rect, y1: rect.y1 + 8 };
        if (sp.anchor === "start") return { ...v, x0: v.x0 - 14 };
        if (sp.anchor === "end") return { ...v, x1: v.x1 + 14 };
        return v;
      };
      // Strict first; path labels may cross a ring, neighbours may cover faded claims, the chosen one always shows.
      const spot =
        spots.find((sp) => !diagonal(sp) && inBounds(rectOf(sp)) && clear(owned(sp, rectOf(sp))) && apart(rectOf(sp), 3) && !crossesRim(rectOf(sp))) ??
        (prio >= 1e5 ? spots.find((sp) => inBounds(rectOf(sp)) && clear(pad(rectOf(sp), 4))) : undefined) ??
        (prio >= 2e5 ? spots.find((sp) => inBounds(rectOf(sp)) && clearOfLabels(sp, rectOf(sp))) : undefined) ??
        (prio >= 1e6 ? (spots.find((sp) => inBounds(rectOf(sp))) ?? outSide) : undefined);
      if (!spot) continue;
      const { anchor, x, top } = spot;
      taken.push(rectOf(spot));
      placed.push(rectOf(spot));
      out.push({ id: p.id, lines, x, y: top + LABEL_LINE - 3.5, anchor, tone: p.id === picked ? "selected" : path?.has(p.id) || matches?.has(p.id) ? "strong" : "normal" });
    }
    return out;
  }, [cam, size.w, size.h, layout, ranked, nodeById, factById, focus, picked, path, trail, matches, insetTop, insetRight, pills, pillHalf, captionRect, lit]);

  // The memoised node layer doesn't re-render with these, so its callbacks read them through a ref.
  const latest = useRef({ size, insetTop, insetRight, picked, layout, onSelect, onSelectFact });
  latest.current = { size, insetTop, insetRight, picked, layout, onSelect, onSelectFact };
  const onKeyFocusStable = useCallback((id: string) => {
    const { size: sz, insetTop: top, insetRight: right, layout: l } = latest.current;
    const p = l.nodes.get(id);
    if (!p) return;
    const c = goal.current;
    const sx = p.x * c.k + c.x;
    const sy = p.y * c.k + c.y;
    const w = sz.w - right;
    autoMoved.current = false;
    if (sx < 40 || sx > w - 40 || sy < top + 20 || sy > sz.h - 60) flyTo({ ...c, x: w / 2 - p.x * c.k, y: (top + sz.h) / 2 - p.y * c.k }, true);
  }, []);
  const onPickStable = useCallback((id: string) => {
    if (wasDrag()) return;
    const { picked: now, onSelect: pick, onSelectFact: pickFact } = latest.current;
    if (id === now) pick(null);
    else if (isFactNode(id)) pickFact(id);
    else pick(id);
  }, []);

  const hovered = hover ? nodeById.get(hover.id) : undefined;
  const hoveredFact = hover ? factById.get(hover.id) : undefined;
  const onBackground = () => {
    if (wasDrag()) return;
    setUnlinkedOpen(null);
    if (picked) onSelect(null);
  };

  return (
    <div
      ref={box}
      className="map-canvas relative h-full w-full touch-none overflow-hidden select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setHover(null)}
    >
      <svg className={cx("absolute inset-0 h-full w-full", dragging ? "cursor-grabbing" : "cursor-grab")} onClick={onBackground} role="group" aria-label="Knowledge map">
        <defs>
          {view.topics.map((t) => (
            <radialGradient key={t.id} id={`halo-${cssId(t.id)}`}>
              <stop offset="0%" style={{ stopColor: color(t.id), stopOpacity: 0.55 }} />
              <stop offset="100%" style={{ stopColor: color(t.id), stopOpacity: 0 }} />
            </radialGradient>
          ))}
          <radialGradient id="island-wash">
            <stop offset="0%" style={{ stopColor: "var(--color-ink)", stopOpacity: 0.035 }} />
            <stop offset="70%" style={{ stopColor: "var(--color-ink)", stopOpacity: 0.015 }} />
            <stop offset="100%" style={{ stopColor: "var(--color-ink)", stopOpacity: 0 }} />
          </radialGradient>
          <marker id="map-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
            <path d="M0,1 L9,5 L0,9 z" style={{ fill: "var(--color-ink)" }} />
          </marker>
        </defs>
        <g transform={`translate(${cam.x},${cam.y}) scale(${cam.k})`}>
          <Bridges layout={layout} focus={focus} />
          {[...layout.islands.values()].map((i) => (
            <IslandShape
              key={i.topicId}
              island={i}
              topic={topicById.get(i.topicId)!}
              color={color(i.topicId)}
              recede={(focus !== null && focus !== i.topicId) || (focus === null && goalIslands !== null && !goalIslands.has(i.topicId))}
              onMenu={onMenuStable}
              onOpen={() => {
                if (wasDrag()) return;
                if (focus === i.topicId) onBackground();
                else onFocus(i.topicId);
              }}
            />
          ))}
          <TreeEdges layout={layout} edges={view.edges} color={color} lit={lit} dimAll={path !== null || matches !== null} trail={trail} focus={focus} />
          <CrossEdges layout={layout} edges={view.edges} show={crossLinks} trail={trail} color={color} focus={focus} lit={lit} dimAll={path !== null || matches !== null} />
          <FactLinks layout={layout} edges={usedIn} path={path} chosen={picked} focus={focus} lit={lit} dimAll={path !== null || matches !== null} />
          <FactNodes
            layout={layout}
            facts={facts}
            chosen={picked}
            path={path}
            lit={lit}
            focus={focus}
            onHover={(id, x, y) => setHover(id ? { id, x, y } : null)}
            onKeyFocus={onKeyFocusStable}
            onPick={onPickStable}
          />
          <Nodes
            layout={layout}
            nodes={nodeById}
            color={color}
            topics={view.topics}
            selected={selected}
            litKey={`${picked}|${selectedFact?.factId}|${q}|${filter}|${goalLinked}`}
            lit={lit}
            focus={focus}
            path={path}
            goalLinked={goalLinked}
            onHover={(id, x, y) => setHover(id ? { id, x, y } : null)}
            onKeyFocus={onKeyFocusStable}
            onPick={onPickStable}
            onMenu={onMenuStable}
          />
        </g>
        <g className="pointer-events-none">
          {layout.bridges.map((b) => {
            const pill = pills.get(b.key)!;
            if (pill.hidden || Math.hypot(pill.x - pill.anchor.x, pill.y - pill.anchor.y) < 20) return null;
            if (focus !== null && focus !== b.a && focus !== b.b) return null;
            return <line key={b.key} x1={pill.anchor.x} y1={pill.anchor.y} x2={pill.x} y2={pill.y} style={{ stroke: "var(--color-ink-3)", strokeWidth: 1, strokeDasharray: "2 3", opacity: 0.7 }} />;
          })}
        </g>
        <g className="pointer-events-none">
          {labels
            .filter((l) => l.tone === "selected" || (l.tone === "strong" && path !== null))
            .map((l) => {
              // The selected label is bold, so it runs a little wider than measured.
              const w = Math.max(...l.lines.map(textWidth)) * (l.tone === "selected" ? 1.07 : 1);
              const x0 = l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - w : l.x - w / 2;
              return <rect key={`bg-${l.id}`} x={x0 - 5} y={l.y - LABEL_LINE + 1} width={w + 10} height={l.lines.length * LABEL_LINE + 5} rx={5} style={{ fill: "var(--color-canvas)", opacity: l.tone === "selected" ? 0.92 : 0.8 }} />;
            })}
          {labels.map((l) => (
            <text
              key={l.id}
              x={l.x}
              y={l.y}
              textAnchor={l.anchor}
              className="map-label"
              style={{
                font: LABEL_FONT,
                fontWeight: l.tone === "selected" ? 650 : 500,
                fill: l.tone === "normal" ? "var(--color-ink-2)" : "var(--color-ink)",
              }}
            >
              {l.lines.map((line, j) => (
                <tspan key={j} x={l.x} dy={j === 0 ? 0 : LABEL_LINE}>
                  {line}
                </tspan>
              ))}
            </text>
          ))}
        </g>
      </svg>

      {/* HTML in screen space, so captions and pills stay crisp and clickable. */}
      {[...layout.islands.values()].map((i) => {
        const t = topicById.get(i.topicId)!;
        const hidden = focus !== null && focus !== i.topicId;
        const receded = focus === null && goalIslands !== null && !goalIslands.has(i.topicId);
        const rect = captionRect(i.topicId);
        const sx = (rect.x0 + rect.x1) / 2;
        const sy = rect.y1 - 2;
        const unlinked = [...layout.nodes.values()].filter((p) => p.topicId === i.topicId && p.unlinked && !isFactNode(p.id));
        return (
          <div
            key={i.topicId}
            inert={hidden}
            className={cx("absolute -translate-x-1/2 -translate-y-full pb-2 text-center transition-opacity duration-300", hidden && "pointer-events-none opacity-0", receded && "opacity-40 hover:opacity-100")}
            style={{ left: sx, top: sy }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => onFocus(focus === i.topicId ? null : i.topicId)}
              onContextMenu={(e) => {
                e.preventDefault();
                onMenuStable({ topicId: i.topicId }, e.clientX, e.clientY);
              }}
              className="group inline-flex max-w-[300px] items-center gap-2 rounded-md bg-canvas/80 px-2 py-0.5 text-[13.5px] font-semibold tracking-tight text-ink backdrop-blur-[2px] hover:bg-raised"
              title={t.subtopics.length ? `Includes ${t.subtopics.join(", ")}` : undefined}
            >
              <span className="size-2 shrink-0 rounded-full" style={{ background: color(i.topicId) }} />
              <span className="truncate">{t.name}</span>
              {t.subtopics.length > 0 && <span className="shrink-0 text-[11.5px] font-normal text-ink-3">+{t.subtopics.length}</span>}
            </button>
            <div className="mx-auto mt-0.5 flex w-fit items-center justify-center gap-2.5 rounded-md bg-canvas/80 px-1.5 text-[11.5px] whitespace-nowrap text-ink-3 backdrop-blur-[2px]">
              {t.claims > 0 && (
                <span>
                  <b className="font-semibold text-ink-2 tabular-nums">{t.known}</b>/{t.claims} known
                </span>
              )}
              {t.facts > 0 && (
                <span>
                  <b className="font-semibold text-ink-2 tabular-nums">{t.factsHeld}</b>/{t.facts} facts
                </span>
              )}
              {t.due + t.factsDue > 0 && (
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full" style={{ background: "var(--color-map-due)" }} />
                  {t.due + t.factsDue} due
                </span>
              )}
              {t.parked > 0 && (
                <span className="inline-flex items-center gap-1">
                  <span className="size-2 rounded-full border border-dashed border-parked" />
                  {t.parked} still to crack
                </span>
              )}
              {focus === i.topicId && unlinked.length > 0 && (
                <button type="button" onClick={() => setUnlinkedOpen(unlinkedOpen === i.topicId ? null : i.topicId)} className="rounded px-1 text-ink-2 underline decoration-ink-3/50 underline-offset-2 hover:text-ink">
                  {unlinked.length} unlinked
                </button>
              )}
            </div>
            {unlinkedOpen === i.topicId && (
              <div data-map-scroll className="absolute top-full left-1/2 z-20 mt-1 max-h-[300px] w-[280px] -translate-x-1/2 overflow-y-auto rounded-xl border border-line-strong bg-surface p-1.5 text-left shadow-[0_12px_32px_rgb(0_0_0/0.35)]">
                <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Not linked to anything yet</p>
                {unlinked
                  .map((p) => nodeById.get(p.id)!)
                  .toSorted((a, b) => a.name.localeCompare(b.name))
                  .map((n) => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        onSelect(n.id);
                        setUnlinkedOpen(null);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] text-ink-2 hover:bg-ink/5 hover:text-ink"
                    >
                      <StatusDot node={n} color={color(n.topicId)} />
                      <span className="truncate">{n.name}</span>
                    </button>
                  ))}
              </div>
            )}
          </div>
        );
      })}

      {layout.bridges.map((b) => {
        const { x: sx, y: sy, compact, hidden } = pills.get(b.key)!;
        const show = (focus === null || focus === b.a || focus === b.b) && !hidden;
        if (!show) return null;
        const other = focus === b.a ? b.b : focus === b.b ? b.a : null;
        const named = other !== null && !compact;
        return (
          <button
            key={b.key}
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              if (other) onFocus(other);
              else onCrossLinks(!crossLinks);
            }}
            className="absolute inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-raised/95 px-2.5 py-1 text-[11.5px] whitespace-nowrap text-ink-2 shadow-sm transition hover:border-ink-3 hover:text-ink"
            style={{ left: sx, top: sy }}
            title={other ? `Go to ${topicById.get(other)?.name}` : crossLinks ? "Hide the individual links" : "Show the individual links"}
            aria-label={other ? `${b.edges.length} links: go to ${topicById.get(other)?.name}` : undefined}
          >
            <ArrowLeftRight size={12} />
            {b.edges.length} {b.edges.length === 1 ? "link" : "links"}
            {other && compact && <span className="size-2 rounded-full" style={{ background: color(other) }} aria-hidden />}
            {named && (
              <>
                {" "}
                to <b className="inline-block truncate align-bottom font-semibold text-ink" style={{ maxWidth: PILL_NAME_MAX }}>{topicById.get(other)?.name}</b>
              </>
            )}
          </button>
        );
      })}

      {hovered && hover && !drag.current?.moved && (
        <div
          className="pointer-events-none absolute z-30 max-w-[280px] rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 shadow-[0_8px_24px_rgb(0_0_0/0.3)]"
          style={{ left: Math.max(8, Math.min(hover.x + 14, size.w - insetRight - 290)), top: hover.y + 70 > size.h ? hover.y - 56 : hover.y + 14 }}
        >
          <p className="text-[12.5px] leading-snug font-medium text-ink">{hovered.name}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-ink-3">
            <StatusDot node={hovered} color={color(hovered.topicId)} />
            {statusText(hovered)} · {topicById.get(hovered.topicId ?? "")?.name ?? "Other ideas"}
          </p>
        </div>
      )}

      {hoveredFact && hover && !drag.current?.moved && (
        <div
          className="pointer-events-none absolute z-30 max-w-[280px] rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 shadow-[0_8px_24px_rgb(0_0_0/0.3)]"
          style={{ left: Math.max(8, Math.min(hover.x + 14, size.w - insetRight - 290)), top: hover.y + 70 > size.h ? hover.y - 56 : hover.y + 14 }}
        >
          <p className="text-[12.5px] leading-snug font-medium text-ink">{hoveredFact.name}</p>
          <p className="mt-0.5 text-[11.5px] text-ink-2">{factStatus(hoveredFact)}</p>
        </div>
      )}

      <div className="absolute bottom-3 flex flex-col overflow-hidden rounded-lg border border-line bg-surface/90 backdrop-blur" style={{ right: insetRight + 12 }} onPointerDown={(e) => e.stopPropagation()}>
        <MapButton title="Zoom in" onClick={() => zoomAt(1.3, (size.w - insetRight) / 2, size.h / 2)}>
          <Plus size={14} />
        </MapButton>
        <MapButton title="Zoom out" onClick={() => zoomAt(1 / 1.3, (size.w - insetRight) / 2, size.h / 2)}>
          <Minus size={14} />
        </MapButton>
        <MapButton
          title="Fit to view"
          onClick={() => {
            autoMoved.current = false;
            userMoved.current = false;
            fitCurrent(true);
          }}
        >
          <Maximize2 size={13} />
        </MapButton>
      </div>

      {size.w - insetRight >= 620 && <Legend facts={facts.length > 0} />}
    </div>
  );
}

const cssId = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_");

function arc(cx0: number, cy0: number, r: number, from: number, to: number): string {
  const span = Math.min(to - from, 0.9999);
  const a0 = -Math.PI / 2 + from * 2 * Math.PI;
  const a1 = a0 + span * 2 * Math.PI;
  const x0 = cx0 + Math.cos(a0) * r;
  const y0 = cy0 + Math.sin(a0) * r;
  const x1 = cx0 + Math.cos(a1) * r;
  const y1 = cy0 + Math.sin(a1) * r;
  return `M${x0},${y0} A${r},${r} 0 ${span > 0.5 ? 1 : 0} 1 ${x1},${y1}`;
}

function statusText(n: GraphNodeView): string {
  if (n.status === "pending") return "Being added";
  const due = n.due ? " · due for review" : "";
  if (n.status === "parked") return `Still to crack${due}`;
  if (n.status === "known") return `Known${due}`;
  return `To learn${due}`;
}

function StatusDot({ node, color }: { node: GraphNodeView; color: string }) {
  return (
    <span
      className={cx("relative inline-block size-2.5 shrink-0 rounded-full", node.status === "parked" && "border border-dashed border-parked", node.status === "pending" && "border border-dashed border-accent")}
      style={node.status === "known" ? { background: color } : node.status === "unknown" ? { boxShadow: `inset 0 0 0 1.4px ${color}` } : undefined}
    >
      {node.due && <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full" style={{ background: "var(--color-map-due)" }} />}
    </span>
  );
}

function MapButton({ title, onClick, children }: { title: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} className="grid size-8 place-items-center text-ink-2 transition not-first:border-t not-first:border-line hover:bg-ink/5 hover:text-ink">
      {children}
    </button>
  );
}

const factLabel = (n: FactNode | undefined) => (!n ? "" : n.facts.length > 1 ? `${n.name} (${n.facts.length})` : n.name);

function factStatus(n: FactNode): string {
  const [only] = n.facts;
  const state = n.facts.length > 1 ? `${n.held} of ${n.facts.length} facts held` : only!.state === "held" ? "Held" : only!.state === "new" ? "Not tried yet" : "Not held yet";
  return `${state}${n.due ? " · due" : ""}${n.claimIds.length > 0 ? ` · used in ${n.claimIds.length} ${n.claimIds.length === 1 ? "idea" : "ideas"}` : ""}`;
}

/** Dashed, with no arrow: an idea uses the fact, and never waits for it. */
const FactLinks = memo(function FactLinks({ layout, edges, path, chosen, focus, lit, dimAll }: { layout: IslandLayout; edges: FactEdge[]; path: Set<string> | null; chosen: string | null; focus: string | null; lit: (id: string) => boolean; dimAll: boolean }) {
  return (
    <g className="pointer-events-none" style={{ fill: "none" }}>
      {edges.map((e) => {
        const idea = layout.nodes.get(e.claimId);
        const fact = layout.nodes.get(e.factNode);
        if (!idea || !fact) return null;
        const strong = !!path?.has(e.claimId) && path.has(e.factNode) && (chosen === e.claimId || chosen === e.factNode);
        const away = idea.topicId !== fact.topicId;
        if (away && !strong) return null;
        const faded = focus !== null && idea.topicId !== focus;
        return (
          <path
            key={`${e.factNode}-${e.claimId}`}
            d={away ? crossEdgePath(idea, fact, { x: (idea.x + fact.x) / 2, y: (idea.y + fact.y) / 2 }) : treeEdgePath(layout.islands.get(idea.topicId)!, idea, fact)}
            vectorEffect="non-scaling-stroke"
            style={{ stroke: "var(--color-fact)", strokeDasharray: "4 4", strokeWidth: strong ? 1.8 : 1.2, strokeOpacity: strong ? 1 : faded ? 0.12 : path ? 0.12 : dimAll ? (lit(e.claimId) && lit(e.factNode) ? 0.7 : 0.08) : 0.7 }}
          />
        );
      })}
    </g>
  );
});

function FactNodes({ layout, facts, chosen, path, lit, focus, onHover, onKeyFocus, onPick }: { layout: IslandLayout; facts: FactNode[]; chosen: string | null; path: Set<string> | null; lit: (id: string) => boolean; focus: string | null; onHover: (id: string | null, x: number, y: number) => void; onKeyFocus: (id: string) => void; onPick: (id: string) => void }) {
  return (
    <g>
      {facts.map((n) => {
        const p = layout.nodes.get(n.id);
        if (!p) return null;
        const r = n.facts.length > 1 ? 8.5 : 5;
        const away = focus !== null && p.topicId !== focus && !path?.has(n.id);
        const share = n.held / n.facts.length;
        return (
          <g
            key={n.id}
            className="cursor-pointer outline-none focus-visible:[&>rect:first-child]:stroke-[var(--color-accent)] focus-visible:[&>rect:first-child]:[stroke-width:2px]"
            style={{ opacity: away ? 0.22 : lit(n.id) ? 1 : 0.16, transition: "opacity 200ms" }}
            role="button"
            tabIndex={focus === p.topicId || path?.has(n.id) ? 0 : -1}
            aria-label={`${factLabel(n)}: ${factStatus(n)}`}
            aria-pressed={n.id === chosen}
            onFocus={(e) => e.currentTarget.matches(":focus-visible") && onKeyFocus(n.id)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              onPick(n.id);
            }}
            onClick={(e) => {
              e.stopPropagation();
              onPick(n.id);
            }}
            onContextMenu={(e) => e.preventDefault()}
            onPointerEnter={(e) => {
              const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
              onHover(n.id, e.clientX - rect.left, e.clientY - rect.top);
            }}
            onPointerLeave={() => onHover(null, 0, 0)}
          >
            <rect x={p.x - r - 7} y={p.y - r - 7} width={(r + 7) * 2} height={(r + 7) * 2} style={{ fill: "transparent" }} />
            {n.id === chosen && <rect x={p.x - r - 4} y={p.y - r - 4} width={(r + 4) * 2} height={(r + 4) * 2} rx={4} vectorEffect="non-scaling-stroke" style={{ fill: "none", stroke: "var(--color-ink)", strokeWidth: 1.6 }} />}
            {n.facts.length > 1 && <rect x={p.x - r + 3} y={p.y - r - 3} width={r * 2} height={r * 2} rx={2.5} vectorEffect="non-scaling-stroke" style={{ fill: "var(--color-canvas)", stroke: "var(--color-fact)", strokeWidth: 1.2 }} />}
            <rect x={p.x - r} y={p.y - r} width={r * 2} height={r * 2} rx={2.5} vectorEffect="non-scaling-stroke" style={{ fill: "var(--color-canvas)", stroke: "var(--color-fact)", strokeWidth: 1.4 }} />
            {share > 0 && <rect x={p.x - r} y={p.y + r - r * 2 * share} width={r * 2} height={r * 2 * share} rx={share === 1 ? 2.5 : 1} style={{ fill: "var(--color-fact)", opacity: 0.85 }} />}
            {n.due && <circle cx={p.x + r} cy={p.y - r} r={2.7} vectorEffect="non-scaling-stroke" style={{ fill: "var(--color-map-due)", stroke: "var(--color-canvas)", strokeWidth: 1 }} />}
          </g>
        );
      })}
    </g>
  );
}

function Legend({ facts }: { facts: boolean }) {
  const c = "var(--color-ink-2)";
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-lg border border-line bg-surface/85 px-3 py-1.5 text-[11.5px] text-ink-3 backdrop-blur">
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" aria-hidden>
          <circle cx="6" cy="6" r="4.5" style={{ fill: c }} />
        </svg>
        Known
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="12" aria-hidden>
          <circle cx="6" cy="6" r="4.5" style={{ fill: c }} />
          <circle cx="10.5" cy="2.8" r="2.3" style={{ fill: "var(--color-map-due)", stroke: "var(--color-canvas)", strokeWidth: 1 }} />
        </svg>
        Due
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" aria-hidden>
          <circle cx="6" cy="6" r="4.3" style={{ fill: "none", stroke: c, strokeWidth: 1.3 }} />
        </svg>
        To learn
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="12" height="12" aria-hidden>
          <circle cx="6" cy="6" r="4.3" style={{ fill: "none", stroke: "var(--color-parked)", strokeWidth: 1.4, strokeDasharray: "2 1.6" }} />
        </svg>
        Still to crack
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="20" height="8" aria-hidden>
          <line x1="1" y1="4" x2="19" y2="4" style={{ stroke: c, strokeWidth: 1.2 }} />
        </svg>
        Builds outward
      </span>
      {facts && (
        <span className="inline-flex items-center gap-1.5">
          <svg width="30" height="12" aria-hidden>
            <line x1="1" y1="6" x2="19" y2="6" style={{ stroke: "var(--color-fact)", strokeWidth: 1.4, strokeDasharray: "4 3" }} />
            <rect x="20" y="2" width="8" height="8" rx="2" style={{ fill: "none", stroke: "var(--color-fact)", strokeWidth: 1.4 }} />
          </svg>
          Fact it uses
        </span>
      )}
    </div>
  );
}

const IslandShape = memo(function IslandShape({
  island: i,
  topic,
  color,
  recede,
  onOpen,
  onMenu,
}: {
  island: Island;
  topic: GraphTopicView;
  color: string;
  recede: boolean;
  onOpen: () => void;
  onMenu: (target: MapMenuTarget, x: number, y: number) => void;
}) {
  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onMenu({ topicId: i.topicId }, e.clientX, e.clientY);
  };
  const dueKnown = topic.dueKnown;
  const known = topic.claims ? (topic.known - dueKnown) / topic.claims : topic.facts ? topic.factsHeld / topic.facts : 0;
  const due = topic.claims ? dueKnown / topic.claims : 0;
  const Icon = iconFor(topic.name);
  return (
    <g style={{ opacity: recede ? 0.28 : 1, transition: "opacity 300ms" }}>
      <circle cx={i.x} cy={i.y} r={i.r} fill="url(#island-wash)" className="cursor-pointer" onClick={(e) => (e.stopPropagation(), onOpen())} onContextMenu={menu} />
      {i.rings.map((r, d) => (
        <circle key={d} cx={i.x} cy={i.y} r={r} vectorEffect="non-scaling-stroke" style={{ fill: "none", stroke: "var(--color-line-strong)", strokeWidth: 1, strokeDasharray: "2 5" }} className="pointer-events-none" />
      ))}
      {i.orbitR !== null && <circle cx={i.x} cy={i.y} r={i.orbitR} vectorEffect="non-scaling-stroke" style={{ fill: "none", stroke: "var(--color-line)", strokeWidth: 1 }} className="pointer-events-none" />}
      <g className="pointer-events-none" style={{ fill: "none" }}>
        <circle cx={i.x} cy={i.y} r={i.r} vectorEffect="non-scaling-stroke" style={{ stroke: "var(--color-line-strong)", strokeWidth: 1.5 }} />
        {known > 0 && <path d={arc(i.x, i.y, i.r, 0, known)} vectorEffect="non-scaling-stroke" style={{ stroke: color, strokeWidth: 3, strokeLinecap: "round" }} />}
        {due > 0 && <path d={arc(i.x, i.y, i.r, known, known + due)} vectorEffect="non-scaling-stroke" style={{ stroke: "var(--color-map-due)", strokeWidth: 3, strokeLinecap: "round" }} />}
      </g>
      <g className="pointer-events-none" style={{ stroke: color, strokeOpacity: 0.28, fill: "none" }}>
        {i.branches.map((b, j) => (
          <line key={j} x1={i.x} y1={i.y} x2={b.junction.x} y2={b.junction.y} vectorEffect="non-scaling-stroke" strokeWidth={1.2} />
        ))}
      </g>
      <circle cx={i.x} cy={i.y} r={i.coreR * 2.2} style={{ fill: `url(#halo-${cssId(topic.id)})`, opacity: 0.5 }} className="pointer-events-none" />
      <circle cx={i.x} cy={i.y} r={i.coreR} vectorEffect="non-scaling-stroke" style={{ fill: "var(--color-raised)", stroke: color, strokeWidth: 1.5 }} className="cursor-pointer" onClick={(e) => (e.stopPropagation(), onOpen())} onContextMenu={menu} />
      <Icon x={i.x - 12} y={i.y - 12} width={24} height={24} strokeWidth={1.6} style={{ color }} className="pointer-events-none" />
    </g>
  );
});

const Bridges = memo(function Bridges({ layout, focus }: { layout: IslandLayout; focus: string | null }) {
  return (
    <g className="pointer-events-none">
      {layout.bridges.map((b) => (
        <path
          key={b.key}
          d={`M${b.pa.x},${b.pa.y} L${b.pb.x},${b.pb.y}`}
          vectorEffect="non-scaling-stroke"
          style={{ fill: "none", stroke: "var(--color-ink-3)", strokeWidth: 1.3, opacity: focus === null || focus === b.a || focus === b.b ? 0.5 : 0.2 }}
        />
      ))}
    </g>
  );
});

const TreeEdges = memo(function TreeEdges({ layout, edges, color, lit, dimAll, trail, focus }: { layout: IslandLayout; edges: GraphView["edges"]; color: (t: string | null) => string; lit: (id: string) => boolean; dimAll: boolean; trail: Trail | null; focus: string | null }) {
  return (
    <g className="pointer-events-none" style={{ fill: "none" }}>
      {layout.islands.size > 0 &&
        [...layout.islands.values()].flatMap((i) =>
          i.branches.flatMap((b, j) =>
            b.roots.map((r) => {
              const p = layout.nodes.get(r);
              if (!p) return null;
              return <line key={`${i.topicId}-${j}-${r}`} x1={b.junction.x} y1={b.junction.y} x2={p.x} y2={p.y} vectorEffect="non-scaling-stroke" style={{ stroke: color(i.topicId), strokeOpacity: dimAll ? 0.08 : 0.22, strokeWidth: 1 }} />;
            }),
          ),
        )}
      {edges.map((e) => {
        const a = layout.nodes.get(e.premiseId);
        const b = layout.nodes.get(e.claimId);
        if (!a || !b || a.topicId !== b.topicId) return null;
        const island = layout.islands.get(a.topicId)!;
        const strong = trail !== null && onTrail(trail, e);
        const on = strong || (lit(e.premiseId) && lit(e.claimId));
        const away = focus !== null && a.topicId !== focus && !strong;
        return (
          <path
            key={e.id}
            d={treeEdgePath(island, a, b, strong ? nodeR(b) + 2.5 : 0)}
            vectorEffect="non-scaling-stroke"
            markerEnd={strong ? "url(#map-arrow)" : undefined}
            style={{
              stroke: strong ? "var(--color-ink)" : color(a.topicId),
              strokeOpacity: strong ? 0.85 : away ? 0.1 : dimAll ? (on ? 0.55 : 0.07) : "var(--map-edge-opacity)",
              strokeWidth: strong ? 1.6 : 1.1,
              strokeDasharray: e.pending ? "4 4" : undefined,
            }}
          />
        );
      })}
    </g>
  );
});

const CrossEdges = memo(function CrossEdges({
  layout,
  edges,
  show,
  trail,
  color,
  focus,
  lit,
  dimAll,
}: {
  layout: IslandLayout;
  edges: GraphView["edges"];
  show: boolean;
  trail: Trail | null;
  color: (t: string | null) => string;
  focus: string | null;
  lit: (id: string) => boolean;
  dimAll: boolean;
}) {
  const bridgeOf = new Map(layout.bridges.map((b) => [b.key, b]));
  return (
    <g className="pointer-events-none" style={{ fill: "none" }}>
      {edges.map((e) => {
        const a = layout.nodes.get(e.premiseId);
        const b = layout.nodes.get(e.claimId);
        if (!a || !b || a.topicId === b.topicId) return null;
        const onPath = trail !== null && onTrail(trail, e);
        if (!show && !onPath) return null;
        const bridge = bridgeOf.get(pairKey(a.topicId, b.topicId));
        const fan = (rim: Point, island: string) => {
          if (!bridge) return rim;
          const list = bridge.edges;
          const j = list.indexOf(list.find((x) => x.premiseId === e.premiseId && x.claimId === e.claimId)!);
          const isl = layout.islands.get(island)!;
          const tx = -(rim.y - isl.y) / isl.r;
          const ty = (rim.x - isl.x) / isl.r;
          const off = (j - (list.length - 1) / 2) * 7;
          return { x: rim.x + tx * off, y: rim.y + ty * off };
        };
        const d = bridge
          ? bundledPath(a, b, fan(a.topicId === bridge.a ? bridge.pa : bridge.pb, a.topicId), bridge.mid, fan(b.topicId === bridge.a ? bridge.pa : bridge.pb, b.topicId), onPath ? nodeR(b) + 2.5 : 0)
          : crossEdgePath(a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, onPath ? nodeR(b) + 2.5 : 0);
        return (
          <path
            key={e.id}
            d={d}
            vectorEffect="non-scaling-stroke"
            markerEnd={onPath ? "url(#map-arrow)" : undefined}
            style={{
              stroke: onPath ? "var(--color-ink)" : color(a.topicId),
              strokeOpacity: onPath ? 0.8 : dimAll && !(lit(e.premiseId) && lit(e.claimId)) ? 0.07 : focus !== null && a.topicId !== focus && b.topicId !== focus ? 0.1 : 0.5,
              strokeWidth: onPath ? 1.4 : 1.1,
              // Dashes mean a fact, so a link between ideas is solid everywhere.
              strokeDasharray: e.pending ? "4 4" : undefined,
            }}
          />
        );
      })}
    </g>
  );
});

interface NodesProps {
  layout: IslandLayout;
  nodes: Map<string, GraphNodeView>;
  topics: GraphTopicView[];
  color: (t: string | null) => string;
  selected: string | null;
  litKey: string;
  lit: (id: string) => boolean;
  focus: string | null;
  path: Set<string> | null;
  goalLinked: boolean;
  onHover: (id: string | null, x: number, y: number) => void;
  onKeyFocus: (id: string) => void;
  onPick: (id: string) => void;
  onMenu: (target: MapMenuTarget, x: number, y: number) => void;
}

const Nodes = memo(
  function Nodes({ layout, nodes, color, selected, lit, focus, path, goalLinked, onHover, onKeyFocus, onPick, onMenu }: NodesProps) {
    return (
      <g>
        {[...layout.nodes.values()].map((p) => {
          const n = nodes.get(p.id);
          if (!n) return null;
          const r = nodeR(p);
          const c = color(p.topicId);
          const on = lit(p.id);
          const away = focus !== null && p.topicId !== focus && !path?.has(p.id);
          return (
            <g
              key={p.id}
              className="cursor-pointer outline-none focus-visible:[&>circle:first-child]:stroke-[var(--color-accent)] focus-visible:[&>circle:first-child]:[stroke-width:2px]"
              style={{ opacity: away ? 0.22 : on ? 1 : 0.16, transition: "opacity 200ms" }}
              role="button"
              tabIndex={focus === p.topicId || path?.has(p.id) ? 0 : -1}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && onKeyFocus(p.id)}
              aria-label={`${n.name}: ${statusText(n)}`}
              aria-pressed={p.id === selected}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                onPick(p.id);
              }}
              onClick={(e) => {
                e.stopPropagation();
                onPick(p.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onMenu({ claimId: p.id }, e.clientX, e.clientY);
              }}
              onPointerEnter={(e) => {
                const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                onHover(p.id, e.clientX - rect.left, e.clientY - rect.top);
              }}
              onPointerLeave={() => onHover(null, 0, 0)}
            >
              {/* An invisible target, so small dots are easy to hit. */}
              <circle cx={p.x} cy={p.y} r={r + 7} style={{ fill: "transparent" }} />
              {n.status === "known" && <circle cx={p.x} cy={p.y} r={r * 2.6} style={{ fill: `url(#halo-${cssId(p.topicId)})` }} className="pointer-events-none" />}
              {n.inGoal && goalLinked && p.id !== selected && (
                <circle cx={p.x} cy={p.y} r={r + 4} vectorEffect="non-scaling-stroke" style={{ fill: "none", stroke: "var(--color-accent)", strokeWidth: n.target ? 1.8 : 1.1, strokeOpacity: n.target ? 1 : 0.7 }} />
              )}
              {p.id === selected && <circle cx={p.x} cy={p.y} r={r + 5} vectorEffect="non-scaling-stroke" style={{ fill: "none", stroke: "var(--color-ink)", strokeWidth: 1.6 }} />}
              <circle
                cx={p.x}
                cy={p.y}
                r={r}
                vectorEffect="non-scaling-stroke"
                className={n.status === "pending" ? "map-pending" : undefined}
                style={
                  n.status === "known"
                    ? { fill: c, stroke: "var(--color-canvas)", strokeWidth: 1 }
                    : n.status === "parked"
                      ? { fill: "var(--color-canvas)", stroke: "var(--color-parked)", strokeWidth: 1.5, strokeDasharray: "2.5 2" }
                      : n.status === "pending"
                        ? { fill: "var(--color-canvas)", stroke: "var(--color-accent)", strokeWidth: 1.4, strokeDasharray: "3 2.5" }
                        : { fill: "var(--color-canvas)", stroke: c, strokeOpacity: 0.85, strokeWidth: 1.4 }
                }
              />
              {n.due && <circle cx={p.x + r * 0.78} cy={p.y - r * 0.78} r={2.7} vectorEffect="non-scaling-stroke" style={{ fill: "var(--color-map-due)", stroke: "var(--color-canvas)", strokeWidth: 1 }} />}
            </g>
          );
        })}
      </g>
    );
  },
  (a, b) => a.layout === b.layout && a.nodes === b.nodes && a.selected === b.selected && a.litKey === b.litKey && a.topics === b.topics && a.focus === b.focus,
);
