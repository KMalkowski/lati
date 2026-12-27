import type { ChatView, MilestoneView, Stage, TreeIdea, TreeView } from "@lati/contracts";
import { Check, ChevronRight, Crosshair, Flag, GitBranch, List as ListIcon, Lock, Network, Play, Repeat, RotateCcw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cx } from "../lib/format.ts";
import { rpc } from "../lib/rpc.ts";
import {
  allDropped, defaultMilestone, deriveStates, droppedMilestones, furtherOn, joinNames, keptMilestones,
  lowerFirst, milestoneName, moreToGo, plural, readyNow, restsOn, selectedMilestone, supports, unlocks, type IdeaState,
} from "../lib/tree.ts";
import { focusGraph, focusIdea, fullGraph, ideaLabels, milestoneStatus, topic, type PlanNode } from "../lib/planGraph.ts";
import { PlanCanvas, type Camera } from "./PlanCanvas.tsx";
import { usePhone, useSmallScreen, useTouch } from "../lib/useNarrow.ts";
import { toast } from "../lib/toast.ts";
import { FactList, PracticeFacts } from "./Facts.tsx";
import { progressLabel, restLabel } from "../lib/facts.ts";
import { startBlocked, type TreeActions } from "./TreeActions.tsx";

type Mode = "Focus" | "List" | "Full map" | "Facts";
const modes = [["Focus", GitBranch], ["List", ListIcon], ["Full map", Network]] as const;
const order: IdeaState[] = ["now", "ready", "locked", "aside", "placed", "known"];
const number = (i: number) => String(i + 1).padStart(2, "0");

export function TreePlan(props: {
  view: ChatView;
  tree: TreeView;
  actions: TreeActions;
  selected: string | null;
  initialIdea?: string;
  onSelect: (key: string) => void;
  adding: boolean;
  onAdding: (open: boolean) => void;
  onLesson: () => void;
}) {
  const { view, tree, actions } = props;
  const kept = keptMilestones(tree);
  const dropped = droppedMilestones(tree);
  const m = selectedMilestone(tree, props.selected);
  const key = m?.key ?? "";
  const ideas = tree.branches[key];
  const finished = view.goal?.goal.stage === "done";
  const blocked = startBlocked(view);
  const [picked, setMode] = useState<Mode>("Focus");
  const hasFacts = !!m && m.factSets.some((s) => s.facts.length > 0);
  // A facts-only milestone has no ideas to draw, so its facts are the plan.
  const mode: Mode = picked === "Full map" ? picked : m?.factsOnly && hasFacts ? "Facts" : picked === "Facts" && !hasFacts ? "Focus" : picked;
  const [readyOnly, setReadyOnly] = useState(false);
  const [details, setDetails] = useState<{ branch: string; id: string } | null>(null);
  const [centers, setCenters] = useState(() => new Map<string, string>(props.initialIdea ? [[key, props.initialIdea]] : []));
  const cameras = useRef(new Map<string, Camera>());
  const rail = useRef<HTMLElement>(null);
  const [recenter, setRecenter] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const center = ideas && focusIdea(ideas, centers.get(key));
  const graph = useMemo(() => {
    if (!m || mode === "List" || mode === "Facts") return null;
    if (mode === "Full map") return fullGraph(tree, m, center?.id);
    return ideas && center ? focusGraph(m, ideas, center.id) : null;
  }, [m, mode, ideas, center, tree]);
  const ready = ideas && !finished && m?.step !== "measure" ? readyNow(ideas) : [];
  const sheetBranch = kept.find((x) => x.key === details?.branch);
  const sheetIdeas = sheetBranch && tree.branches[sheetBranch.key];
  const idea = sheetIdeas?.find((i) => i.id === details?.id);
  const cap = tree.capstone;
  const touch = useTouch();
  const phone = usePhone();
  const small = useSmallScreen();

  useEffect(() => {
    rail.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [key, phone, recenter]);
  const close = () => {
    setDetails(null);
    opener.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!idea) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [idea]);

  const changeMode = (next: Mode, filter = false) => {
    setMode(next);
    setReadyOnly(filter);
    setDetails(null);
  };
  const select = (branch: string) => {
    props.onSelect(branch);
    changeMode(mode === "Full map" ? "Full map" : "Focus");
  };
  const focus = (branch: string, id: string) => {
    props.onSelect(branch);
    setCenters((previous) => new Map(previous).set(branch, id));
    changeMode("Focus");
  };
  const findCurrent = () => {
    if (cap?.state === "current") return props.onLesson();
    const current = defaultMilestone(tree);
    if (!current) return;
    props.onSelect(current);
    setCenters((previous) => {
      const next = new Map(previous);
      next.delete(current);
      return next;
    });
    const target = focusIdea(tree.branches[current] ?? []);
    cameras.current.delete(JSON.stringify([current, "Focus", target?.id]));
    setRecenter((n) => n + 1);
    changeMode("Focus");
  };
  const inspect = (branch: string, id: string) => {
    opener.current = document.activeElement as HTMLElement | null;
    setDetails({ branch, id });
  };
  const openNode = (node: PlanNode) => {
    if (node.facts) {
      changeMode("Facts");
    } else if (node.final) {
      rail.current?.querySelector<HTMLElement>("[data-final]")?.focus();
    } else if (node.milestone && mode === "Full map") {
      props.onSelect(node.branch);
      changeMode("Focus");
    } else if (mode === "Focus" && node.id !== center?.id && !node.milestone) {
      focus(node.branch, node.id);
    } else {
      inspect(node.branch, node.id);
    }
  };

  const address = JSON.stringify([key, mode, mode === "Focus" ? center?.id : null]);
  const toolbar = <div className="plan-modes" role="group" aria-label="Plan view">
    {modes.map(([name, Icon]) => (
      <button key={name} type="button" aria-pressed={mode === name}
        disabled={(name === "List" && !ideas?.length) || (name !== "Full map" && !!m?.factsOnly)} title={name === "List" && !ideas?.length ? "Ideas appear when this milestone starts" : undefined}
        onClick={() => changeMode(name)}>
        <Icon size={16} />{name}
      </button>
    ))}
    {hasFacts && <button type="button" aria-pressed={mode === "Facts"} onClick={() => changeMode("Facts")}>
      <Repeat size={16} />Facts
    </button>}
    <button type="button" aria-pressed={readyOnly} disabled={!ready.length && !readyOnly}
      onClick={() => changeMode("List", !readyOnly)} className="plan-ready">
      Ready now <span className="tabular-nums">{ready.length}</span>
    </button>
  </div>;

  const startFinal = cap?.state === "open" && !finished && <button type="button" disabled={!!blocked || actions.busy !== null} onClick={() => void actions.startCapstone()}
    className="tap rounded-lg bg-accent px-3 py-2 font-medium text-accent-ink disabled:opacity-60">Start the final task</button>;
  // A milestone with no ideas yet keeps its action beside what it covers, except on a small screen: there it's always in the bar.
  const nextAction = !m || finished || !(ideas?.length || hasFacts || small) ? null
    : m.state === "stuck" ? <StuckActions milestone={m} actions={actions} blocked={blocked} />
    : m.state === "covered" ? (m.facts?.due ? <StartButton label={`Recall ${plural(m.facts.due, "fact")}`} milestone={m} actions={actions} blocked={blocked} current={null} /> : null)
    : m.state === "ready" ? <StartAction started={!!ideas?.length || hasFacts} tree={tree} milestone={m} actions={actions} blocked={blocked} /> : null;
  // Beside another action on a small screen, the icon is enough.
  const find = <button type="button" className="plan-find" onClick={findCurrent}>
    <Crosshair size={16} /> <span className={cx(small && (nextAction || startFinal) && "sr-only")}>Find current</span>
  </button>;
  const backToLesson = m?.state === "current" && <button className="tap ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent px-3.5 py-2 font-medium text-accent-ink" onClick={props.onLesson}>
    Back to lesson <ChevronRight size={15} />
  </button>;

  return (
    <div data-small={small || undefined} className="plan-shell relative flex min-h-0 flex-1">
      <nav ref={rail} aria-label="Milestones" className="plan-rail">
        <div className="flex items-center justify-between px-3 pt-1 pb-4 text-sm">
          <h2 className="font-semibold">Milestones</h2>
          <span className="text-[13px] text-ink-2 tabular-nums">{tree.reached} of {tree.kept}</span>
        </div>
        {kept.map((item, index) => {
          const waits = item.waitsOn.map((id) => kept.findIndex((k) => k.key === id)).filter((i) => i >= 0);
          return <button key={item.key} type="button" aria-current={item.key === key ? "step" : undefined}
            title={item.canDo} onClick={() => select(item.key)} className="plan-step">
            <span className="plan-number" style={{ "--stage": topic(item.order) } as React.CSSProperties}>{number(index)}</span>
            <span>
              <span className="block leading-snug max-md:line-clamp-2">{item.name}</span>
              <span className={cx("mt-1 flex items-center gap-1 text-[13px] font-normal text-ink-2", item.state === "current" && "font-medium text-accent")}>
                {item.state === "reached" ? <Check size={14} /> : item.state === "waiting" ? <Lock size={12} /> : null}
                {waits.length ? "Needs " + waits.map(number).join(" + ") : milestoneStatus(item)}
                {(item.state === "current" || small) && item.ideas > 0 && ` · ${item.known} of ${item.ideas}`}
                {item.factsOnly && item.facts && ` · ${item.facts.held} of ${item.facts.total}`}
              </span>
            </span>
          </button>;
        })}
        {dropped.length > 0 && <details className="mx-3 my-4 text-[13px] text-ink-2">
          <summary className="cursor-pointer">Dropped · {dropped.length}</summary>
          {dropped.map((item) => <p key={item.key} className="mt-2">{item.name}</p>)}
        </details>}
        {cap && <section data-final tabIndex={-1} className="mx-2 mt-4 rounded-lg border-t border-line px-1 pt-4 pb-3">
          <h3 className="flex items-center gap-2 text-[13px] font-medium text-ink-2"><Flag size={14} /> Final task</h3>
          <p title={cap.canDo} className="my-1.5 text-[15px] leading-snug font-medium">{cap.name}</p>
          <p className="text-[13px] text-ink-2">{cap.state === "reached" ? "Passed" : cap.state === "unreached" ? "Not taken" : cap.state === "current" ? "In progress" : cap.state === "open" ? "All milestones reached" : "Opens after all milestones"}</p>
          {/* On a small screen it's in the bar below the plan, always in view. */}
          {startFinal && !small && <>
            <div className="mt-3">{startFinal}</div>
            {blocked && <p className="mt-2 text-[13px] text-ink-2">{blocked}</p>}
          </>}
        </section>}
      </nav>
      <section className="relative flex min-h-0 min-w-0 flex-1 flex-col max-md:static" aria-label="Milestone plan">
        {props.adding && <AddMilestones actions={actions} onClose={() => props.onAdding(false)} />}
        {!m ? <p className="m-auto text-base text-ink-2">{allDropped(finished)}</p> : <>
          {/* On a small screen the milestones already show the name and progress. */}
          {small ? <h2 className="sr-only">{m.name}</h2> : <div className="plan-heading">
            <div className="min-w-0">
              <p className="mb-1.5 flex items-center gap-2 text-[13px] text-ink-2">
                <i className="size-2.5 rounded-full" style={{ background: topic(m.order) }} />
                Milestone {kept.findIndex((x) => x.key === key) + 1} of {kept.length}
                <span>·</span> {m.ideas ? `${m.known} of ${plural(m.ideas, "idea")} covered` : milestoneStatus(m)}
                {m.facts && <><span>·</span> {progressLabel(m.facts)}</>}
              </p>
              <h2 title={m.name} className="line-clamp-2 font-reading text-[28px] leading-[1.08] tracking-tight">{m.name}</h2>
            </div>
            {find}
          </div>}
          {graph ? (
            <PlanCanvas key={address + recenter} address={address} cameras={cameras.current} graph={graph}
              full={mode === "Full map"} selected={idea?.id} onOpen={openNode} toolbar={toolbar} floating={small} />
          ) : <>
            <div className="plan-toolbar">{toolbar}</div>
            {mode === "Facts" ? <MilestoneFacts milestone={m} /> : ideas?.length ? <IdeaList key={key + readyOnly} ideas={ideas} readyOnly={readyOnly} onOpen={(id) => inspect(key, id)} onFocus={(id) => focus(key, id)} />
              : <MilestoneInfo tree={tree} milestone={m} actions={actions} blocked={blocked} finished={finished} onSelect={select} actionBelow={small} />}
          </>}
          <div className="plan-footer">
            {small && find}
            {small && startFinal ? <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1">{blocked && <span>{blocked}.</span>}{startFinal}</div>
              : nextAction ?? (!small && <span className="min-w-0 truncate">{mode === "Full map" ? (touch ? "Drag to pan. Pinch to zoom." : "Drag to pan. Hover to trace connections.") :
                mode === "Facts" ? "Select a fact for its history." :
                mode === "List" && ideas?.length ? "Select an idea for details." :
                center ? "Select the center for details." : "Ideas are mapped when this milestone starts."}</span>)}
            {backToLesson}
          </div>
        </>}
        {idea && phone && <div aria-hidden onClick={close} className="absolute inset-0 z-20 bg-black/25 dark:bg-black/45" />}
        {idea && sheetBranch && sheetIdeas && <IdeaSheet key={idea.id} goalId={view.goal?.goal.id ?? ""} stage={view.goal?.goal.stage ?? null}
          tree={tree} milestone={sheetBranch} ideas={sheetIdeas} idea={idea}
          onIdea={(id) => setDetails({ branch: sheetBranch.key, id })} onMilestone={select} onClose={close}
          onFocus={() => focus(sheetBranch.key, idea.id)} />}
      </section>
    </div>
  );
}

function IdeaList({ ideas, readyOnly, onOpen, onFocus }: {
  ideas: TreeIdea[]; readyOnly: boolean; onOpen: (id: string) => void; onFocus: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const states = useMemo(() => deriveStates(ideas), [ideas]);
  const match = query.trim().toLowerCase();
  const shown = ideas.filter((i) => !i.milestone && (!readyOnly || states.get(i.id) === "ready") &&
    (i.name.toLowerCase().includes(match) || i.statement.toLowerCase().includes(match)));
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 pb-8 max-md:px-4">
      <div className="mx-auto max-w-[780px]">
        <label className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-canvas py-4 text-ink-2">
          <Search size={18} />
          <input type="search" aria-label="Search ideas" value={query} onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 rounded-md bg-transparent p-1 text-[15px] text-ink" placeholder="Search ideas…" />
          <span className="text-[13px]">{plural(shown.length, "idea")}</span>
        </label>
        {shown.length === 0 && <p className="mt-8 text-ink-2">{match ? "No ideas match that search." : "No ideas in this group yet."}</p>}
        {order.map((status) => {
          const rows = shown.filter((i) => states.get(i.id) === status);
          if (!rows.length) return null;
          return <section key={status} className="mt-6">
            <h3 className="mb-1.5 text-sm font-medium text-ink-2">{ideaLabels[status]} · {rows.length}</h3>
            {rows.map((i) => <div key={i.id} className="flex items-center gap-4 border-b border-line/80 hover:bg-raised">
              <button type="button" className="min-w-0 flex-1 px-2 py-3.5 text-left text-[16px] font-medium" onClick={() => onOpen(i.id)}>
                {i.name}
                {i.statement && <span className="mt-1 line-clamp-2 text-[14px] font-normal text-ink-2">{i.statement}</span>}
              </button>
              <button type="button" title={`Focus on ${i.name}`} onClick={() => onFocus(i.id)} className="tap inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 max-md:px-2 text-[13px] font-medium text-accent hover:bg-accent-soft"><Crosshair size={15} /> Focus</button>
            </div>)}
          </section>;
        })}
      </div>
    </div>
  );
}

function MilestoneFacts({ milestone: m }: { milestone: MilestoneView }) {
  const rest = m.facts && restLabel(m.facts);
  return (
    <div className="min-h-0 flex-1 overflow-auto px-6 py-6 max-md:px-4">
      <div className="mx-auto max-w-[680px]">
        {m.facts && <p className="text-[14px] text-ink-2">{progressLabel(m.facts)}{rest && ` · ${rest}`}</p>}
        {m.factSets.filter((s) => s.facts.length > 0).map((s) => (
          <section key={s.id} className="mt-5">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 font-reading text-[22px] leading-tight tracking-tight">{s.name}</h3>
              <PracticeFacts factIds={s.facts.map((f) => f.id)} title={s.name} label="Practice" secondary />
            </div>
            <p className="mb-1 text-[13px] text-ink-2">{plural(s.facts.length, "fact")}{s.both && ", asked both ways"}{s.source && ` · ${s.source}`}</p>
            <FactList facts={s.facts} inline />
          </section>
        ))}
      </div>
    </div>
  );
}

function AddMilestones({ actions, onClose }: { actions: TreeActions; onClose: () => void }) {
  const [text, setText] = useState("");
  const busy = actions.busy === "add";
  return (
    <form
      className="mx-4 mt-1 mb-1 flex shrink-0 items-center gap-2 rounded-xl border border-line bg-surface p-2 pl-3 shadow-sm max-md:mx-2 max-md:flex-wrap"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text.trim();
        if (!t) return;
        void actions.addMilestones(t).then((ok) => ok && onClose());
      }}
    >
      <label htmlFor="add-milestones" className="shrink-0 text-[12px] font-medium text-ink-2 max-md:flex-1 max-md:text-[14px]">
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
        className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-[13px] text-ink outline-none placeholder:text-ink-3 focus:border-line-strong max-md:order-last max-md:basis-full max-md:py-2 tap"
      />
      <button type="submit" disabled={!text.trim() || busy} className="tap rounded-lg bg-accent px-3 py-1 text-[14px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60">
        {busy ? "Adding…" : "Add"}
      </button>
      <button type="button" onClick={onClose} className="grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink pointer-coarse:size-11" aria-label="Cancel">
        <X size={14} />
      </button>
    </form>
  );
}

// ─── Panels ──────────────────────────────────────────────────────────────────

/** A milestone that hasn't started: what it covers, and Start (or what it waits on). */
function MilestoneInfo({ tree, milestone: m, actions, blocked, finished, onSelect, actionBelow }: { actionBelow: boolean; tree: TreeView; milestone: MilestoneView; actions: TreeActions; blocked: string | null; finished: boolean; onSelect: (key: string) => void }) {
  const waits = m.waitsOn.map((k) => milestoneName(tree, k));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 max-md:px-4 max-md:py-5">
      <div className="mx-auto max-w-[650px]">
        <h3 className="font-reading text-[24px] tracking-tight">What you’ll learn</h3>
        {m.canDo && <p className="mt-2 text-[16px] leading-relaxed">You’ll {lowerFirst(m.canDo)}</p>}
        {m.preview.length > 0 && <ul className="mt-4 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-ink-2 marker:text-accent">
          {m.preview.map((p) => <li key={p}>{p}</li>)}
        </ul>}
        {m.factsPlanned && <p className="mt-4 text-[15px] leading-relaxed text-ink-2">You’ll recall these from memory: {m.factsPlanned}.</p>}
        {m.after.length > 0 && <>
          <h3 className="mt-7 mb-2 text-sm font-medium text-ink-2">Builds on</h3>
          {m.after.map((key) => <button key={key} type="button" className="mb-2 flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-left text-[15px] hover:border-accent" onClick={() => onSelect(key)}>
            {m.waitsOn.includes(key) ? <Lock size={16} /> : <Check size={16} className="text-known" />}
            {milestoneName(tree, key)} <ChevronRight className="ml-auto" size={16} />
          </button>)}
        </>}
      {finished ? (
        <p className="mt-3 text-[14px] text-ink-2">This goal is wrapped up. Keep going (in ⋯) to start it.</p>
      ) : m.state === "current" ? (
        <p className="mt-3 text-[14px] text-ink-2">{m.factsOnly ? "The tutor is collecting its facts now." : "The tutor is drafting its ideas now."}</p>
      ) : actionBelow && (m.state === "stuck" || m.state === "ready") ? null : m.state === "stuck" ? (
        <div className="mt-3">
          <StuckActions milestone={m} actions={actions} blocked={blocked} />
        </div>
      ) : m.state === "waiting" ? (
        <p className="mt-3 flex items-start gap-2 text-[14px] text-ink-2">
          <Lock size={13} className="mt-1 shrink-0" /> Starts once {joinNames(waits)} {waits.length === 1 ? "is" : "are"} reached.
        </p>
      ) : (
        <div className="mt-3">
          <StartAction started={false} tree={tree} milestone={m} actions={actions} blocked={blocked} />
        </div>
      )}
      </div>
    </div>
  );
}

/** Start a milestone, or pick up one started before and paused (its branch is kept) where it was. */
function StartAction({ started, tree, milestone: m, actions, blocked }: { started: boolean; tree: TreeView; milestone: MilestoneView; actions: TreeActions; blocked: string | null }) {
  const current = keptMilestones(tree).find((x) => x.state === "current" && x.key !== m.key);
  return <StartButton label={started ? "Continue this milestone" : "Start this milestone"} milestone={m} actions={actions} blocked={blocked} current={current ?? null} />;
}

/** Start (or continue) a milestone, with why it can't right now, or what pauses if it does. */
function StartButton({ label, milestone: m, actions, blocked, current }: { label: string; milestone: MilestoneView; actions: TreeActions; blocked: string | null; current: MilestoneView | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <button
        type="button"
        disabled={!!blocked || actions.busy !== null}
        onClick={() => void actions.startMilestone(m.key)}
        className="tap inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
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
        className="tap inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-0.5 font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
      >
        <RotateCcw size={11} /> Try again
      </button>
      <button type="button" onClick={() => actions.askDrop(milestone.key)} className="tap rounded-md border border-line bg-surface px-2.5 py-0.5 text-ink transition hover:border-line-strong">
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
  onFocus: () => void;
  onIdea: (id: string) => void;
  onMilestone: (key: string) => void;
  onClose: () => void;
}) {
  const { tree, milestone: m, ideas, idea } = props;
  const phone = usePhone();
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
  const parent = idea.backgroundFor ? ideas.find((i) => i.id === idea.backgroundFor) : undefined;
  // The server changes nothing in a tree goal's plan while a milestone's questions are asked (the goal is at
  // "measure"), or once the goal is done: no actions then, not even Undo or Bring back.
  const frozen = props.stage === "measure" || props.stage === "done";

  const button = "tap rounded-lg border border-line bg-surface px-3 py-1.5 text-[14px] text-ink transition hover:border-line-strong disabled:opacity-60";
  const primary = "tap rounded-lg bg-accent px-3 py-1.5 text-[14px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60";

  return (
    <section
      role={phone ? "dialog" : undefined}
      aria-modal={phone || undefined}
      aria-label={`${idea.name}, details`}
      data-plan-details
      className="absolute inset-y-0 right-0 z-20 flex w-[360px] max-w-full flex-col border-l border-line bg-surface shadow-2xl"
    >
      <div className="flex items-start gap-2 px-[18px] pt-[18px]">
        <p className="min-w-0 flex-1 text-[12px] font-medium tracking-[0.06em] text-ink-2 uppercase">
          {idea.milestone ? `Milestone · ${m.state === "reached" ? "reached" : "its check"}` : `${m.name} · ${ideaLabels[state]}`}
        </p>
        <button type="button" onClick={props.onClose} className="-mt-1 -mr-1 grid size-6 shrink-0 place-items-center pointer-coarse:-mt-3 pointer-coarse:-mr-2.5 pointer-coarse:size-11 rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink" aria-label="Close (Escape)" title="Close (Esc)">
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px]">
        <h3 ref={heading} tabIndex={-1} className="mt-3 font-reading text-[24px] leading-tight tracking-tight text-ink outline-none">
          {idea.name}
        </h3>
        {idea.statement ? (
          <p className="selectable mt-1 text-[15px] leading-relaxed text-ink-2">{idea.statement}</p>
        ) : (
          <p className="mt-1 text-[13px] text-ink-2 italic">Hidden until the questions are done</p>
        )}
        {parent && (
          <p className="mt-2 text-[14px] text-ink-2">
            Added as background for{" "}
            <button type="button" className="font-medium text-accent hover:underline" onClick={() => props.onIdea(parent.id)}>{parent.name}</button>
          </p>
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
        <button type="button" onClick={props.onFocus} className="tap mt-3 flex items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-sm font-medium text-accent hover:underline">
          <Crosshair size={16} /> Focus on this idea
        </button>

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
                  <li className="border-b border-line py-[5px] text-[14px] text-ink-2">Nothing new yet{further.length ? ": see Further on" : ""}</li>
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

        <FactsUsed milestone={m} ideaId={idea.id} />
        {!idea.milestone && !frozen && (
          <div className="plan-actions mt-3.5 flex flex-wrap gap-1.5">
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
    </section>
  );
}

function FactsUsed({ milestone, ideaId }: { milestone: MilestoneView; ideaId: string }) {
  const facts = milestone.factSets.flatMap((s) => s.facts).filter((f) => f.claimIds.includes(ideaId));
  if (facts.length === 0) return null;
  return (
    <div className="mt-4">
      <p className="text-[12px] font-medium tracking-[0.06em] text-ink-2 uppercase">Facts used here</p>
      <FactList facts={facts} inline />
    </div>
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
      <p className="text-[12px] font-medium tracking-[0.06em] text-ink-2 uppercase">{title}</p>
      <p className="mt-1 text-[14px] text-ink">{children}</p>
    </div>
  );
}

function List({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-4">
      <p className="text-[12px] font-medium tracking-[0.06em] text-ink-2 uppercase">{title}</p>
      <ul className="mt-1">{children}</ul>
    </div>
  );
}

function Row({ label, sub, accent, ok, onClick }: { label: string; sub?: string | undefined; accent?: boolean; ok?: boolean; onClick?: () => void }) {
  const body = (
    <>
      <span className="block text-[14px] text-ink">{label}</span>
      {sub && <span className={cx("block text-[13px]", accent ? "text-accent" : ok ? "text-known" : "text-ink-2")}>{sub}</span>}
    </>
  );
  return (
    <li className="border-b border-line">
      {onClick ? (
        <button type="button" onClick={onClick} className="tap -mx-1.5 block w-[calc(100%+12px)] rounded-md px-1.5 py-[5px] text-left transition hover:bg-raised">
          {body}
        </button>
      ) : (
        <div className="py-[5px]">{body}</div>
      )}
    </li>
  );
}
