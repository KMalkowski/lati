import type { GoalOutcome, GoalView } from "@lati/contracts";
import { Check, Circle, Flag } from "lucide-react";
import { cx, shortDay } from "../lib/format.ts";
import { lowerFirst, plural, spanLabel } from "../lib/tree.ts";
import { progressLabel } from "../lib/facts.ts";
import { Confetti } from "./Celebration.tsx";
import { PracticeGoal } from "./GoalPanel.tsx";
import type { TreeActions } from "./TreeActions.tsx";

export function DoneCard({ view, outcome, actions, celebrate }: { view: GoalView; outcome: GoalOutcome; actions?: TreeActions; celebrate?: boolean }) {
  const wrapped = outcome.closedReason === "wrapped";
  const reached = outcome.milestones.filter((m) => m.reachedAt);
  const span = spanLabel(outcome.startedAt, outcome.closedAt);
  const title = view.tree?.subject ?? view.name;
  const content = [
    outcome.ideas > 0 || !view.factIds.length ? plural(outcome.ideas, "idea") : "",
    view.factIds.length ? plural(view.factIds.length, "fact") : "",
  ].filter(Boolean).join(" and ");
  const seen = new Set<string>();
  const ideas = Object.values(view.tree?.branches ?? {})
    .flat()
    .filter((i) => !i.milestone && i.state === "known" && !i.selfReported && !seen.has(i.id) && (seen.add(i.id), true));

  return (
    <section className={cx("rise relative my-4 rounded-xl border p-5", wrapped ? "border-line bg-surface" : "border-known/35 bg-known-soft/45")}>
      {celebrate && !wrapped && <Confetti size="goal" />}
      <p className={cx("flex items-center gap-1.5 text-[11px] font-medium tracking-wide uppercase", wrapped ? "text-ink-2" : "text-known")}>
        <Flag size={12} /> {wrapped ? "Wrapped up" : "Goal reached"}
      </p>
      <h2 className="mt-1 font-reading text-[26px] leading-tight tracking-tight text-ink">
        {wrapped ? `You reached ${reached.length} of ${plural(outcome.milestones.length, "milestone")}` : title}
      </h2>
      <p className="mt-1 text-[13px] text-ink-2">
        {wrapped
          ? `${content} covered${span ? ` over ${span}` : ""}. The rest is here when you want it.`
          : `${plural(outcome.milestones.length, "milestone")}, ${content}${span ? `, over ${span}` : ""}.`}
      </p>
      <ul className="mt-3 space-y-1.5">
        {outcome.milestones.map((m) => (
          <li key={m.key} className="flex items-baseline gap-2.5 text-[13.5px]">
            {m.reachedAt ? (
              <Check size={13} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" aria-label="Reached" />
            ) : (
              <Circle size={12} className="shrink-0 translate-y-0.5 text-ink-3" aria-label="Not reached" />
            )}
            <span className="min-w-0">
              <span className={m.reachedAt ? "font-medium text-ink" : "text-ink-2"}>{m.name}</span>
              <span className="text-[12.5px] text-ink-2">
                {m.skill && !(m.factsOnly && m.facts?.recognizedOnly) && ` · ${m.reachedAt ? "you can " : "would let you "}${lowerFirst(m.skill).replace(/\.$/, "")}`}
              </span>
              <span className="block text-[11.5px] text-ink-3">{m.facts && `${progressLabel(m.facts)} · `}{m.reachedAt ? `Reached ${shortDay(m.reachedAt)}` : m.factsOnly && !wrapped ? "The rest still comes back in Practice" : "Not reached"}</span>
            </span>
          </li>
        ))}
        {outcome.capstone && (
          <li className="flex items-baseline gap-2.5 border-t border-line pt-2 text-[13.5px]">
            {outcome.capstone.passed ? <Check size={13} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" /> : <Circle size={12} className="shrink-0 translate-y-0.5 text-ink-3" />}
            <span className="min-w-0">
              <span className={outcome.capstone.passed ? "font-medium text-ink" : "text-ink-2"}>The final task</span>
              <span className="text-[12.5px] text-ink-2"> · {outcome.capstone.passed ? "passed on every criterion" : "not taken"}</span>
              {outcome.capstone.skill && <span className="block text-[11.5px] text-ink-3">{outcome.capstone.skill}</span>}
            </span>
          </li>
        )}
      </ul>
      {!wrapped && ideas.length > 0 && (
        <details className="mt-4 border-t border-known/20 pt-3 text-sm">
          <summary className="tap content-center cursor-pointer font-medium text-known">Review the ideas you demonstrated</summary>
          <ul className="mt-2 space-y-1">
            {ideas.map((idea) => (
              <li key={idea.id} className="flex items-start gap-2">
                <Check aria-hidden size={14} className="mt-1 shrink-0 text-known" />
                {idea.name}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {wrapped && actions && (
          <button
            type="button"
            disabled={actions.busy !== null}
            onClick={() => void actions.keepGoing()}
            className="tap rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
          >
            Keep going
          </button>
        )}
        {(view.practicable > 0 || view.factIds.length > 0) && (
          <div className="w-[220px] [&>button]:mt-0">
            <PracticeGoal goalTitle={view.name} claimIds={view.claimIds} factIds={view.factIds} />
          </div>
        )}
      </div>
    </section>
  );
}
