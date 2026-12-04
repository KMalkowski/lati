import type { GoalOutcome, GoalView, SkillHow } from "@lati/contracts";
import { Check, Circle, Sparkles } from "lucide-react";
import { cx } from "../lib/format.ts";
import { localDay, shortDay } from "../lib/dates.ts";
import { lowerFirst, plural, spanLabel } from "../lib/tree.ts";
import { PracticeGoal } from "./GoalPanel.tsx";
import type { TreeActions } from "./TreeActions.tsx";

const HOW: Record<SkillHow, string> = {
  written: "shown in writing",
  self: "you said you know it",
  already: "already yours",
  aside: "still to crack",
  quick: "checked with a quick answer (before this change)",
};

/**
 * A finished goal, said plainly. A tree goal: what you reached (each milestone and when, the final task passed on
 * every criterion), or, wrapped up early, how far it got and Keep going. An older goal: each skill and how it was
 * shown, as of when it closed.
 */
export function DoneCard({ view, actions }: { view: GoalView; actions?: TreeActions }) {
  const { goal, outcome } = view;
  if (!outcome) return null;
  if (outcome.tree) return <TreeDone view={view} tree={outcome.tree} actions={actions} />;

  return (
    <div className="rise my-4 rounded-xl border border-known/30 bg-known-soft/40 p-4">
      <p className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-known uppercase">
        <Sparkles size={12} /> {outcome.allAside ? "This goal ended with work still to crack" : "What you reached"}
      </p>
      {outcome.skills.length > 0 && (
        <>
          <p className="mt-2 text-[13px] text-ink-2">What you can do now:</p>
          <ul className="mt-1 space-y-1">
            {outcome.skills.map((s) => (
              <li key={s.claimId} className="flex items-baseline gap-2 text-[13.5px]">
                <span className={cx("shrink-0", s.how === "aside" ? "text-parked" : "text-known")}>{s.how === "aside" ? "○" : "✓"}</span>
                <span className="min-w-0 text-ink">
                  {s.skill} <span className="text-[12px] text-ink-3">· {HOW[s.how]}</span>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {view.practicable > 0 && (
        <div className="mt-3 max-w-[260px]">
          <PracticeGoal goalTitle={goal.title} claimIds={view.plan.map((p) => p.claim.id)} />
        </div>
      )}
    </div>
  );
}

const day = (iso: string) => shortDay(localDay(new Date(iso)));

function TreeDone({ view, tree, actions }: { view: GoalView; tree: NonNullable<GoalOutcome["tree"]>; actions?: TreeActions | undefined }) {
  const { goal } = view;
  const wrapped = tree.closedReason === "wrapped";
  const reached = tree.milestones.filter((m) => m.reachedAt);
  const span = spanLabel(tree.startedAt, tree.closedAt);
  const title = tree.capstone?.name ?? goal.title;
  return (
    <section className={cx("rise my-4 rounded-xl border p-4", wrapped ? "border-line bg-surface" : "border-known/35 bg-known-soft/45")}>
      <p className={cx("flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase", wrapped ? "text-ink-2" : "text-known")}>
        <Sparkles size={12} /> {wrapped ? "Wrapped up" : "Goal reached"}
      </p>
      <h3 className="mt-1 text-[16px] leading-snug font-semibold text-ink">
        {wrapped ? `You reached ${reached.length} of ${plural(tree.milestones.length, "milestone")}` : `You reached: ${title}`}
      </h3>
      <p className="mt-1 text-[13px] text-ink-2">
        {wrapped
          ? `${plural(tree.ideas, "idea")} learned along the way${span ? `, over ${span}` : ""}. The rest is here when you want it.`
          : `${plural(tree.milestones.length, "milestone")}, ${plural(tree.ideas, "idea")}${span ? `, over ${span}` : ""}.`}
      </p>
      <ul className="mt-3 space-y-1.5">
        {tree.milestones.map((m) => (
          <li key={m.key} className="flex items-baseline gap-2.5 text-[13.5px]">
            {m.reachedAt ? (
              <Check size={13} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" aria-label="Reached" />
            ) : (
              <Circle size={12} className="shrink-0 translate-y-0.5 text-ink-3" aria-label="Not reached" />
            )}
            <span className="min-w-0">
              <span className={m.reachedAt ? "font-medium text-ink" : "text-ink-2"}>{m.name}</span>
              <span className="text-[12.5px] text-ink-2">
                {m.skill && ` · ${m.reachedAt ? "you can " : "would let you "}${lowerFirst(m.skill).replace(/\.$/, "")}`}
              </span>
              <span className="block text-[11.5px] text-ink-3">{m.reachedAt ? `Reached in writing, ${day(m.reachedAt)}` : "Not reached"}</span>
            </span>
          </li>
        ))}
        {tree.capstone && (
          <li className="flex items-baseline gap-2.5 border-t border-line pt-2 text-[13.5px]">
            {tree.capstone.passed ? <Check size={13} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" /> : <Circle size={12} className="shrink-0 translate-y-0.5 text-ink-3" />}
            <span className="min-w-0">
              <span className={tree.capstone.passed ? "font-medium text-ink" : "text-ink-2"}>The final task</span>
              <span className="text-[12.5px] text-ink-2"> · {tree.capstone.passed ? "passed on every criterion" : "not taken"}</span>
              {tree.capstone.skill && <span className="block text-[11.5px] text-ink-3">{tree.capstone.skill}</span>}
            </span>
          </li>
        )}
      </ul>
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {wrapped && actions && (
          <button
            type="button"
            disabled={actions.busy !== null}
            onClick={() => void actions.keepGoing()}
            className="rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60"
          >
            Keep going
          </button>
        )}
        {view.practicable > 0 && (
          <div className="w-[220px] [&>button]:mt-0">
            <PracticeGoal goalTitle={goal.title} claimIds={view.plan.map((p) => p.claim.id)} />
          </div>
        )}
      </div>
    </section>
  );
}
