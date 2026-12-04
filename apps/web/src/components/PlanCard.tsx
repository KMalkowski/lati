import type { GoalView } from "@lati/contracts";
import { CalendarClock, ChevronDown, PanelRight, Play, X } from "lucide-react";
import { useRef, useState } from "react";
import { daysUntil, latestGoalDay, localDay, longDay, shortDay, suggestedGoalDay } from "../lib/dates.ts";
import { rpc, useAction } from "../lib/rpc.ts";

/** The plan step's date draft per goal, kept while the chat is left and reopened. */
const drafts = new Map<string, { noDate: boolean; picked: string | null }>();

/**
 * The plan step, in the chat where the learner's eyes are: what measuring found, what's left, the pace to the date
 * asked for on Home, and Start. The date is shown, not asked again; it can be changed or dropped here. Detailed path
 * edits ("I know this", "Set aside") stay in the side panel.
 */
export function PlanCard({ view, onShowPath, scope }: { view: GoalView; onShowPath?: () => void; scope?: React.ReactNode }) {
  const { goal, plan, counts } = view;
  const left = plan.filter((p) => p.needed && (p.status === "unknown" || p.status === "pending")).length;
  const draft = drafts.get(goal.id);
  const [noDate, setNoDateState] = useState(draft?.noDate ?? goal.noDate);
  const [picked, setPickedState] = useState<string | null>(draft ? draft.picked : goal.endDate);
  const save = (next: { noDate: boolean; picked: string | null }) => drafts.set(goal.id, next);
  const setNoDate = (v: boolean) => {
    setNoDateState(v);
    save({ noDate: v, picked });
  };
  const setPicked = (v: string | null) => {
    setPickedState(v);
    setNoDateState(false);
    save({ noDate: false, picked: v });
  };
  const picker = useRef<HTMLInputElement>(null);
  // The date from Home; if there was none, or it passed while planning, a suggestion from the plan's size that
  // follows it as ideas are marked known or set aside, until a date is picked.
  const expired = picked !== null && picked < localDay();
  const suggested = picked === null || expired;
  const date = suggested ? suggestedGoalDay(left) : picked;
  const valid = date >= localDay() && date <= latestGoalDay();
  // Same count as the burndown card: today is a working day, through the end of the end date.
  const days = Math.max(1, daysUntil(date) + 1);
  const perDay = Math.round((left / days) * 10) / 10;
  const start = useAction((chosen: string | null) => rpc("goals.start", { goalId: goal.id, endDate: chosen }));
  // A mapped goal leads with what the learner will be able to do, and where teaching starts from what Measure found.
  const skills = goal.scope ? plan.filter((p) => p.role === "target") : [];
  const steps = plan.filter((p) => p.needed && (p.status === "unknown" || p.status === "pending") && p.role !== "target");
  const placed = plan.filter((p) => p.placed).map((p) => p.claim.name);
  const [showIdeas, setShowIdeas] = useState(false);

  return (
    <div className="rise my-4 rounded-xl border border-accent/30 bg-accent-soft/50 p-4">
      <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">Your plan</p>
      {skills.length > 0 && (
        <div className="mt-1.5">
          <p className="text-[13px] text-ink-2">You'll be able to:</p>
          <ul className="mt-1 space-y-0.5">
            {skills.map((p) => (
              <li key={p.claim.id} className="flex items-baseline gap-2 text-[14px] text-ink">
                <span className="text-accent">•</span>
                <span>
                  {p.canDo ?? p.claim.name}
                  {p.status === "known" && <span className="text-[12px] text-ink-3"> · already yours</span>}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12.5px] text-ink-2">
            {placed.length > 0
              ? `Your answers placed you at ${placed.join(", ")}; ${steps[0] ? `teaching starts at ${steps[0].claim.name}` : "teaching starts right at the skills"} and builds up to these.`
              : steps[0]
                ? `Teaching starts from the ground up, at ${steps[0].claim.name}.`
                : "Teaching goes straight to the skills."}
          </p>
        </div>
      )}
      <p className={skills.length > 0 ? "mt-3 text-[14px] font-medium text-ink" : "mt-1.5 text-[15px] font-medium text-ink"}>
        {left > 0 ? `${left} ${left === 1 ? "idea" : "ideas"} to learn` : counts.parked > 0 ? "Nothing left but what you set aside" : "You already hold everything here."}
        {left > 0 && counts.known > 0 && <span className="font-normal text-ink-2"> · {counts.known} already yours</span>}
        {counts.parked > 0 && <span className="font-normal text-ink-2"> · {counts.parked} set aside</span>}
        {skills.length > 0 && left > 0 && (
          <button type="button" onClick={() => setShowIdeas((v) => !v)} className="ml-2 inline-flex items-center gap-0.5 text-[12px] font-normal text-ink-2 hover:text-ink" aria-expanded={showIdeas}>
            {showIdeas ? "Hide" : "Show"} them <ChevronDown size={12} className={showIdeas ? "rotate-180" : undefined} />
          </button>
        )}
      </p>
      {showIdeas && (
        <ol className="mt-1.5 list-decimal space-y-0.5 pl-5 text-[13px] text-ink-2">
          {plan.filter((p) => p.needed && (p.status === "unknown" || p.status === "pending")).map((p) => (
            <li key={p.claim.id}>{p.canDo ?? p.claim.name}</li>
          ))}
        </ol>
      )}
      {left > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-ink-2">
          {noDate ? (
            <>
              <span>No date: Lati tracks what's left, without a pace.</span>
              <button type="button" onClick={() => setNoDate(false)} className="font-medium text-accent hover:underline">
                Add a date
              </button>
            </>
          ) : (
            <>
              <span>
                {perDay < 1 ? (
                  <>
                    {left} over {days} {days === 1 ? "day" : "days"}, today included, to finish by
                  </>
                ) : (
                  <>
                    About <span className="font-semibold text-ink tabular-nums">{perDay}</span> {perDay === 1 ? "idea" : "ideas"} a day to finish by
                  </>
                )}
              </span>
              {/* The date reads like everywhere else ("Fri, Dec 5"); the chip opens the calendar. */}
              <span className="relative inline-flex">
                <button
                  type="button"
                  onClick={() => picker.current?.showPicker()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-[12.5px] text-ink transition hover:border-line-strong"
                  aria-label={`Finish date, ${valid ? longDay(date) : "not set"}${suggested ? ", suggested" : ""}. Change`}
                  title={suggested ? "Suggested from the plan's size. Click to pick another day." : "Click to pick another day."}
                >
                  <CalendarClock size={12} className="text-ink-3" />
                  {valid ? longDay(date) : "Pick a date"}
                  {suggested && <span className="text-ink-3">(suggested)</span>}
                </button>
                <input
                  ref={picker}
                  type="date"
                  tabIndex={-1}
                  aria-hidden
                  value={valid ? date : ""}
                  min={localDay()}
                  max={latestGoalDay()}
                  onChange={(e) => setPicked(e.target.value || null)}
                  className="pointer-events-none absolute inset-0 -z-10 opacity-0"
                />
              </span>
              <button type="button" onClick={() => setNoDate(true)} className="inline-flex items-center gap-0.5 text-[12px] text-ink-2 hover:text-ink" title="Learn without a deadline">
                <X size={11} /> No date
              </button>
            </>
          )}
        </div>
      )}
      {left > 0 && expired && !noDate && <p className="mt-1.5 text-[12px] text-ink-2">Your date, {shortDay(picked)}, passed while planning. Here's a new one.</p>}
      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={start.busy || (!noDate && left > 0 && !valid)}
          // With nothing left, a date the learner chose on Home is kept (not a suggestion, which would be meaningless).
          onClick={() => void start.run(noDate ? null : left > 0 ? date : picked !== null && !expired ? picked : null)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
        >
          <Play size={12} fill="currentColor" /> Start learning
        </button>
        {onShowPath && (
          <button type="button" onClick={onShowPath} className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] text-ink-2 transition hover:bg-surface hover:text-ink">
            <PanelRight size={13} /> Review the path
          </button>
        )}
      </div>
      {start.error && <p className="mt-2 text-[12px] text-warn">{start.error}</p>}
      {scope && <div className="mt-1 flex flex-wrap items-center">{scope}</div>}
    </div>
  );
}
