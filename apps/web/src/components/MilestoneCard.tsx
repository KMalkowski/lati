import type { GoalView, MessagePart, MilestoneView, TreeView } from "@lati/contracts";
import { AlertTriangle, Check, Lock, Map as MapIcon, PauseCircle, Play, RotateCcw } from "lucide-react";
import { Fragment } from "react";
import { cx } from "../lib/format.ts";
import { joinNames, keptMilestones, lowerFirst, nextUp, plural, unlockedBy, type NextUp } from "../lib/tree.ts";
import type { TreeActions } from "./TreeActions.tsx";

const PRIMARY = "inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60";
const SECONDARY = "inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-[13px] text-ink transition hover:border-line-strong disabled:opacity-60";

/**
 * A milestone reached, or stuck, drawn from the live goal: what you can do now, what it unlocks and where every
 * milestone stands, with the next step. Once the goal has moved on, it shrinks to a quiet line.
 */
export function MilestoneCard(props: {
  part: Extract<MessagePart, { type: "milestone" }>;
  goal: GoalView | null;
  /** The chat's latest milestone card: only it can still offer the next step. */
  latest: boolean;
  actions: TreeActions;
  blocked: string | null;
  onOpenPlan: () => void;
}) {
  const { part, goal, actions } = props;
  const tree = goal?.tree ?? null;
  const m = tree?.milestones.find((x) => x.key === part.key) ?? null;
  if (!tree || !m) return <Quiet tone={part.event}>{part.event === "reached" ? "Milestone reached" : "A milestone got stuck"}</Quiet>;
  const finished = goal?.goal.stage === "done";
  const live = props.latest && tree.paused && !finished && m.state === (part.event === "reached" ? "reached" : "stuck");

  if (part.event === "stuck") {
    if (!live) {
      const since = m.state === "dropped" ? "dropped since" : m.state === "reached" ? "reached since" : m.state === "current" ? "tried again" : null;
      return <Quiet tone="stuck">{m.name} got stuck{since && <span className="text-ink-3"> · {since}</span>}</Quiet>;
    }
    return (
      <section className="rise rounded-xl border border-parked/35 bg-parked-soft/50 p-4">
        <p className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-parked uppercase">
          <AlertTriangle size={12} /> Stuck · {m.name}
        </p>
        <h3 className="mt-1 text-[16px] font-semibold text-ink">{m.name} is stuck</h3>
        <p className="mt-1 text-[13px] text-ink-2">The last few checks didn't land, even after the ideas under it. Try it again with a fresh start, or drop it from this goal.</p>
        <MilestoneStrip tree={tree} highlight={m.key} className="mt-3" />
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button type="button" className={PRIMARY} disabled={!!props.blocked || actions.busy !== null} title={props.blocked ?? undefined} onClick={() => void actions.retry(m.key)}>
            <RotateCcw size={12} /> Try again
          </button>
          <button type="button" className={SECONDARY} onClick={() => actions.askDrop(m.key)}>
            Drop it
          </button>
          <button type="button" className="ml-1 inline-flex items-center gap-1.5 text-[12.5px] text-ink-2 transition hover:text-ink" onClick={props.onOpenPlan}>
            <MapIcon size={13} /> Open the plan
          </button>
        </div>
      </section>
    );
  }

  if (!live) {
    return (
      <Quiet tone="reached">
        Reached: {m.name}
        {m.canDo && <span className="text-ink-3"> · you can now {lowerFirst(m.canDo).replace(/\.$/, "")}</span>}
      </Quiet>
    );
  }

  const next = nextUp(tree);
  const unlocked = unlockedBy(tree, m.key);
  const alsoReady = keptMilestones(tree).filter((x) => x.state === "ready" && !unlocked.includes(x));
  return (
    <section className="rise rounded-xl border border-known/35 bg-known-soft/50 p-4">
      <p className="text-[11px] font-medium tracking-wide text-known uppercase">Milestone reached · {m.name}</p>
      <h3 className="mt-1 text-[16px] leading-snug font-semibold text-ink">You can now {lowerFirst(m.canDo).replace(/\.$/, "")}</h3>
      <p className="mt-1 text-[13px] text-ink-2">
        Shown in writing{m.ideas > 0 ? `, with ${plural(m.ideas, "idea")} under it` : ""}. {tree.reached} of {plural(tree.kept, "milestone")} reached.
      </p>
      <Unlocks tree={tree} reached={m} unlocked={unlocked} alsoReady={alsoReady} />
      <MilestoneStrip tree={tree} highlight={next?.kind === "milestone" ? next.milestone.key : null} className="mt-3" />
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <NextButton next={next} actions={actions} blocked={props.blocked} />
        <button type="button" className={SECONDARY} onClick={props.onOpenPlan}>
          Open the plan
        </button>
      </div>
    </section>
  );
}

function Unlocks({ tree, reached, unlocked, alsoReady }: { tree: TreeView; reached: MilestoneView; unlocked: MilestoneView[]; alsoReady: MilestoneView[] }) {
  const open = tree.capstone?.state === "open";
  if (!unlocked.length && !alsoReady.length && !open) return null;
  const names = (ms: MilestoneView[]) => joinNames(ms.map((x) => x.name));
  // What each unlocked one also waited on (now reached), said once.
  const others = [...new Set(unlocked.flatMap((u) => u.after.filter((a) => a !== reached.key)))].map((k) => tree.milestones.find((x) => x.key === k)?.name ?? k);
  return (
    <div className="mt-3.5">
      <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">This unlocks</p>
      <p className="mt-1 text-[13.5px] text-ink">
        {open ? (
          <>
            <span className="font-semibold">The final task</span>
            <span className="text-ink-2"> · every milestone is reached, so it's open.</span>
          </>
        ) : unlocked.length ? (
          <>
            <span className="font-semibold">{names(unlocked)}</span>
            <span className="text-ink-2">
              {others.length > 0 && ` · ${unlocked.length === 1 ? "it" : "they"} also needed ${joinNames(others)}, which you've reached.`}
              {alsoReady.length > 0 && ` ${names(alsoReady)} can start too.`}
            </span>
          </>
        ) : (
          <span className="text-ink-2">Nothing new waited on it. {names(alsoReady)} can start.</span>
        )}
      </p>
    </div>
  );
}

function NextButton({ next, actions, blocked }: { next: NextUp; actions: TreeActions; blocked: string | null }) {
  if (!next) {
    return (
      <button type="button" className={PRIMARY} onClick={actions.askWrapUp}>
        Wrap up here
      </button>
    );
  }
  const busy = actions.busy !== null;
  return next.kind === "capstone" ? (
    <button type="button" className={PRIMARY} disabled={!!blocked || busy} title={blocked ?? undefined} onClick={() => void actions.startCapstone()}>
      <Play size={11} fill="currentColor" /> Start the final task
    </button>
  ) : (
    <button type="button" className={PRIMARY} disabled={!!blocked || busy} title={blocked ?? undefined} onClick={() => void actions.startMilestone(next.milestone.key)}>
      Start {next.milestone.name}
    </button>
  );
}

/** Every kept milestone's state in one line of chips, in order. */
export function MilestoneStrip({ tree, highlight, className }: { tree: TreeView; highlight?: string | null; className?: string }) {
  const kept = keptMilestones(tree);
  return (
    <ol className={cx("flex flex-wrap items-center gap-x-1.5 gap-y-2", className)} aria-label="Milestones">
      {kept.map((m, i) => (
        <Fragment key={m.key}>
          {i > 0 && (
            <span className="text-[11px] text-ink-3" aria-hidden>
              ·
            </span>
          )}
          <li
            className={cx(
              "inline-flex items-center gap-1 rounded-full border-[1.5px] bg-surface px-2.5 py-0.5 text-[12px]",
              m.state === "reached"
                ? "border-known bg-known-soft text-ink"
                : m.key === highlight
                  ? "border-accent font-semibold text-ink"
                  : m.state === "current"
                    ? "border-accent text-ink"
                    : m.state === "stuck"
                      ? "border-parked bg-parked-soft text-ink"
                      : m.state === "waiting"
                        ? "border-dashed border-line-strong text-ink-2"
                        : "border-line-strong text-ink-2",
            )}
            title={m.state === "waiting" ? `Needs ${joinNames(m.waitsOn.map((k) => tree.milestones.find((x) => x.key === k)?.name ?? k))}` : undefined}
          >
            {m.state === "reached" && <Check size={11} strokeWidth={2.6} className="text-known" />}
            {m.state === "waiting" && <Lock size={10} className="text-ink-3" />}
            {m.name}
            {m.key !== highlight && m.state === "ready" && <span className="text-ink-3"> · can start</span>}
            {m.state === "current" && <span className="text-ink-3"> · now</span>}
            {m.state === "stuck" && <span className="text-parked"> · stuck</span>}
          </li>
        </Fragment>
      ))}
    </ol>
  );
}

function Quiet({ tone, children }: { tone: "reached" | "stuck"; children: React.ReactNode }) {
  return (
    <p className="flex items-center gap-1.5 text-[12.5px] text-ink-2">
      {tone === "reached" ? <Check size={13} strokeWidth={2.6} className="shrink-0 text-known" /> : <AlertTriangle size={12} className="shrink-0 text-parked" />}
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * Above the chat box while a tree goal is paused (nothing runs until the learner picks): the next step, or a stuck
 * milestone's two ways on.
 */
export function PausedBar({ tree, actions, blocked, onOpenPlan }: { tree: TreeView; actions: TreeActions; blocked: string | null; onOpenPlan: () => void }) {
  const stuck = keptMilestones(tree).find((m) => m.state === "stuck");
  const next = nextUp(tree);
  const busy = actions.busy !== null;
  const link = "rounded-md px-2 py-0.5 font-medium text-ink transition hover:bg-ink/5 disabled:opacity-60";
  const dot = (
    <span className="text-ink-3" aria-hidden>
      ·
    </span>
  );
  return (
    <div role="status" className="mb-2 flex flex-wrap items-center gap-x-1 gap-y-1 rounded-lg border border-line bg-surface px-3 py-1.5 text-[12.5px] text-ink-2">
      {stuck ? (
        <>
          <AlertTriangle size={13} className="mr-1 text-parked" />
          <span className="mr-1">
            <span className="font-medium text-ink">Stuck</span> · {stuck.name}
          </span>
          {dot}
          <button type="button" className={cx(link, "text-accent")} disabled={!!blocked || busy} title={blocked ?? undefined} onClick={() => void actions.retry(stuck.key)}>
            Try again
          </button>
          {dot}
          <button type="button" className={link} onClick={() => actions.askDrop(stuck.key)}>
            Drop
          </button>
        </>
      ) : (
        <>
          <PauseCircle size={13} className="mr-1 text-ink-3" />
          <span className="mr-1 font-medium text-ink">Paused</span>
          {dot}
          {next ? (
            <button
              type="button"
              className={cx(link, "text-accent")}
              disabled={!!blocked || busy}
              title={blocked ?? undefined}
              onClick={() => void (next.kind === "capstone" ? actions.startCapstone() : actions.startMilestone(next.milestone.key))}
            >
              {next.kind === "capstone" ? "Start the final task" : `Start ${next.milestone.name}`}
            </button>
          ) : (
            <button type="button" className={cx(link, "text-accent")} onClick={actions.askWrapUp}>
              Wrap up here
            </button>
          )}
        </>
      )}
      {dot}
      <button type="button" className={link} onClick={onOpenPlan}>
        Open the plan
      </button>
    </div>
  );
}
