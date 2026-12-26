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
 * A milestone's branch with dagre: prerequisites lead into the ideas they support.
 * `edges` run premise → dependent.
 */
export function layoutBranch(ids: readonly string[], edges: readonly (readonly [string, string])[], size: (id: string) => Size, opts: { nodesep?: number; ranksep?: number; direction?: "TB" | "LR" } = {}): BranchLayout {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: opts.direction ?? "TB", nodesep: opts.nodesep ?? 16, ranksep: opts.ranksep ?? 40, marginx: 0, marginy: 0 });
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

/** Whether two centred boxes overlap (with a little breathing room). */
export function overlaps(a: Rect, b: Rect, gap = 0): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w + gap * 2 && Math.abs(a.y - b.y) * 2 < a.h + b.h + gap * 2;
}
