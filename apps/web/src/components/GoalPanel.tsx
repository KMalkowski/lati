import type { GoalView, PlanItem } from "@lati/contracts";
import { Link } from "@tanstack/react-router";
import { Check, CircleDashed, Network, PauseCircle, Play, RotateCcw, Sparkles, Target, X } from "lucide-react";
import { useState } from "react";
import { cx, STAGE_HINT, STAGES } from "../lib/format.ts";
import { rpc, useAction } from "../lib/rpc.ts";

export function GoalPanel({ view, overlay = false, onClose }: { view: GoalView; overlay?: boolean; onClose?: () => void }) {
  const { goal, plan, counts } = view;
  const stageIndex = STAGES.findIndex((s) => s.id === goal.stage);
  const steps = plan.filter((p) => p.needed && p.status !== "known");
  const knownItems = plan.filter((p) => p.status === "known");
  const skipped = plan.filter((p) => !p.needed && p.status !== "known");
  const editable = goal.stage === "plan" || goal.stage === "teach";
  const left = steps.filter((p) => p.status === "unknown" || p.status === "pending").length;
  // Before the plan, claim statements would give away the answers to Measure questions.
  const hidden = goal.stage === "draft" || goal.stage === "measure";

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

        {hidden && plan.length > 0 && (
          <div className="mt-5 rounded-xl border border-line bg-surface p-3.5 text-[12.5px] leading-relaxed text-ink-2">
            <span className="font-medium text-ink">{plan.length} ideas drafted.</span> You'll see them once measuring is done, so they don't give away the answers.
          </div>
        )}

        {!hidden && plan.length > 0 && (
          <div className="mt-5 grid grid-cols-3 gap-2">
            <Stat label="To learn" value={left} tone="text-ink" />
            <Stat label="Known" value={counts.known} tone="text-known" />
            <Stat label="Still to crack" value={counts.parked} tone="text-parked" />
          </div>
        )}

        {goal.stage === "plan" && <StartBox goalId={goal.id} left={left} />}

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

function suggestedEndDate(left: number): string {
  // About two ideas a day, at least three days out.
  const days = Math.max(3, Math.ceil(left / 2));
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function StartBox({ goalId, left }: { goalId: string; left: number }) {
  const [useDate, setUseDate] = useState(false);
  const [date, setDate] = useState(() => suggestedEndDate(left));
  const start = useAction((endDate: string | null) => rpc("goals.start", { goalId, endDate }));
  return (
    <div className="mt-5 rounded-xl border border-accent/30 bg-accent-soft/60 p-3.5">
      <p className="text-[13px] text-ink">
        {left === 0 ? "You already hold everything here." : `${left} ${left === 1 ? "idea" : "ideas"} to learn, premises first.`}
      </p>
      <p className="mt-1 text-[12px] text-ink-2">Mark what you already know, set aside what you don't need, then start.</p>
      <label className="mt-3 flex items-center gap-2 text-[12.5px] text-ink-2">
        <input type="checkbox" checked={useDate} onChange={(e) => setUseDate(e.target.checked)} className="accent-[var(--color-accent)]" />
        Aim for a date
        {useDate && (
          <input
            type="date"
            value={date}
            min={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setDate(e.target.value)}
            className="ml-auto rounded-md border border-line bg-surface px-1.5 py-0.5 text-[12px] text-ink"
          />
        )}
      </label>
      <button
        type="button"
        disabled={start.busy}
        onClick={() => void start.run(useDate ? date : null)}
        className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent py-2 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
      >
        <Play size={13} fill="currentColor" /> Start learning
      </button>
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
              <span className="inline-flex items-center gap-0.5 rounded-full bg-parked-soft px-1.5 text-[10.5px] text-parked" title="Found a missing piece">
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
          {status === "unknown" && item.role !== "target" && <RowButton onClick={() => void act.run("park")}>Set aside</RowButton>}
          {status === "parked" && <RowButton onClick={() => void act.run("unpark")}>Bring back</RowButton>}
        </div>
      )}
    </li>
  );
}

function RowButton({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-[11.5px] text-ink-2 transition hover:border-line-strong hover:text-ink">
      {children}
    </button>
  );
}
