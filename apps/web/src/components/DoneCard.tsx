import type { GoalView, SkillHow } from "@lati/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Check, Circle, CircleDot, Map as MapIcon, Plus, Sparkles } from "lucide-react";
import { cx } from "../lib/format.ts";
import { rpc, useAction } from "../lib/rpc.ts";
import { PracticeGoal } from "./GoalPanel.tsx";

const HOW: Record<SkillHow, string> = {
  written: "shown in writing",
  self: "you said you know it",
  already: "already yours",
  aside: "still to crack",
  quick: "checked with a quick answer (before this change)",
};

/**
 * A finished goal, said plainly: each skill and how it was shown (as of when it closed), then the subject's areas:
 * in this goal, reached in an earlier goal of its line, or not yet (each one click from being the next goal).
 */
export function DoneCard({ view }: { view: GoalView }) {
  const navigate = useNavigate();
  const { goal, outcome } = view;
  const next = useAction(async (areaId: string) => {
    const { chatId } = await rpc("goals.nextInLine", { goalId: goal.id, areaId });
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  });
  const map = useAction(() => rpc("goals.mapSubject", { goalId: goal.id }));
  if (!outcome) return null;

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

      {goal.scope ? (
        <>
          <p className="mt-4 text-[13px] text-ink-2">
            Of <span className="font-medium text-ink">{goal.scope.subject}</span>:
          </p>
          <ul className="mt-1.5 space-y-1">
            {outcome.areas.map((a) => (
              <li key={a.id} className="flex items-center gap-2.5 rounded-lg px-1 py-1">
                {a.mark === "here" ? (
                  <CircleDot size={14} className="shrink-0 text-known" aria-label="In this goal" />
                ) : a.mark === "earlier" ? (
                  <Check size={14} className="shrink-0 text-known" aria-label="Reached in an earlier goal" />
                ) : (
                  <Circle size={14} className="shrink-0 text-ink-3" aria-label="Not yet" />
                )}
                <span className="min-w-0 flex-1" title={a.mark === "earlier" && a.skill ? `Reached in an earlier goal: ${a.skill}` : a.line}>
                  <span className="text-[13px] text-ink">{a.name}</span>
                  {a.mark === "here" && a.skill && <span className="text-[12px] text-ink-2"> · {a.skill}</span>}
                  {a.mark === "earlier" && <span className="text-[12px] text-ink-3"> · reached in an earlier goal</span>}
                  {a.mark === "open" && <span className="block text-[12px] text-ink-3">{a.line}</span>}
                </span>
                {a.mark === "open" && (
                  <button
                    type="button"
                    disabled={next.busy}
                    onClick={() => void next.run(a.id)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-ink-2 transition hover:border-line-strong hover:text-ink disabled:opacity-60"
                  >
                    <Plus size={11} /> Make this my next goal
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2">
          <span>How big is this subject?</span>
          <button
            type="button"
            disabled={map.busy}
            onClick={() => void map.run()}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-[12.5px] text-ink transition hover:border-line-strong disabled:opacity-60"
          >
            <MapIcon size={12} /> Map this subject
          </button>
        </div>
      )}
      {(next.error || map.error) && <p className="mt-2 text-[12px] text-warn">{next.error ?? map.error}</p>}
      {view.practicable > 0 && (
        <div className="mt-3 max-w-[260px]">
          <PracticeGoal goalTitle={goal.title} claimIds={view.plan.map((p) => p.claim.id)} />
        </div>
      )}
    </div>
  );
}
