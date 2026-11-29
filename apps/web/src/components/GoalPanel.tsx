import type { GoalView, PlanItem } from "@lati/contracts";
import { Link } from "@tanstack/react-router";
import { CalendarClock, Check, CircleDashed, Network, PauseCircle, Play, RotateCcw, Sparkles, Target, X } from "lucide-react";
import { useRef, useState } from "react";
import { cx, STAGE_HINT, STAGES } from "../lib/format.ts";
import { daysUntil, latestGoalDay, localDay, longDay, shortDay, suggestedGoalDay } from "../lib/dates.ts";
import { rpc, useAction } from "../lib/rpc.ts";
import { BurndownCard } from "./Burndown.tsx";

export function GoalPanel({ view, overlay = false, onClose }: { view: GoalView; overlay?: boolean; onClose?: () => void }) {
  const { goal, plan, counts } = view;
  const stageIndex = STAGES.findIndex((s) => s.id === goal.stage);
  // A finished goal stays finished: anything Practice has missed since is listed to refresh, not as a path again.
  const finished = goal.stage === "done";
  // Before the plan, claim statements would give away the answers to Measure questions.
  const hidden = goal.stage === "draft" || goal.stage === "measure";
  const reviewIds = new Set(view.burndown?.reviewIds ?? []);
  const refresh = finished ? plan.filter((p) => reviewIds.has(p.claim.id)) : [];
  const steps = finished ? [] : plan.filter((p) => p.needed && p.status !== "known");
  const knownItems = plan.filter((p) => p.status === "known");
  // Set aside (and what's only needed through it): listed as still to crack on a finished goal, counted otherwise.
  const crack = plan.filter((p) => p.setAside && !reviewIds.has(p.claim.id));
  const hiddenBehindParked = crack.filter((p) => p.status !== "parked" && !p.needed);
  const crackRows = finished ? crack : crack.filter((p) => p.status === "parked" && !p.needed && !hidden);
  // Skipped means genuinely not needed: under something you know, not under something set aside.
  const skipped = plan.filter((p) => !p.needed && p.status !== "known" && !p.setAside && !reviewIds.has(p.claim.id));
  const editable = goal.stage === "plan" || goal.stage === "teach";
  const left = steps.filter((p) => p.status === "unknown" || p.status === "pending").length;

  return (
    <aside
      className={cx(
        "flex w-[320px] shrink-0 flex-col border-l border-line",
        overlay ? "absolute inset-y-0 right-0 z-20 bg-surface shadow-2xl" : "bg-surface/40",
      )}
    >
      <div className="drag flex h-[52px] shrink-0 items-center justify-end px-3">
        {onClose && (
          <button type="button" onClick={onClose} className="no-drag grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink" title="Hide plan">
            <X size={15} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <ol className="grid grid-cols-5 gap-x-2" aria-label="Progress">
          {STAGES.map((s, i) => (
            <li key={s.id} className="flex flex-col items-center gap-1.5" aria-current={i === stageIndex ? "step" : undefined}>
              <span className={cx("h-1 w-full rounded-full", i < stageIndex ? "bg-known" : i === stageIndex ? "bg-accent" : "bg-line-strong/70")} />
              <span className={cx("truncate text-[10.5px]", i === stageIndex ? "font-medium text-ink" : "text-ink-3")}>{s.label}</span>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-[12.5px] leading-relaxed text-ink-2">{STAGE_HINT[goal.stage]}</p>
        {(goal.stage === "draft" || goal.stage === "measure") && goal.endDate && (
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11.5px] text-ink-2">
            <CalendarClock size={12} className="text-ink-3" /> Aiming for {shortDay(goal.endDate)}
          </p>
        )}

        {hidden && plan.length > 0 && (
          <div className="mt-5 rounded-xl border border-line bg-surface p-3.5 text-[12.5px] leading-relaxed text-ink-2">
            <span className="font-medium text-ink">{plan.length} ideas drafted.</span> You'll see them once measuring is done, so they don't give away the answers.
          </div>
        )}

        {view.burndown && <BurndownCard key={goal.id} goal={goal} burndown={view.burndown} />}

        {/* While teaching, the progress card already says what's left and what's set aside. */}
        {!hidden && plan.length > 0 && !view.burndown && (
          <div className="mt-5 grid grid-cols-3 gap-2">
            <Stat label="To learn" value={left} tone="text-ink" />
            <Stat label="Known" value={counts.known} tone="text-known" />
            <Stat label="Still to crack" value={counts.parked} tone={counts.parked > 0 ? "text-parked" : "text-ink-3"} />
          </div>
        )}

        {goal.stage === "plan" && <StartBox key={goal.id} goalId={goal.id} left={left} endDate={goal.endDate} />}

        {!hidden && steps.length > 0 && (
          <section className="mt-6">
            <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Path</h4>
            <ol className="space-y-1">
              {steps.map((item, i) => (
                <PlanRow key={item.claim.id} item={item} index={steps.slice(0, i + 1).filter((x) => x.role !== "target").length} goalId={goal.id} current={goal.currentClaimId === item.claim.id} editable={editable} pinned={goal.stage === "plan"} />
              ))}
            </ol>
          </section>
        )}

        {refresh.length > 0 && (
          <section className="mt-6">
            <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase" title="Known when the goal was reached; Practice has missed them since. Practice will bring them round again.">
              To refresh in Practice
            </h4>
            <ul className="space-y-1">
              {refresh.map((item) => (
                <PlanRow key={item.claim.id} item={item} goalId={goal.id} current={false} editable={false} pinned={false} />
              ))}
            </ul>
          </section>
        )}

        {/* Set aside and no longer on the path (say the idea it served is known): still listed, and while the
            goal is open you can bring it back. A finished goal lists everything still to crack. */}
        {crackRows.length > 0 && (
          <section className="mt-6">
            <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Still to crack</h4>
            <ul className="space-y-1">
              {crackRows.map((item) => (
                <PlanRow key={item.claim.id} item={item} goalId={goal.id} current={false} editable={editable} pinned={goal.stage === "plan"} />
              ))}
            </ul>
          </section>
        )}

        {!finished && !hidden && hiddenBehindParked.length > 0 && (
          <p className="mt-4 text-[12px] leading-relaxed text-ink-3">
            {hiddenBehindParked.length} deeper {hiddenBehindParked.length === 1 ? "idea is" : "ideas are"} set aside along with what you set aside.
          </p>
        )}

        {!hidden && knownItems.length > 0 && (
          <section className="mt-6">
            <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Already yours</h4>
            <ul className="space-y-1">
              {knownItems.map((item) => (
                <PlanRow key={item.claim.id} item={item} goalId={goal.id} current={false} editable={editable && item.selfReported} pinned={goal.stage === "plan"} />
              ))}
            </ul>
          </section>
        )}

        {!hidden && skipped.length > 0 && (
          <p className="mt-5 text-[12px] leading-relaxed text-ink-3">
            {skipped.length} deeper {skipped.length === 1 ? "idea is" : "ideas are"} skipped because you know what {skipped.length === 1 ? "it supports" : "they support"}.
          </p>
        )}

        {!hidden && plan.length > 0 && (
          <Link
            to="/graph"
            search={{ goal: goal.id }}
            className="mt-6 inline-flex items-center gap-1.5 text-[12.5px] text-ink-2 transition hover:text-ink"
          >
            <Network size={13} /> See this goal in the graph
          </Link>
        )}
      </div>
    </aside>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-2.5 py-2">
      <div className={cx("text-[18px] leading-none font-semibold tabular-nums", tone)}>{value}</div>
      <div className="mt-1 text-[11px] text-ink-3">{label}</div>
    </div>
  );
}


/** Plan's date draft per goal, kept while the panel is closed and reopened (narrow windows). */
const startDrafts = new Map<string, { useDate: boolean; picked: string | null }>();

function StartBox({ goalId, left, endDate }: { goalId: string; left: number; endDate: string | null }) {
  // The date asked for when the goal was created; if there was none, or it passed while planning, a
  // suggestion from the plan's size. A date is the default (a goal is what to learn by when), never forced.
  const passed = endDate !== null && endDate < localDay();
  const draft = startDrafts.get(goalId);
  const [useDate, setUseDateState] = useState(draft?.useDate ?? true);
  const picker = useRef<HTMLInputElement>(null);
  const suggesting = endDate === null || passed;
  const [picked, setPickedState] = useState<string | null>(draft ? draft.picked : suggesting ? null : endDate);
  const setUseDate = (v: boolean) => {
    setUseDateState(v);
    startDrafts.set(goalId, { useDate: v, picked });
  };
  const setPicked = (v: string | null) => {
    setPickedState(v);
    startDrafts.set(goalId, { useDate, picked: v });
  };
  // A suggestion follows the plan's size as you mark ideas known or set them aside, until you pick a date.
  // A picked date that has since passed (the panel stayed open overnight) falls back to a fresh suggestion.
  const pickedExpired = picked !== null && picked < localDay();
  const date = picked !== null && !pickedExpired ? picked : suggestedGoalDay(left);
  const valid = date !== "" && date >= localDay() && date <= latestGoalDay();
  // Same count as the burndown card: today is a working day, through the end of the end date.
  const days = Math.max(1, daysUntil(date) + 1);
  const perDay = Math.round((left / days) * 10) / 10;
  const start = useAction((chosen: string | null) => rpc("goals.start", { goalId, endDate: chosen }));
  return (
    <div className="mt-5 rounded-xl border border-accent/30 bg-accent-soft/60 p-3.5">
      <p className="text-[13px] text-ink">{left === 0 ? "You already hold everything here." : "Ready when you are."}</p>
      <p className="mt-1 text-[12px] text-ink-2">Premises come first. Mark what you already know, set aside what you don't need, then start.</p>
      {((passed && picked === null) || pickedExpired) && useDate && <p className="mt-2 text-[12px] text-ink-2">Your date, {shortDay((pickedExpired ? picked : endDate)!)}, passed while planning. Here's a new one.</p>}
      {useDate && left > 0 && valid && (
        <p className="mt-2 text-[12px] text-ink">
          {perDay < 1 ? (
            <>
              {left} {left === 1 ? "idea" : "ideas"} over {days} {days === 1 ? "day" : "days"}, today included.
            </>
          ) : (
            <>
              About <span className="font-semibold tabular-nums">{perDay}</span> {perDay === 1 ? "idea" : "ideas"} a day to finish by{" "}
              {shortDay(date)}.
            </>
          )}
        </p>
      )}
      <div className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={useDate} onChange={(e) => setUseDate(e.target.checked)} className="accent-[var(--color-accent)]" />
          Finish by
        </label>
        {useDate && (
          // The date reads like everywhere else ("Fri, Dec 5"); the button opens the calendar.
          <span className="relative ml-auto inline-flex">
            <button
              type="button"
              onClick={() => picker.current?.showPicker()}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-0.5 text-[12px] text-ink transition hover:border-line-strong"
              aria-label={`Finish date, ${valid ? longDay(date) : "not set"}. Change`}
            >
              <CalendarClock size={12} className="text-ink-3" />
              {valid ? longDay(date) : "Pick a date"}
            </button>
            <input
              ref={picker}
              type="date"
              tabIndex={-1}
              aria-hidden
              value={date}
              min={localDay()}
              max={latestGoalDay()}
              onChange={(e) => setPicked(e.target.value || null)}
              className="pointer-events-none absolute inset-0 -z-10 opacity-0"
            />
          </span>
        )}
      </div>
      <button
        type="button"
        disabled={start.busy || (useDate && !valid)}
        onClick={() => void start.run(useDate ? date : null)}
        className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent py-2 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
      >
        <Play size={13} fill="currentColor" /> Start learning
      </button>
      {useDate && !valid && <p className="mt-2 text-[12px] text-warn">Pick a date from today to three years out, or untick "Finish by".</p>}
      {start.error && <p className="mt-2 text-[12px] text-warn">{start.error}</p>}
    </div>
  );
}

function PlanRow(props: { item: PlanItem; index?: number; goalId: string; current: boolean; editable: boolean; pinned: boolean }) {
  const { item, index, goalId, current, editable, pinned } = props;
  const act = useAction((action: "know" | "unknow" | "park" | "unpark") => rpc("goals.planAction", { goalId, claimId: item.claim.id, action }));
  const { status } = item;
  const Icon = status === "known" ? Check : status === "parked" ? PauseCircle : item.role === "target" ? Target : CircleDashed;
  return (
    <li
      className={cx(
        "group relative rounded-lg border px-3 py-2 transition",
        current ? "border-accent/50 bg-accent-soft/50" : "border-transparent hover:border-line hover:bg-surface",
        status === "pending" && "opacity-60",
      )}
    >
      <div className="flex items-start gap-2.5">
        <span className={cx("mt-0.5 shrink-0", status === "known" ? "text-known" : status === "parked" ? "text-parked" : current ? "text-accent" : "text-ink-3")}>
          {index !== undefined && status !== "known" && status !== "parked" && item.role !== "target" ? (
            <span className="grid size-[15px] place-items-center text-[11px] font-semibold tabular-nums">{index}</span>
          ) : (
            <Icon size={15} />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={cx("text-[13px] font-medium", status === "parked" ? "text-ink-2" : "text-ink")}>{item.claim.name}</span>
            {item.role === "remediation" && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-ink/[0.06] px-1.5 text-[10.5px] text-ink-2" title="Found a missing piece">
                <Sparkles size={9} /> found
              </span>
            )}
            {item.selfReported && <span className="text-[10.5px] text-ink-3">you said</span>}
          </div>
          <p className="selectable mt-0.5 text-[12px] leading-snug text-ink-2">{item.claim.statement}</p>
        </div>
      </div>
      {editable && (
        <div
          className={cx(
            "flex gap-1 pl-[25px]",
            // Collapsed (but still in the tab order) until the row is hovered or focused, so rows don't carry empty space.
            pinned ? "mt-1.5" : "max-h-0 overflow-hidden group-focus-within:mt-1.5 group-focus-within:max-h-10 group-hover:mt-1.5 group-hover:max-h-10",
          )}
        >
          {status === "unknown" && <RowButton onClick={() => void act.run("know")}>I know this</RowButton>}
          {status === "known" && item.selfReported && (
            <RowButton onClick={() => void act.run("unknow")}>
              <RotateCcw size={10} /> Undo
            </RowButton>
          )}
          {status === "unknown" && item.role !== "target" && <RowButton onClick={() => void act.run("park")} title="Moves it to “still to crack”, for another go later">Set aside</RowButton>}
          {status === "parked" && <RowButton onClick={() => void act.run("unpark")}>Bring back</RowButton>}
        </div>
      )}
    </li>
  );
}

function RowButton({ children, onClick, title }: { children: React.ReactNode; onClick: () => void; title?: string }) {
  return (
    <button type="button" onClick={onClick} title={title} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11.5px] text-ink-2 transition hover:border-line-strong hover:text-ink">
      {children}
    </button>
  );
}
