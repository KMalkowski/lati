/**
 * Island map layout: every topic is an island, and inside each island its claims grow
 * outward as a radial skill tree (foundations by the core, what builds on them further out).
 * Pure and deterministic, so the same graph always lands in the same place.
 */

export interface LayoutTopic {
  id: string;
}
export interface LayoutNode {
  id: string;
  topicId: string;
  /** Has links to claims that aren't drawn (trimmed by the size cap), so it isn't "unlinked". */
  hiddenLinks?: boolean;
}
export interface LayoutEdge {
  premiseId: string;
  claimId: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface PlacedNode extends Point {
  id: string;
  topicId: string;
  /** Angle from the island centre, radians. */
  angle: number;
  /** Ring index: 0 = foundation. -1 for unlinked claims on the outer orbit. */
  depth: number;
  /** No links at all, in or out of its topic. */
  unlinked: boolean;
}

export interface Branch {
  /** Junction on the way from the core to this branch's foundations. */
  junction: Point;
  roots: string[];
}

export interface Island extends Point {
  topicId: string;
  /** Outer radius, where the progress ring sits. */
  r: number;
  coreR: number;
  /** Radius of each tree ring, by depth. */
  rings: number[];
  /** Radius of the unlinked-claims orbit, or null when there are none. */
  orbitR: number | null;
  branches: Branch[];
}

export interface Bridge {
  key: string;
  a: string;
  b: string;
  /** Rim points facing each other. */
  pa: Point;
  pb: Point;
  mid: Point;
  edges: LayoutEdge[];
}

export interface IslandLayout {
  islands: Map<string, Island>;
  nodes: Map<string, PlacedNode>;
  bridges: Bridge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export const NODE_GAP = 28; // arc distance between neighbouring claims on a ring
const RING_GAP = 52;
const CORE_R = 26;
const FIRST_RING_MIN = 92;
const ORBIT_GAP = 40;
const ORBIT_SPACING = 24;
const RIM_PAD = 26;
const ISLAND_GAP = 130;
const CAPTION_ROOM = 90; // space above each island for its caption
const BRANCH_GAP = 0.14; // radians between branches (less when there are many)
const TAU = Math.PI * 2;

const polar = (r: number, a: number): Point => ({ x: Math.cos(a) * r, y: Math.sin(a) * r });

interface LocalIsland {
  topicId: string;
  r: number;
  rings: number[];
  orbitR: number | null;
  nodes: { id: string; r: number; angle: number; depth: number; unlinked: boolean }[];
  branches: { angle: number; roots: string[] }[];
}

/** Lays out one topic around its own centre. */
function layoutIsland(topicId: string, ids: string[], premises: Map<string, string[]>, dependents: Map<string, string[]>, linkedElsewhere: Set<string>): LocalIsland {
  const inTopic = new Set(ids);
  const pre = (id: string) => (premises.get(id) ?? []).filter((p) => inTopic.has(p));
  const post = (id: string) => (dependents.get(id) ?? []).filter((d) => inTopic.has(d));

  // Connected pieces, over links inside the topic.
  const seen = new Set<string>();
  const comps: string[][] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      const x = stack.pop()!;
      comp.push(x);
      for (const y of [...pre(x), ...post(x)]) {
        if (!seen.has(y)) {
          seen.add(y);
          stack.push(y);
        }
      }
    }
    comps.push(comp);
  }

  // Depth = longest chain of premises beneath a claim.
  const depth = new Map<string, number>();
  const depthOf = (id: string, trail: Set<string>): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (trail.has(id)) return 0; // a loop should never exist; don't recurse forever if one does
    trail.add(id);
    const ps = pre(id);
    const d = ps.length === 0 ? 0 : 1 + Math.max(...ps.map((p) => depthOf(p, trail)));
    trail.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const id of ids) depthOf(id, new Set());

  const trees = comps.filter((c) => c.length > 1).toSorted((a, b) => b.length - a.length || (a[0]! < b[0]! ? -1 : 1));
  // Claims linked only to other topics share one branch (it turns to face those topics); the rest are truly unlinked.
  const singles = comps.filter((c) => c.length === 1).map((c) => c[0]!).toSorted();
  const outward = singles.filter((id) => linkedElsewhere.has(id));
  const loose = singles.filter((id) => !linkedElsewhere.has(id));
  if (outward.length > 0) trees.push(outward);
  const maxDepth = Math.max(0, ...trees.flat().map((id) => depth.get(id)!));

  // Order each tree's layers to keep links from crossing: DFS seed, then barycentre sweeps.
  const layered = trees.map((comp) => {
    const layers: string[][] = [];
    for (const id of comp) (layers[depth.get(id)!] ??= []).push(id);
    for (const l of layers) l?.sort();
    const order = new Map<string, number>();
    const visit = (id: string) => {
      if (order.has(id)) return;
      order.set(id, order.size);
      for (const n of [...post(id), ...pre(id)].toSorted()) visit(n);
    };
    const first = (layers[0] ?? []).toSorted((a, b) => post(b).length - post(a).length || (a < b ? -1 : 1))[0];
    if (first) visit(first);
    for (const id of comp) visit(id);
    for (const l of layers) l?.sort((a, b) => order.get(a)! - order.get(b)!);
    const centre = (id: string, ref: Map<string, number>, nbrs: string[]) => {
      const xs = nbrs.map((n) => ref.get(n)).filter((v): v is number => v !== undefined);
      return xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : (ref.get(id) ?? 0.5);
    };
    for (let pass = 0; pass < 4; pass++) {
      for (let d = 1; d < layers.length; d++) {
        const below = layers[d - 1] ?? [];
        const ref = new Map(below.map((id, i) => [id, (i + 0.5) / below.length]));
        layers[d]?.sort((a, b) => centre(a, ref, pre(a)) - centre(b, ref, pre(b)));
      }
      for (let d = layers.length - 2; d >= 0; d--) {
        const above = layers[d + 1] ?? [];
        const ref = new Map(above.map((id, i) => [id, (i + 0.5) / above.length]));
        layers[d]?.sort((a, b) => centre(a, ref, post(a)) - centre(b, ref, post(b)));
      }
    }
    return layers.map((l) => l ?? []);
  });

  // Pick the first ring so every branch fits around the circle.
  const ringsFor = (r0: number) => Array.from({ length: maxDepth + 1 }, (_, d) => r0 + d * RING_GAP);
  const needOf = (layers: string[][], rings: number[]) => Math.max(...layers.map((l, d) => (l.length * NODE_GAP) / rings[d]!));
  // Gaps shrink when there are many branches, so they never use more than 30% of the circle.
  const gap = layered.length ? Math.min(BRANCH_GAP, (TAU * 0.3) / layered.length) : 0;
  let r0 = FIRST_RING_MIN;
  let rings = ringsFor(r0);
  const totalNeed = () => layered.reduce((s, l) => s + needOf(l, rings) + gap, 0);
  for (let guard = 0; layered.length > 0 && totalNeed() > TAU && guard < 5000; guard++) {
    r0 += 6;
    rings = ringsFor(r0);
  }

  // Share out the circle: each branch gets what it needs, plus an even share of what's left.
  const needs = layered.map((l) => needOf(l, rings) + gap);
  const spare = layered.length ? (TAU - needs.reduce((s, v) => s + v, 0)) / layered.length : 0;
  const nodes: LocalIsland["nodes"] = [];
  const branches: LocalIsland["branches"] = [];
  let cursor = -Math.PI / 2 - (needs[0] ?? 0) / 2 - spare / 2;
  layered.forEach((layers, i) => {
    const span = needs[i]! + spare;
    const mid = cursor + span / 2;
    const half = (span - gap) / 2;
    const angle = new Map<string, number>();
    layers.forEach((layer, d) => {
      const step = NODE_GAP / rings[d]!;
      // Foundations spread evenly; later rings sit over what they build on, then get nudged apart.
      let want: number[];
      if (d === 0) {
        const spread = Math.min(step * 1.6, layer.length > 1 ? (2 * half) / (layer.length - 1) : 0);
        want = layer.map((_, j) => mid + (j - (layer.length - 1) / 2) * spread);
      } else {
        want = layer.map((id) => {
          const as = pre(id).map((p) => angle.get(p)).filter((v): v is number => v !== undefined);
          return as.length ? as.reduce((s, v) => s + v, 0) / as.length : mid;
        });
      }
      const placed = separate(want, step, mid - half, mid + half);
      layer.forEach((id, j) => {
        angle.set(id, placed[j]!);
        nodes.push({ id, r: rings[d]!, angle: placed[j]!, depth: d, unlinked: false });
      });
    });
    branches.push({ angle: mid, roots: layers[0] ?? [] });
    cursor += span;
  });

  // Unlinked claims ride an orbit outside the tree.
  const treeOuter = layered.length ? rings[maxDepth]! : CORE_R + 30;
  let orbitR: number | null = null;
  if (loose.length > 0) {
    orbitR = Math.max(treeOuter + ORBIT_GAP, (loose.length * ORBIT_SPACING) / TAU, layered.length ? 0 : FIRST_RING_MIN - 20);
    const step = TAU / loose.length;
    loose.forEach((id, j) => nodes.push({ id, r: orbitR!, angle: -Math.PI / 2 + step * (j + 0.5), depth: -1, unlinked: true }));
  }
  const r = (orbitR ?? treeOuter) + RIM_PAD;
  return { topicId, r, rings: layered.length ? rings : [], orbitR, nodes, branches };
}

/** Keeps sorted wanted angles at least `gap` apart, inside [lo, hi] when they fit. */
function separate(want: number[], gap: number, lo: number, hi: number): number[] {
  const n = want.length;
  if (n === 0) return [];
  const order = want.map((w, i) => [w, i] as const).toSorted((a, b) => a[0] - b[0]);
  const out = order.map(([w]) => w);
  for (let i = 1; i < n; i++) out[i] = Math.max(out[i]!, out[i - 1]! + gap);
  // Pull the run back inside the branch's span, centred on what was wanted.
  const wantMean = order.reduce((s, [w]) => s + w, 0) / n;
  const outMean = out.reduce((s, v) => s + v, 0) / n;
  let shift = wantMean - outMean;
  const width = out[n - 1]! - out[0]!;
  if (width <= hi - lo) shift = Math.min(Math.max(shift, lo - out[0]!), hi - out[n - 1]!);
  else shift = (lo + hi) / 2 - (out[0]! + out[n - 1]!) / 2;
  const result: number[] = Array.from({ length: n }, () => 0);
  order.forEach(([, i], k) => (result[i] = out[k]! + shift));
  return result;
}

/**
 * Places islands without overlap, largest first, each as close as it can get to the
 * islands it links to (or the middle), stretched to the pane's aspect ratio.
 */
function arrange(locals: LocalIsland[], links: Map<string, number>, aspect: number): Map<string, Point> {
  const pos = new Map<string, Point>();
  if (locals.length === 0) return pos;
  if (locals.length > MAX_PACKED) return shelves(locals, aspect);
  const linkCount = (a: string, b: string) => links.get(pairKey(a, b)) ?? 0;
  // Biggest first; after that, whichever is most linked to what's already down.
  const left = [...locals].toSorted((a, b) => b.r - a.r || (a.topicId < b.topicId ? -1 : 1));
  const placed: LocalIsland[] = [];
  const room = (l: LocalIsland) => l.r + CAPTION_ROOM / 2;
  // Captions sit above islands, so treat each island's centre as a little lower.
  const centre = (l: LocalIsland, p: Point): Point => ({ x: p.x, y: p.y - CAPTION_ROOM / 2 });
  while (left.length > 0) {
    let pick = 0;
    if (placed.length > 0) {
      let best = -1;
      left.forEach((l, i) => {
        const score = placed.reduce((s, p) => s + linkCount(l.topicId, p.topicId), 0);
        if (score > best) {
          best = score;
          pick = i;
        }
      });
    }
    const cur = left.splice(pick, 1)[0]!;
    if (placed.length === 0) {
      pos.set(cur.topicId, { x: 0, y: 0 });
      placed.push(cur);
      continue;
    }
    // Aim for the linked islands' centre of mass, else the middle of what's placed.
    let tx = 0;
    let ty = 0;
    let tw = 0;
    for (const p of placed) {
      const w = linkCount(cur.topicId, p.topicId) * 4 + p.r / 400;
      const pp = centre(p, pos.get(p.topicId)!);
      tx += pp.x * w;
      ty += pp.y * w;
      tw += w;
    }
    tx /= tw;
    ty /= tw;
    let bestPoint: Point | null = null;
    let bestCost = Infinity;
    for (const p of placed) {
      const pc = centre(p, pos.get(p.topicId)!);
      const dist = room(p) + room(cur) + ISLAND_GAP;
      for (let k = 0; k < 48; k++) {
        const a = (k / 48) * TAU;
        const c = { x: pc.x + Math.cos(a) * dist, y: pc.y + Math.sin(a) * dist };
        const ok = placed.every((q) => {
          const qc = centre(q, pos.get(q.topicId)!);
          return Math.hypot(qc.x - c.x, qc.y - c.y) >= room(q) + room(cur) + ISLAND_GAP - 0.5;
        });
        if (!ok) continue;
        let cost = ((c.x - tx) / aspect) ** 2 + (c.y - ty) ** 2;
        // Captions sit above islands, so stacking one straight under another squeezes the caption into the gap.
        if (placed.some((q) => Math.abs(pos.get(q.topicId)!.x - c.x) < (q.r + cur.r) * 0.6)) cost *= 1.8;
        if (cost < bestCost - 1e-6) {
          bestCost = cost;
          bestPoint = c;
        }
      }
    }
    const at = bestPoint ?? { x: 0, y: 0 };
    pos.set(cur.topicId, { x: at.x, y: at.y + CAPTION_ROOM / 2 });
    placed.push(cur);
  }
  return pos;
}

/** Beyond this many islands, careful placement gets slow (it's cubic); rows are fast and still tidy. */
const MAX_PACKED = 40;

/** Rows of islands, largest first, wrapped to roughly the pane's aspect ratio. */
function shelves(locals: LocalIsland[], aspect: number): Map<string, Point> {
  const pos = new Map<string, Point>();
  const sorted = [...locals].toSorted((a, b) => b.r - a.r || (a.topicId < b.topicId ? -1 : 1));
  const area = sorted.reduce((s, l) => s + (2 * l.r + ISLAND_GAP) * (2 * l.r + ISLAND_GAP + CAPTION_ROOM), 0);
  const rowWidth = Math.sqrt(area * aspect);
  let y = 0;
  let row: LocalIsland[] = [];
  const flush = () => {
    const height = Math.max(...row.map((l) => 2 * l.r)) + CAPTION_ROOM;
    const width = row.reduce((s, l) => s + 2 * l.r, 0) + ISLAND_GAP * (row.length - 1);
    let x = -width / 2;
    for (const l of row) {
      pos.set(l.topicId, { x: x + l.r, y: y + CAPTION_ROOM + height / 2 - CAPTION_ROOM / 2 });
      x += 2 * l.r + ISLAND_GAP;
    }
    y += height + ISLAND_GAP;
    row = [];
  };
  let used = 0;
  for (const l of sorted) {
    if (row.length > 0 && used + 2 * l.r > rowWidth) {
      flush();
      used = 0;
    }
    row.push(l);
    used += 2 * l.r + ISLAND_GAP;
  }
  if (row.length > 0) flush();
  return pos;
}

/** Key for an unordered pair of topics. NUL can't appear in a topic title, so the key is unambiguous. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

export function layoutIslands(
  topics: readonly LayoutTopic[],
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  aspect = 1.5,
): IslandLayout {
  const premises = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const topicOf = new Map(nodes.map((n) => [n.id, n.topicId]));
  for (const e of edges) {
    if (!topicOf.has(e.premiseId) || !topicOf.has(e.claimId)) continue;
    (premises.get(e.claimId) ?? premises.set(e.claimId, []).get(e.claimId)!).push(e.premiseId);
    (dependents.get(e.premiseId) ?? dependents.set(e.premiseId, []).get(e.premiseId)!).push(e.claimId);
  }

  const idsByTopic = new Map<string, string[]>(topics.map((t) => [t.id, []]));
  for (const n of nodes) idsByTopic.get(n.topicId)?.push(n.id);
  const crossByPair = new Map<string, { a: string; b: string; edges: LayoutEdge[] }>();
  const linkedElsewhere = new Set<string>(nodes.filter((n) => n.hiddenLinks).map((n) => n.id));
  for (const e of edges) {
    const a = topicOf.get(e.premiseId);
    const b = topicOf.get(e.claimId);
    if (a === undefined || b === undefined || a === b) continue;
    linkedElsewhere.add(e.premiseId);
    linkedElsewhere.add(e.claimId);
    const k = pairKey(a, b);
    const entry = crossByPair.get(k) ?? crossByPair.set(k, { a: a < b ? a : b, b: a < b ? b : a, edges: [] }).get(k)!;
    entry.edges.push(e);
  }
  const linkCounts = new Map([...crossByPair].map(([k, v]) => [k, v.edges.length]));
  const locals = topics
    .filter((t) => (idsByTopic.get(t.id) ?? []).length > 0)
    .map((t) => layoutIsland(t.id, idsByTopic.get(t.id)!, premises, dependents, linkedElsewhere));
  const centres = arrange(locals, linkCounts, aspect);

  // Turn each island so the claims that link to other islands face them.
  const islands = new Map<string, Island>();
  const placedNodes = new Map<string, PlacedNode>();
  for (const l of locals) {
    const c = centres.get(l.topicId)!;
    let sx = 0;
    let sy = 0;
    let wx = 0;
    let wy = 0;
    for (const n of l.nodes) {
      for (const other of [...(premises.get(n.id) ?? []), ...(dependents.get(n.id) ?? [])]) {
        const ot = topicOf.get(other);
        if (ot === undefined || ot === l.topicId) continue;
        const oc = centres.get(ot);
        if (!oc) continue;
        const toward = Math.atan2(oc.y - c.y, oc.x - c.x);
        sx += Math.cos(toward);
        sy += Math.sin(toward);
        wx += Math.cos(n.angle);
        wy += Math.sin(n.angle);
      }
    }
    const rotate = sx || sy ? Math.atan2(sy, sx) - Math.atan2(wy, wx) : 0;
    for (const n of l.nodes) {
      const a = n.angle + rotate;
      const p = polar(n.r, a);
      placedNodes.set(n.id, { id: n.id, topicId: l.topicId, x: c.x + p.x, y: c.y + p.y, angle: normAngle(a), depth: n.depth, unlinked: n.unlinked });
    }
    // Junctions sit just inside the first ring, so each branch reads as one spoke that splits into its foundations.
    const jr = l.rings.length ? Math.max(CORE_R + 14, l.rings[0]! - 26) : CORE_R;
    islands.set(l.topicId, {
      topicId: l.topicId,
      x: c.x,
      y: c.y,
      r: l.r,
      coreR: CORE_R,
      rings: l.rings,
      orbitR: l.orbitR,
      branches: l.branches.map((b) => {
        const p = polar(jr, b.angle + rotate);
        return { junction: { x: c.x + p.x, y: c.y + p.y }, roots: b.roots };
      }),
    });
  }

  const bridges: Bridge[] = [];
  for (const [key, { a, b, edges: list }] of crossByPair) {
    const A = islands.get(a);
    const B = islands.get(b);
    if (!A || !B) continue;
    const ang = Math.atan2(B.y - A.y, B.x - A.x);
    const pa = { x: A.x + Math.cos(ang) * A.r, y: A.y + Math.sin(ang) * A.r };
    const pb = { x: B.x - Math.cos(ang) * B.r, y: B.y - Math.sin(ang) * B.r };
    bridges.push({ key, a, b, pa, pb, mid: { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, edges: list });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const i of islands.values()) {
    minX = Math.min(minX, i.x - i.r);
    maxX = Math.max(maxX, i.x + i.r);
    minY = Math.min(minY, i.y - i.r);
    maxY = Math.max(maxY, i.y + i.r);
  }
  if (islands.size === 0) [minX, minY, maxX, maxY] = [0, 0, 0, 0];
  return { islands, nodes: placedNodes, bridges, bounds: { minX, minY, maxX, maxY } };
}

/** Bounds of one island's circle. Its caption is screen-sized, so the camera reserves room for it. */
export function islandBounds(i: Island): IslandLayout["bounds"] {
  return { minX: i.x - i.r, maxX: i.x + i.r, minY: i.y - i.r, maxY: i.y + i.r };
}

const normAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A selected claim's path: what it builds on (up), what builds on it (down), and its direct links. */
export interface Trail {
  id: string;
  up: Set<string>;
  down: Set<string>;
  direct: Set<string>;
  /** Everything on the path, the selected claim included. */
  all: Set<string>;
}

export function trailOf(id: string, edges: readonly LayoutEdge[]): Trail {
  const upIndex = new Map<string, string[]>();
  const downIndex = new Map<string, string[]>();
  for (const e of edges) {
    (upIndex.get(e.claimId) ?? upIndex.set(e.claimId, []).get(e.claimId)!).push(e.premiseId);
    (downIndex.get(e.premiseId) ?? downIndex.set(e.premiseId, []).get(e.premiseId)!).push(e.claimId);
  }
  const walk = (index: Map<string, string[]>) => {
    const seen = new Set<string>();
    const stack = [id];
    while (stack.length > 0) {
      for (const n of index.get(stack.pop()!) ?? []) {
        if (n !== id && !seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    return seen;
  };
  const up = walk(upIndex);
  const down = walk(downIndex);
  const direct = new Set([...(upIndex.get(id) ?? []), ...(downIndex.get(id) ?? [])]);
  return { id, up, down, direct, all: new Set([id, ...up, ...down]) };
}

/** True for links the path actually runs along, not shortcuts that skip the selected claim. */
export function onTrail(t: Trail, e: LayoutEdge): boolean {
  const upward = (e.claimId === t.id || t.up.has(e.claimId)) && t.up.has(e.premiseId);
  const downward = (e.premiseId === t.id || t.down.has(e.premiseId)) && t.down.has(e.claimId);
  return upward || downward;
}

/** Every claim upstream (what it builds on) and downstream (what builds on it), across topics. */
export function pathThrough(id: string, edges: readonly LayoutEdge[]): Set<string> {
  return trailOf(id, edges).all;
}
