import type { BurndownView, Goal } from "@lati/contracts";
import { CalendarClock, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { addLocalDays, dayStartMs, latestGoalDay, localDay, shortDay as fmtDay, suggestedGoalDay } from "../lib/dates.ts";
import { cx } from "../lib/format.ts";
import { rpc, useAction } from "../lib/rpc.ts";

const H = 180;
const PAD = { top: 10, right: 34, bottom: 20, left: 22 };


/** Clean y-axis ticks: 0 to just at or above max, in 2–4 even steps, choosing the step that wastes least headroom. */
function ticks(max: number): number[] {
  if (max <= 6) return Array.from({ length: Math.max(1, max) + 1 }, (_, i) => i);
  const steps = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200, 250, 500];
  let best = Math.ceil(max / 4);
  let bestTop = Infinity;
  for (const s of steps) {
    const n = Math.ceil(max / s);
    if (n < 2 || n > 4) continue;
    if (n * s < bestTop) {
      bestTop = n * s;
      best = s;
    }
  }
  const out: number[] = [];
  for (let v = 0; v < max; v += best) out.push(v);
  out.push(out.at(-1)! + best);
  return out;
}

/** One line for where a goal stands: used in the card and in the chat header chip. A finished goal stays reached. */
export function burndownStatus(b: BurndownView, finished = false): string {
  if (finished) return b.parked > 0 ? `Goal reached, ${b.parked} still to crack` : "Goal reached. You did it.";
  // Nothing left only because the rest was set aside isn't a win (the spec: parking never looks like one).
  if (b.left === 0) return b.parked > 0 ? "Nothing left but what you set aside" : "Goal reached. You did it.";
  if (b.overdue) return "Your date has passed";
  if (b.ahead === null) return `${b.left} ${b.left === 1 ? "idea" : "ideas"} left`;
  if (b.ahead >= 1) return `${Math.floor(b.ahead)} ahead of the line`;
  // Within one idea either way reads "on the line" (deliberately forgiving), and both directions round down, so
  // the status never reads harsher than the chart.
  if (b.ahead > -1) return "Right on the line";
  return `${Math.floor(-b.ahead)} behind the line`;
}

/**
 * A later date to offer when you're behind: when you'd finish at the pace you've kept so far (net of anything
 * forgotten), or, with no pace yet, a suggestion from what's left. Null when there's nothing useful to offer
 * (that date isn't later than yours, or is past what a goal can aim for).
 */
export function catchUp(b: BurndownView, endDate: string | null): { day: string; why: string; short: string } | null {
  const now = new Date(b.now);
  const elapsed = Math.max(1, (now.getTime() - Date.parse(b.startedAt)) / 86_400_000);
  const pace = b.netLearned / elapsed;
  let day: string;
  let why: string;
  let short: string;
  if (pace > 0) {
    const days = Math.ceil(b.left / pace);
    day = addLocalDays(Math.max(0, days - 1), now); // today counts as a working day, as in the pace note
    why = `At your pace so far, the ${b.left} ${b.left === 1 ? "idea" : "ideas"} left would take about ${days} ${days === 1 ? "day" : "days"}.`;
    short = "at your pace so far";
  } else {
    day = suggestedGoalDay(b.left);
    why = `A suggestion from what's left: about two ideas a day.`;
    short = "about two a day";
  }
  // Past what a goal can aim for, or no later than now: nothing honest to offer; "Move date" is still there.
  if (day > latestGoalDay() || (endDate && day <= endDate)) return null;
  return { day, why, short };
}

/** "Reached Nov 29 · 4 days early" (or on the day, or after the date). */
function reachedHeading(reached: string, endDate: string | null): string {
  if (!endDate) return `Reached ${fmtDay(reached)}`;
  const early = Math.round((dayStartMs(endDate) - dayStartMs(reached)) / 86_400_000);
  const when = early > 0 ? `${early} ${early === 1 ? "day" : "days"} early` : early === 0 ? "on the day" : `${-early} ${early === -1 ? "day" : "days"} after your date`;
  return `Reached ${fmtDay(reached)} · ${when}`;
}

/** The goal's line against its target, with the status, pace and a one-click date change. */
export function BurndownCard({ goal, burndown }: { goal: Goal; burndown: BurndownView }) {
  const [editing, setEditing] = useState(false);
  // The editor starts at the saved date, or a suggestion if there's none or it has passed.
  const initial = () => (goal.endDate && goal.endDate >= localDay() ? goal.endDate : suggestedGoalDay(burndown.left));
  const [date, setDate] = useState(initial);
  // Follow the saved date when it changes elsewhere.
  useEffect(() => {
    if (!editing) setDate(initial());
  }, [goal.endDate, editing, burndown.left]);
  const save = useAction(async (endDate: string | null) => {
    await rpc("goals.setEndDate", { goalId: goal.id, endDate });
    setEditing(false);
  });
  const { left, today, daysLeft, overdue, parked } = burndown;
  // A finished goal stays reached; anything Practice brings back since is review (the line shows misses of ideas
  // the goal still needs; others are listed to refresh). Nothing left but set-aside work isn't done: keep the date.
  const finished = goal.stage === "done";
  const done = finished || (left === 0 && parked === 0);
  // Behind or past the date: offer the one-click move, calmly.
  const behind = !done && (overdue || (burndown.ahead !== null && burndown.ahead <= -1));
  const offer = behind ? catchUp(burndown, goal.endDate) : null;
  // Today counts as a working day: the line runs to the end of the end date.
  const workDays = (daysLeft ?? 0) + 1;

  // Calm, never alarming. A pace people can picture: "3 left, 10 days to go" until it's more than one a day.
  const note = done
    ? finished && burndown.review > 0
      ? `${burndown.review} to refresh in Practice.`
      : parked > 0
        ? "Ideas you set aside aren't counted as learned."
        : "Every idea in this goal is known."
    : left === 0
      ? `${parked}\u00a0set\u00a0aside, and they aren't counted as learned. Bring one back to keep going.`
      : [
        today > 0 ? `You learned ${today} today.` : null,
        overdue
          ? `${left} left. Move your date when you're ready; no rush.`
          : daysLeft === null
            ? "Only checked understanding moves the line."
            : daysLeft === 0
              ? `The date is today, ${left} left.`
              : left / workDays < 1
                ? `${left} left · ${workDays} ${workDays === 1 ? "day" : "days"} to go, today included.`
                : `About ${Math.round((left / workDays) * 10) / 10} a day to finish by ${fmtDay(goal.endDate!)}.`,
        // Setting work aside changes the gap too; say so, so it never reads as catching up.
        parked > 0 ? `${parked}\u00a0set\u00a0aside.` : null,
      ]
        .filter(Boolean)
        .join(" ");

  return (
    <section className="mt-5 rounded-xl border border-line bg-surface p-3.5" aria-labelledby={`progress-${goal.id}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 id={`progress-${goal.id}`} className="min-w-0 truncate text-[12px] font-medium whitespace-nowrap text-ink-2">
          {finished ? reachedHeading(localDay(new Date(burndown.reachedAt ?? burndown.now)), goal.endDate) : `Goal progress${goal.endDate ? ` · by ${fmtDay(goal.endDate)}` : ""}`}
        </h3>
        {!editing && !done && (
          <button
            type="button"
            onClick={() => {
              save.setError(null);
              setEditing(true);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-[11.5px] text-ink-2 transition hover:border-line-strong hover:text-ink"
          >
            <CalendarClock size={11} />
            {goal.endDate ? "Move date" : "Set a date"}
          </button>
        )}
      </div>
      <p className="mt-1.5 text-[14px] font-semibold text-ink">{burndownStatus(burndown, finished)}</p>
      <p className="mt-0.5 text-[12px] leading-snug text-ink-2">{note}</p>
      {offer && !editing && (
        <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <button
          type="button"
          disabled={save.busy}
          onClick={() => void save.run(offer.day)}
          className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-2 py-0.5 text-[12px] font-medium text-ink transition hover:bg-accent/20 disabled:opacity-60"
        >
          <CalendarClock size={11} /> Move to {fmtDay(offer.day)}
        </button>
          <span className="text-[11.5px] text-ink-3" title={offer.why}>
            {offer.short}
          </span>
        </div>
      )}
      {!editing && save.error && <p className="mt-1.5 text-[12px] text-warn">{save.error}</p>}
      {editing && (
        <div className="mt-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <input
              type="date"
              aria-label="New date"
              value={date}
              min={localDay()}
              max={latestGoalDay()}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-md border border-line bg-canvas px-1.5 py-0.5 text-[12px] text-ink outline-none focus:border-line-strong"
            />
            <button type="button" disabled={save.busy || !date} onClick={() => void save.run(date)} className="rounded-md bg-accent px-2 py-0.5 text-[12px] font-medium text-accent-ink disabled:opacity-60">
              {goal.endDate ? "Move" : "Set"}
            </button>
            {goal.endDate && (
              <button type="button" disabled={save.busy} onClick={() => void save.run(null)} className="text-[12px] text-ink-3 hover:text-ink disabled:opacity-60">
                No date
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                save.setError(null);
                setEditing(false);
              }}
              className="ml-auto text-[12px] text-ink-3 hover:text-ink"
            >
              Cancel
            </button>
          </div>
          {save.error && <p className="mt-1.5 text-[12px] text-warn">{save.error}</p>}
        </div>
      )}
      <Chart burndown={burndown} finished={finished} />
    </section>
  );
}

function Chart({ burndown, finished }: { burndown: BurndownView; finished: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(280);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const { days } = burndown;
  const hasTarget = days.some((d) => d.target !== null);
  const hasParked = burndown.parkedLine.some((p) => p.value > 0);
  const max = Math.max(1, burndown.startCount, burndown.startParked, ...burndown.leftLine.map((p) => p.value), ...burndown.parkedLine.map((p) => p.value), ...(burndown.targetLine ?? []).map((p) => Math.ceil(p.value)), Math.ceil(days.reduce((m, d) => Math.max(m, d.left ?? 0, d.target ?? 0, d.parked ?? 0), 0)));
  const yTicks = ticks(max);
  const top = yTicks.at(-1)!;
  const plotW = Math.max(40, w - PAD.left - PAD.right);
  const plotH = H - PAD.top - PAD.bottom;
  // Real time runs left to right: from the moment teaching started to the end of the last day. Each row sits
  // at the end of its day, and today's at the moment it was computed (rows may be sampled on long spans).
  const today = localDay(new Date(burndown.now));
  const t0 = Date.parse(burndown.startedAt);
  const t1 = Math.max(t0 + 1, dayStartMs(days.at(-1)!.day, 1));
  const times = days.map((d) => (d.day === today ? Date.parse(burndown.now) : dayStartMs(d.day, 1)));
  const xt = (ms: number) => PAD.left + ((Math.min(t1, Math.max(t0, ms)) - t0) / (t1 - t0)) * plotW;
  const x0 = xt(t0);
  const xEnd = xt(t1);
  const xi = (i: number) => xt(times[i]!);
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;

  // Your line steps exactly where what's left changed (so it hits zero right at "Reached", and never seems to
  // cross the target on a day it didn't).
  const leftPath = burndown.leftLine
    .map((p, j) => {
      const px = xt(Date.parse(p.at));
      return j === 0 ? `M${px},${y(p.value)}` : `H${px}V${y(p.value)}`;
    })
    .join("");
  // The target from its exact vertices: straight between changes, a step at each, zero from the end date on.
  const targetPath = burndown.targetLine ? burndown.targetLine.map((p, j) => `${j ? "L" : "M"}${xt(Date.parse(p.at))},${y(p.value)}`).join("") : "";
  const lastLeft = days.reduce((acc, d, i) => (d.left !== null ? i : acc), 0);
  const todayIndex = days.findIndex((d) => d.day === today);
  const todayShown = todayIndex >= 0 && todayIndex < days.length - 1;
  // One marker rule: "Reached" at the moment a finished goal was completed, otherwise "Today".
  const reachedMs = finished && burndown.reachedAt ? Date.parse(burndown.reachedAt) : null;
  const markX = reachedMs !== null ? xt(reachedMs) : todayShown ? xi(todayIndex) : null;
  const markAnchor = markX === null ? "middle" : markX < PAD.left + 18 ? "start" : markX > PAD.left + plotW - 18 ? "end" : "middle";
  // The still-to-crack band, stepped at the moments it changed (like your line), at least 3 px tall when there's any.
  const parkedArea = useMemo(() => {
    if (!hasParked) return null;
    const h = (v: number) => (v > 0 ? Math.min(y(v), y(0) - 3) : y(0));
    const pts = burndown.parkedLine;
    let edge = `M${xt(Date.parse(pts[0]!.at))},${h(pts[0]!.value)}`;
    for (const p of pts.slice(1)) edge += `H${xt(Date.parse(p.at))}V${h(p.value)}`;
    const area = `M${xt(Date.parse(pts[0]!.at))},${y(0)} ${edge.replace(/^M/, "L")} H${xt(Date.parse(pts.at(-1)!.at))}V${y(0)} Z`;
    return { edge, area };
  }, [burndown.parkedLine, hasParked, w, top, burndown.startedAt, burndown.now, t1]);

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left;
    let best = 0;
    days.forEach((_, i) => {
      if (Math.abs(xi(i) - px) < Math.abs(xi(best) - px)) best = i;
    });
    setHover(best);
  };
  const h = hover !== null ? days[hover]! : null;

  return (
    <div ref={box} className="relative mt-3">
      <svg width={w} height={H} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label="Ideas left each day against the target line">
        {/* A wide invisible target, under everything, so hovering anywhere over the plot works. */}
        <rect x={PAD.left} y={PAD.top} width={plotW} height={plotH} style={{ fill: "transparent" }} />
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={y(t)} y2={y(t)} style={{ stroke: "var(--color-line)", strokeWidth: 1 }} />
            <text x={PAD.left - 6} y={y(t) + 3.5} textAnchor="end" className="tabular-nums" style={{ fontSize: 10, fill: "var(--color-ink-2)" }}>
              {t}
            </text>
          </g>
        ))}
        {parkedArea && (
          <>
            <path d={parkedArea.area} style={{ fill: "var(--chart-parked)", opacity: 0.28 }} />
            <path d={parkedArea.edge} style={{ fill: "none", stroke: "var(--chart-parked)", strokeWidth: 1.5 }} />
          </>
        )}
        {targetPath && <path d={targetPath} style={{ fill: "none", stroke: "var(--color-ink-3)", strokeWidth: 1.5, strokeDasharray: "4 4" }} />}
        {markX !== null && (
          <>
            <line x1={markX} x2={markX} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: "var(--color-line-strong)", strokeWidth: 1 }} />
            <text x={markX} y={H - 5} textAnchor={markAnchor} style={{ fontSize: 10, fontWeight: 500, fill: "var(--color-ink)" }}>
              {reachedMs !== null ? "Reached" : "Today"}
            </text>
          </>
        )}
        {/* Drawn after the Today/Reached rule, so a label's halo masks the rule where they meet. */}
        {/* Missing pieces found: a small labelled ring at the moment the target stepped up for them, just after the
            step; without a date, or after it (the target stays at zero), on your line that day, as added work. */}
        {burndown.foundMarks.map((f) => {
          const ms = Date.parse(f.at);
          const onTarget = hasTarget && f.value > 0;
          // On the target at the moment it stepped up; otherwise on your stepped line at that exact moment.
          const leftAt = burndown.leftLine.reduce((v0, p) => (Date.parse(p.at) <= ms ? p.value : v0), burndown.startCount);
          const v = onTarget ? f.value : leftAt;
          const fx = xt(ms);
          // The label sits beside the ring (the target falls to the right, so its right side is clear), switching
          // sides near the right edge.
          const right = fx < PAD.left + plotW - 56;
          return (
            <g key={f.at}>
              <circle cx={fx} cy={y(v)} r={3.5} style={{ fill: "var(--color-surface)", stroke: "var(--color-ink-2)", strokeWidth: 1.5 }} />
              <text
                x={right ? fx + 6 : fx - 6}
                y={y(v) - 5 - 9 < 0 ? y(v) + 13 : y(v) - 5}
                textAnchor={right ? "start" : "end"}
                style={{ fontSize: 9.5, fill: "var(--color-ink-2)", stroke: "var(--color-surface)", strokeWidth: 3, paintOrder: "stroke", strokeLinejoin: "round" }}
              >
                +{f.count} found
              </text>
            </g>
          );
        })}
        <path d={leftPath} style={{ fill: "none", stroke: "var(--chart-left)", strokeWidth: 2, strokeLinejoin: "round", strokeLinecap: "round" }} />
        {/* The current value at the end of your line (not on a finished goal sitting at zero: "Reached" says it). */}
        {days[lastLeft]?.left !== null && !(finished && burndown.left === 0) && (
          <>
            <circle cx={xi(lastLeft)} cy={y(days[lastLeft]!.left!)} r={4} style={{ fill: "var(--chart-left)", stroke: "var(--color-surface)", strokeWidth: 2 }} />
            <text x={xi(lastLeft) + 7} y={y(days[lastLeft]!.left!) + 3.5} style={{ fontSize: 10.5, fontWeight: 600, fill: "var(--color-ink)", stroke: "var(--color-surface)", strokeWidth: 3, paintOrder: "stroke", strokeLinejoin: "round" }} className="tabular-nums">
              {days[lastLeft]!.left}
            </text>
          </>
        )}
        {/* Start and end dates, each dropped if the Today label would crowd it. */}
        {!(markX !== null && markX - x0 < 58) && (
          <text x={x0} y={H - 5} style={{ fontSize: 10, fill: "var(--color-ink-2)" }}>
            {fmtDay(days[0]!.day)}
          </text>
        )}
        {days.length > 1 && !(markX !== null && xEnd - markX < 58) && (
          <text x={xEnd} y={H - 5} textAnchor="end" style={{ fontSize: 10, fill: "var(--color-ink-2)" }}>
            {fmtDay(days.at(-1)!.day)}
          </text>
        )}
        {h && hover !== null && <line x1={xi(hover)} x2={xi(hover)} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: "var(--color-ink-3)", strokeWidth: 1, pointerEvents: "none" }} />}
      </svg>
      {h && hover !== null && (
        <div
          className="pointer-events-none absolute z-10 w-max rounded-lg border border-line-strong bg-raised px-2.5 py-1.5 text-[11.5px] shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
          style={xi(hover) < w / 2 ? { left: Math.max(0, xi(hover) - 24), top: -8, transform: "translateY(-100%)" } : { right: Math.max(0, w - xi(hover) - 24), top: -8, transform: "translateY(-100%)" }}
        >
          <div className="font-medium text-ink">{fmtDay(h.day)}</div>
          {h.left !== null && <TipRow swatch={<span className="h-[2px] w-3 rounded bg-[var(--chart-left)]" />} label="Left" value={h.left} />}
          {h.target !== null && <TipRow swatch={<span className="w-3 border-t-[1.5px] border-dashed border-ink-3" />} label="Target" value={Math.round(h.target * 10) / 10} />}
          {(h.parked ?? 0) > 0 && <TipRow swatch={<span className="size-2.5 rounded-[2px] border-t-[1.5px] border-[var(--chart-parked)] bg-[color-mix(in_srgb,var(--chart-parked)_40%,transparent)]" />} label="Still to crack" value={h.parked!} />}
          {h.found > 0 && (
            <div className="mt-0.5 flex items-center gap-1 text-ink-2">
              <Sparkles size={10} /> Found {h.found} missing {h.found === 1 ? "piece" : "pieces"}
            </div>
          )}
        </div>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-2">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-[2px] w-3.5 rounded bg-[var(--chart-left)]" /> Left
        </span>
        {hasTarget && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 border-t-[1.5px] border-dashed border-ink-3" /> Target
          </span>
        )}
        {hasParked && (
          <span className="inline-flex items-center gap-1.5" title="Ideas you set aside, and what's only needed through them">
            <span className="size-2.5 rounded-[2px] border-t-[1.5px] border-[var(--chart-parked)] bg-[color-mix(in_srgb,var(--chart-parked)_40%,transparent)]" /> Still to crack
          </span>
        )}
      </div>
      {/* The same numbers as a table, for screen readers. */}
      <table className="sr-only">
        <caption>Ideas left each day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Left</th>
            <th>Target</th>
            <th>Still to crack</th>
            <th>Found</th>
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <td>{d.day}</td>
              <td>{d.left ?? ""}</td>
              <td>{d.target === null ? "" : Math.round(d.target * 10) / 10}</td>
              <td>{d.parked ?? ""}</td>
              <td>{d.found || ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TipRow({ swatch, label, value }: { swatch: React.ReactNode; label: string; value: number }) {
  return (
    <div className={cx("mt-0.5 flex items-center gap-1.5 text-ink-2")}>
      {swatch}
      <span>{label}</span>
      <span className="ml-auto pl-3 font-medium text-ink tabular-nums">{value}</span>
    </div>
  );
}
