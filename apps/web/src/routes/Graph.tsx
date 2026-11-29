import dagre from "@dagrejs/dagre";
import type { ClaimStatus, GraphView, ServerEvent } from "@lati/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Network, Search, Target, X } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ClaimPanel } from "../components/ClaimPanel.tsx";
import { cx, STATUS_LABEL } from "../lib/format.ts";
import { useRpc } from "../lib/rpc.ts";

const NODE_W = 220;
const NODE_H = 64;

type ClaimNodeData = { name: string; statement: string; status: ClaimStatus; target: boolean; dim: boolean };

const STATUS_DOT: Record<ClaimStatus, string> = {
  known: "bg-known",
  unknown: "bg-transparent border border-ink-3",
  parked: "bg-parked",
  pending: "bg-accent/40 animate-pulse",
};

const ClaimNode = memo(function ClaimNode({ data, selected }: NodeProps<Node<ClaimNodeData>>) {
  return (
    <div
      className={cx(
        "w-[220px] rounded-xl border bg-surface px-3 py-2 shadow-[0_1px_2px_rgb(0_0_0/0.05)] transition",
        selected ? "border-accent ring-2 ring-accent/25" : data.target ? "border-accent/50" : "border-line",
        data.status === "pending" && "border-dashed opacity-70",
        data.dim && "opacity-35",
      )}
      title={data.statement}
    >
      <Handle type="target" position={Position.Bottom} className="!size-1.5 !border-0 !bg-line-strong" />
      <div className="flex items-center gap-2">
        <span className={cx("size-2 shrink-0 rounded-full", STATUS_DOT[data.status])} />
        <span className="truncate text-[12.5px] font-medium text-ink">{data.name}</span>
        {data.target && <Target size={12} className="ml-auto shrink-0 text-accent" />}
      </div>
      <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-ink-2">{data.statement}</p>
      <Handle type="source" position={Position.Top} className="!size-1.5 !border-0 !bg-line-strong" />
    </div>
  );
});

const nodeTypes = { claim: ClaimNode };

/** Layered layout: foundations at the bottom, the ideas resting on them above. */
/** Dagre positions, computed once per graph. */
function positions(view: GraphView): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "BT", nodesep: 36, ranksep: 90, edgesep: 24, marginx: 40, marginy: 40, ranker: "tight-tree" });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of view.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
  for (const e of view.edges) g.setEdge(e.premiseId, e.claimId);
  dagre.layout(g);
  return new Map(view.nodes.map((n) => [n.id, g.node(n.id) ?? { x: 0, y: 0 }]));
}

/** Nodes and edges styled for the current search and selection. */
function layout(view: GraphView, pos: Map<string, { x: number; y: number }>, query: string, selected: string | null): { nodes: Node<ClaimNodeData>[]; edges: Edge[] } {
  const q = query.trim().toLowerCase();
  const nodes: Node<ClaimNodeData>[] = view.nodes.map((n) => {
    const p = pos.get(n.id);
    const match = !q || n.name.toLowerCase().includes(q) || n.statement.toLowerCase().includes(q);
    return {
      id: n.id,
      type: "claim",
      // Known size up front, so fitView frames every node before measurement.
      width: NODE_W,
      height: NODE_H,
      position: { x: (p?.x ?? 0) - NODE_W / 2, y: (p?.y ?? 0) - NODE_H / 2 },
      data: { name: n.name, statement: n.statement, status: n.status, target: n.target, dim: !match },
    };
  });
  const edges: Edge[] = view.edges.map((e) => {
    // Edges touching the selected claim stand out; the rest recede.
    const linked = selected !== null && (e.premiseId === selected || e.claimId === selected);
    const dim = selected !== null && !linked;
    return {
    id: e.id,
    // Arrows run up from the premise (below) into the claim resting on it.
    source: e.premiseId,
    target: e.claimId,
    sourceHandle: null,
    targetHandle: null,
    type: "default",
    animated: e.pending,
    zIndex: linked ? 1 : 0,
    markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, ...(linked ? { color: "var(--color-accent)" } : {}) },
    style: {
      ...(e.pending ? { strokeDasharray: "4 4" } : {}),
      ...(linked ? { stroke: "var(--color-accent)", strokeWidth: 1.75 } : {}),
      ...(dim ? { opacity: 0.5 } : {}),
    },
  };
  });
  return { nodes, edges };
}

type GraphSearch = { goal?: string; claim?: string };

const refresh = (e: ServerEvent) => e.type === "graph.changed" || e.type === "chats.changed";

export function GraphPage() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  );
}

function GraphInner() {
  const search = useSearch({ from: "/graph" });
  const navigate = useNavigate({ from: "/graph" });
  const goalId = search.goal ?? null;
  const selected = search.claim ?? null;
  const { data } = useRpc("graph.get", { goalId }, refresh);
  const { data: boot } = useRpc("app.bootstrap", {}, refresh);
  const [query, setQuery] = useState("");
  const flow = useReactFlow();

  const goals = (boot?.chats ?? []).filter((c) => c.kind === "goal" && c.goalId);
  const pos = useMemo(() => (data ? positions(data) : new Map<string, { x: number; y: number }>()), [data]);
  const { nodes, edges } = useMemo(() => (data ? layout(data, pos, query, selected) : { nodes: [], edges: [] }), [data, pos, query, selected]);
  const shown = useMemo(() => nodes.map((n) => ({ ...n, selected: n.id === selected })), [nodes, selected]);

  const small = (data?.nodes.length ?? 0) < 40;
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (nodes.length === 0) return;
    const fit = () => void flow.fitView({ padding: "6%", maxZoom: 1.1, minZoom: small ? 0.55 : 0.05, duration: 200 });
    const t = setTimeout(fit, 60);
    // Refit when the canvas changes size (the claim panel opening, window resizes).
    let pending: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(pending);
      pending = setTimeout(fit, 120);
    });
    if (canvas.current) ro.observe(canvas.current);
    return () => {
      clearTimeout(t);
      clearTimeout(pending);
      ro.disconnect();
    };
    // Refit when the claim panel opens or closes, since it changes the canvas width.
  }, [goalId, data?.nodes.length, flow, nodes.length, Boolean(selected)]);

  const focusFirstMatch = () => {
    const match = nodes.find((n) => !n.data.dim);
    if (match && query.trim()) {
      void flow.setCenter(match.position.x + NODE_W / 2, match.position.y + NODE_H / 2, { zoom: 1.1, duration: 300 });
      void navigate({ search: (s: GraphSearch) => ({ ...s, claim: match.id }) });
    }
  };

  const counts = useMemo(() => {
    const c = { known: 0, unknown: 0, parked: 0, pending: 0 } as Record<ClaimStatus, number>;
    for (const n of data?.nodes ?? []) c[n.status]++;
    return c;
  }, [data]);

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="drag flex h-[52px] shrink-0 items-center gap-3 border-b border-line/70 px-5">
          <h1 className="text-[13.5px] font-medium text-ink">Knowledge graph</h1>
          <select
            value={goalId ?? ""}
            onChange={(e) => void navigate({ search: e.target.value ? { goal: e.target.value } : {} })}
            className="no-drag rounded-md border border-line bg-surface px-2 py-1 text-[12.5px] text-ink-2 outline-none"
          >
            <option value="">Everything</option>
            {goals.map((g) => (
              <option key={g.id} value={g.goalId!}>
                {g.title}
              </option>
            ))}
          </select>
          <div className="no-drag relative ml-auto w-64">
            <Search size={13} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && focusFirstMatch()}
              placeholder="Find an idea…"
              className="w-full rounded-md border border-line bg-surface py-1 pr-7 pl-7 text-[12.5px] outline-none placeholder:text-ink-3 focus:border-line-strong"
            />
            {query && (
              <button type="button" onClick={() => setQuery("")} className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-3 hover:text-ink">
                <X size={12} />
              </button>
            )}
          </div>
        </header>

        <div ref={canvas} className="relative min-h-0 flex-1">
          {data && data.nodes.length === 0 ? (
            <div className="grid h-full place-items-center text-center">
              <div>
                <Network size={22} className="mx-auto text-ink-3" />
                <p className="mt-3 text-[14px] text-ink-2">{goalId ? "This goal has no claims yet." : "Your graph is empty."}</p>
                <p className="mt-1 text-[12.5px] text-ink-3">Start a goal, or import your LearnHarness graph in Settings.</p>
              </div>
            </div>
          ) : (
            <ReactFlow
              nodes={shown}
              edges={edges}
              nodeTypes={nodeTypes}
              fitView
              fitViewOptions={{ padding: "6%", maxZoom: 1.1 }}
              nodesDraggable={false}
              nodesConnectable={false}
              edgesFocusable={false}
              minZoom={0.05}
              maxZoom={2}
              onNodeClick={(_, n) => void navigate({ search: (s: GraphSearch) => ({ ...s, claim: n.id }) })}
              onPaneClick={() => void navigate({ search: (s: GraphSearch) => (s.goal ? { goal: s.goal } : {}) })}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-line-strong)" />
              <Controls showInteractive={false} position="bottom-left" />
            </ReactFlow>
          )}

          {data && data.nodes.length > 0 && (
            <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap gap-1.5">
              {(["known", "unknown", "parked"] as const).map((s) => (
                <span key={s} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/90 px-2.5 py-1 text-[11.5px] text-ink-2 backdrop-blur">
                  <span className={cx("size-2 rounded-full", STATUS_DOT[s])} />
                  {STATUS_LABEL[s]} <span className="text-ink-3 tabular-nums">{counts[s]}</span>
                </span>
              ))}
              {data.truncated && (
                <span className="rounded-full border border-line bg-surface/90 px-2.5 py-1 text-[11.5px] text-ink-3">
                  Showing the {data.nodes.length} most connected of {data.totalClaims}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {selected && <ClaimPanel claimId={selected} onClose={() => void navigate({ search: (s: GraphSearch) => (s.goal ? { goal: s.goal } : {}) })} onSelect={(id) => void navigate({ search: (s: GraphSearch) => ({ ...s, claim: id }) })} />}
    </div>
  );
}
