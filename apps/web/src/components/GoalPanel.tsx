import type { GoalView, MilestoneView, TreeView } from "@lati/contracts";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, Check, Circle, CircleDot, Dumbbell, Flag, Lock, Network, X } from "lucide-react";
import { cx } from "../lib/format.ts";
import { allDropped, keptMilestones, milestoneName, plural } from "../lib/tree.ts";
import { progressLabel } from "../lib/facts.ts";
import { usePractice } from "../lib/practice.ts";

function PanelShell({ overlay, onClose, children }: { overlay: boolean; onClose?: (() => void) | undefined; children: React.ReactNode }) {
  return (
    <aside className={cx("flex w-[320px] shrink-0 flex-col border-l border-line max-md:w-[min(320px,90vw)]", overlay ? "absolute inset-y-0 right-0 z-20 bg-surface shadow-2xl" : "bg-surface/40")}>
      <div className="drag flex h-[52px] shrink-0 items-center justify-end px-3">
        {onClose && (
          <button type="button" onClick={onClose} className="no-drag tap grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink" title="Hide plan" aria-label="Hide plan">
            <X size={15} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">{children}</div>
    </aside>
  );
}

export function GoalPanel({ view, overlay, onClose, onOpenPlan }: { view: GoalView; overlay: boolean; onClose?: (() => void) | undefined; onOpenPlan?: ((key: string | null) => void) | undefined }) {
  const { goal, tree } = view;
  if (!tree) {
    const { outline } = goal;
    return (
      <PanelShell overlay={overlay} onClose={onClose}>
        <p className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">{outline ? "Shaping" : "Not outlined yet"}</p>
        <p className="mt-1.5 text-[15px] font-semibold text-ink">{view.name}</p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">
          {outline
            ? `${plural(outline.milestones.filter((m) => !m.dropped).length, "milestone")} so far. ${outline.question ? "Answer the tutor's question or say what to change in the chat" : "Say what to change in the chat"}, untick what you don't want, then Start. `
            : "No milestones yet. They show in the chat once the tutor has outlined this goal. "}
          Nothing is learned until you start.
        </p>
      </PanelShell>
    );
  }
  const kept = keptMilestones(tree);
  const finished = goal.stage === "done";
  return (
    <PanelShell overlay={overlay} onClose={onClose}>
      <p className="text-[11px] font-medium tracking-wide text-ink-3 uppercase">{view.name}</p>
      {kept.length === 0 ? (
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{allDropped(finished)}</p>
      ) : (
        <>
      <p className="mt-1.5 text-[22px] leading-none font-semibold text-ink tabular-nums">
        {tree.reached} <span className="text-[13px] font-normal text-ink-2">of {plural(tree.kept, "milestone")} reached</span>
      </p>
      <div className="mt-2.5 flex gap-[3px]" aria-hidden>
        {kept.map((m) => (
          <span key={m.key} className={cx("h-1 flex-1 rounded-full", m.state === "reached" ? "bg-known" : m.state === "current" ? "bg-accent" : m.state === "stuck" ? "bg-parked" : "bg-line-strong/70")} />
        ))}
      </div>
      {tree.paused && !finished && <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">Paused: nothing runs until you start the next step.</p>}

      <ol className="mt-5 space-y-1" aria-label="Milestones">
        {kept.map((m) => (
          <MilestoneRow key={m.key} tree={tree} m={m} finished={finished} onOpen={onOpenPlan ? () => onOpenPlan(m.key) : undefined} />
        ))}
        {tree.capstone && (
          <li className="mt-2 rounded-lg border border-line bg-surface px-3 py-2">
            <div className="flex items-start gap-2.5">
              <span className={cx("mt-0.5 shrink-0", tree.capstone.state === "reached" ? "text-known" : tree.capstone.state === "locked" ? "text-ink-3" : "text-accent")}>
                {tree.capstone.state === "reached" ? <Check size={15} /> : <Flag size={15} />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink">{tree.capstone.name}</p>
                <p className="mt-0.5 text-[12px] text-ink-2">
                  {tree.capstone.state === "reached"
                    ? "The final task, passed"
                    : tree.capstone.state === "unreached"
                      ? "The final task · not taken"
                      : tree.capstone.state === "current"
                        ? "The final task · now"
                      : tree.capstone.state === "open"
                        ? "The final task is open"
                        : `The final task · opens when all ${plural(tree.kept, "milestone")} are reached`}
                </p>
              </div>
            </div>
          </li>
        )}
      </ol>
        </>
      )}
      {finished && (view.practicable > 0 || view.factIds.length > 0) && <PracticeGoal goalTitle={view.name} claimIds={view.claimIds} factIds={view.factIds} />}
      {view.claimIds.length > 0 && (
        <Link to="/graph" search={{ goal: goal.id }} className="mt-6 inline-flex items-center gap-1.5 text-[12.5px] text-ink-2 transition hover:text-ink">
          <Network size={13} /> See this goal in the graph
        </Link>
      )}
    </PanelShell>
  );
}

function MilestoneRow({ tree, m, finished, onOpen }: { tree: TreeView; m: MilestoneView; finished: boolean; onOpen?: (() => void) | undefined }) {
  const Icon = m.state === "reached" ? Check : m.state === "current" ? CircleDot : m.state === "stuck" ? AlertTriangle : m.state === "waiting" ? Lock : Circle;
  const facts = m.facts ? progressLabel(m.facts) : null;
  const sub =
    m.state === "reached"
      ? `Reached${m.ideas > 0 || !facts ? ` · ${plural(m.ideas, "idea")}` : ""}`
      : finished
        ? "Not reached"
        : m.state === "current"
        ? m.step === "expand"
          ? m.factsOnly ? "Now · collecting its facts" : "Now · drafting its ideas"
          : m.step === "measure"
            ? "Now · finding where you are"
            : m.factsOnly ? "Now" : `Now · ${m.known} of ${plural(m.ideas, "idea")}`
        : m.state === "stuck"
          ? "Stuck: try again or drop"
          : m.state === "waiting"
            ? `Needs ${m.waitsOn.map((k) => milestoneName(tree, k)).join(", ")}`
            : m.state === "covered"
              ? "Tried them all"
              : "Ready to start";
  const body = (
    <div className="flex items-start gap-2.5">
      <span className={cx("mt-0.5 shrink-0", m.state === "reached" ? "text-known" : m.state === "current" ? "text-accent" : m.state === "stuck" ? "text-parked" : "text-ink-3")}>
        <Icon size={m.state === "waiting" ? 13 : 15} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-ink">{m.name}</p>
        <p className={cx("mt-0.5 text-[12px]", m.state === "stuck" ? "text-parked" : "text-ink-2")}>{sub}</p>
        {facts && <p className="mt-0.5 text-[12px] text-ink-2">{facts}</p>}
        {(m.state === "current" || m.state === "stuck") && m.ideas > 0 && (
          <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-line">
            <span className={cx("block h-full rounded-full", m.state === "stuck" ? "bg-parked" : "bg-accent")} style={{ width: `${(m.known / m.ideas) * 100}%` }} />
          </span>
        )}
      </div>
    </div>
  );
  return (
    <li>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title="Open in the plan"
          className={cx("w-full rounded-lg border px-3 py-2 text-left transition", m.state === "current" ? "border-accent/50 bg-accent-soft/50" : "border-transparent hover:border-line hover:bg-surface")}
        >
          {body}
        </button>
      ) : (
        <div className={cx("rounded-lg border px-3 py-2", m.state === "current" ? "border-accent/50 bg-accent-soft/50" : "border-transparent")}>{body}</div>
      )}
    </li>
  );
}

export function PracticeGoal({ goalTitle, claimIds, factIds }: { goalTitle: string; claimIds: string[]; factIds: string[] }) {
  const practice = usePractice();
  return (
    <button
      type="button"
      disabled={practice.busy}
      onClick={() => void practice.run({ claimIds, factIds, title: goalTitle })}
      className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-surface py-1.5 text-[12.5px] text-ink transition hover:border-line-strong disabled:opacity-60"
    >
      <Dumbbell size={13} className="text-accent" /> Practice this goal
    </button>
  );
}
