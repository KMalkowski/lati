import dagre from "@dagrejs/dagre";

export interface Size {
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}

export interface BranchLayout {
  /** Node centres, from the branch's top left. */
  pos: Map<string, Point>;
  w: number;
  h: number;
  edges: { from: string; to: string; points: Point[] }[];
}

/**
 * A milestone's branch with dagre: premises below, what rests on them above (so the milestone sits on top).
 * `edges` run premise → dependent.
 */
export function layoutBranch(ids: readonly string[], edges: readonly (readonly [string, string])[], size: (id: string) => Size, opts: { nodesep?: number; ranksep?: number } = {}): BranchLayout {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "BT", nodesep: opts.nodesep ?? 16, ranksep: opts.ranksep ?? 40, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  const known = new Set(ids);
  for (const id of ids) {
    const s = size(id);
    g.setNode(id, { width: s.w, height: s.h });
  }
  const kept = edges.filter(([a, b]) => known.has(a) && known.has(b) && a !== b);
  for (const [a, b] of kept) g.setEdge(a, b);
  dagre.layout(g);
  const pos = new Map<string, Point>();
  for (const id of ids) {
    const n = g.node(id);
    pos.set(id, { x: n.x, y: n.y });
  }
  const label = g.graph();
  return {
    pos,
    w: ids.length ? (label.width ?? 0) : 0,
    h: ids.length ? (label.height ?? 0) : 0,
    edges: kept.map(([from, to]) => ({ from, to, points: g.edge(from, to).points.map((p) => ({ x: p.x, y: p.y })) })),
  };
}

export const PER_ROW = 6;
const GAP_X = 18;
/** Room between milestone rows, for an arc between rows. */
const ROW_GAP = 40;
/** The most a same-row "comes after" arc's control points rise above the row (see `milestoneArc`). */
const ARC_RISE = 46;
/** How high a same-row arc's curve actually peaks above the row's top: 3/4 of its rise (a cubic with both control
 * points at the top), plus where it starts (up to 4px above a node). */
export const ARC_PEAK = 4 + ARC_RISE * 0.75;
/** The stem's bar sits this far above the arcs' highest peak, so the two never cross. */
const BAR_CLEAR = 8;
/** From the capstone's bottom to the first row's top: the stem, the bar it meets, and the arcs under the bar. */
const CAP_TO_ROW = Math.ceil(ARC_PEAK + BAR_CLEAR + 44);
const ROW_TO_PANEL = 28;
const MARGIN = 20;
export const PANEL_PAD = { x: 22, y: 18 };

export interface PlanLayout {
  width: number;
  height: number;
  cap: Rect | null;
  milestones: Map<string, Rect & { row: number }>;
  /** Where the stem meets the first row. */
  lineY: number;
  line: { x1: number; x2: number } | null;
  /** The faint "dropped" line under the rows. */
  dropped: Rect | null;
  /** The selected milestone's panel, and where its content starts. */
  panel: Rect;
  content: Point;
}

/**
 * The plan, composed: the capstone on top with one stem, the milestones in rows of up to six in their order, and the
 * selected milestone's panel below them, so the branch never crosses the rows. Rects are centred (x, y = middle).
 */
export function composePlan(input: { capstone: Size | null; milestones: readonly { key: string; size: Size }[]; dropped: Size | null; panel: Size; perRow?: number }): PlanLayout {
  const per = input.perRow ?? PER_ROW;
  const rows: { key: string; size: Size }[][] = [];
  for (let i = 0; i < input.milestones.length; i += per) rows.push(input.milestones.slice(i, i + per));
  const rowW = rows.map((r) => r.reduce((w, m) => w + m.size.w, 0) + GAP_X * Math.max(0, r.length - 1));
  const rowH = rows.map((r) => Math.max(0, ...r.map((m) => m.size.h)));
  const panelW = input.panel.w + PANEL_PAD.x * 2;
  const panelH = input.panel.h + PANEL_PAD.y * 2;
  const width = Math.max(...rowW, input.capstone?.w ?? 0, panelW, input.dropped?.w ?? 0) + MARGIN * 2;

  let y = MARGIN;
  let cap: Rect | null = null;
  if (input.capstone) {
    cap = { x: width / 2, y: y + input.capstone.h / 2, ...input.capstone };
    // No rows (every milestone dropped): no stem, so no room for one.
    y += input.capstone.h + (rows.length ? CAP_TO_ROW : 16);
  } else if (rows.length) {
    y += Math.ceil(ARC_PEAK) + 6; // Room for arcs above the first row.
  }
  const milestones = new Map<string, Rect & { row: number }>();
  rows.forEach((r, ri) => {
    let x = (width - rowW[ri]!) / 2;
    const cy = y + rowH[ri]! / 2;
    for (const m of r) {
      milestones.set(m.key, { x: x + m.size.w / 2, y: cy, ...m.size, row: ri });
      x += m.size.w + GAP_X;
    }
    y += rowH[ri]! + (ri < rows.length - 1 ? ROW_GAP : 0);
  });
  const firstRow = rows[0] ?? [];
  const firstTop = Math.min(...firstRow.map((m) => milestones.get(m.key)!.y - m.size.h / 2));
  // Above the highest arc any first-row pair can draw, so "comes after" arcs pass under it.
  const lineY = firstRow.length ? firstTop - ARC_PEAK - BAR_CLEAR : y;
  const xs = firstRow.map((m) => milestones.get(m.key)!.x);
  const line = xs.length > 1 ? { x1: Math.min(...xs), x2: Math.max(...xs) } : null;

  let dropped: Rect | null = null;
  if (input.dropped) {
    y += 10;
    dropped = { x: width / 2, y: y + input.dropped.h / 2, ...input.dropped };
    y += input.dropped.h;
  }
  y += ROW_TO_PANEL;
  const panel: Rect = { x: width / 2, y: y + panelH / 2, w: panelW, h: panelH };
  const content = { x: (width - input.panel.w) / 2, y: y + PANEL_PAD.y };
  y += panelH + MARGIN;
  return { width, height: y, cap, milestones, lineY, line, dropped, panel, content };
}

/** A smooth path through dagre's edge points. */
export function pathThrough(pts: readonly Point[]): string {
  if (pts.length === 0) return "";
  let d = `M${pts[0]!.x},${pts[0]!.y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    d += ` Q${p.x},${p.y} ${(p.x + q.x) / 2},${(p.y + q.y) / 2}`;
  }
  const last = pts.at(-1)!;
  return `${d} L${last.x},${last.y}`;
}

/**
 * A "comes after" arc between two milestones: over the top in the same row, else from the earlier row's bottom to the
 * later row's top (or back up, when the order runs the other way).
 */
export function milestoneArc(a: Rect & { row: number }, b: Rect & { row: number }): string {
  if (a.row === b.row) {
    const dir = b.x > a.x ? 1 : -1;
    const x1 = a.x + 12 * dir;
    const x2 = b.x - 12 * dir;
    const y1 = a.y - a.h / 2 - 2;
    const y2 = b.y - b.h / 2 - 4;
    const h = Math.min(ARC_RISE, 22 + Math.abs(b.x - a.x) * 0.06);
    const top = Math.min(y1, y2) - h;
    return `M${x1},${y1} C${x1},${top} ${x2},${top} ${x2},${y2}`;
  }
  const down = a.row < b.row;
  const from = { x: a.x, y: down ? a.y + a.h / 2 + 2 : a.y - a.h / 2 - 2 };
  const to = { x: b.x, y: down ? b.y - b.h / 2 - 4 : b.y + b.h / 2 + 4 };
  const my = (from.y + to.y) / 2;
  return `M${from.x},${from.y} C${from.x},${my} ${to.x},${my} ${to.x},${to.y}`;
}

/** Whether two centred boxes overlap (with a little breathing room). */
export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w + gap * 2 && Math.abs(a.y - b.y) * 2 < a.h + b.h + gap * 2;
}
