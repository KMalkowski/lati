import { useState } from "react";
import { Shuffle } from "lucide-react";
import { barScale, nearestPoint, type LessonVisual } from "../lib/visual.ts";

type Figure<K extends LessonVisual["type"]> = Extract<LessonVisual, { type: K }>;
const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 });
function tick(value: number) {
  return Math.abs(value) >= 1e5 || (value !== 0 && Math.abs(value) < 0.001)
    ? value.toExponential(2) : number.format(value);
}

export function Series({ data }: { data: Figure<"series"> }) {
  const { points, compare } = data;
  const [picked, pick] = useState(() => Math.floor(points.length / 2));
  const index = Math.min(picked, points.length - 1);
  const start = points[0]![0];
  const end = points.at(-1)![0];
  const values = points.map(([, y]) => y);
  const all = values.concat(compare?.values ?? []);
  const low = Math.min(...all);
  const high = Math.max(...all);
  const x = (i: number) => 100 * ((points[i]![0] - start) / (end - start));
  const y = (v: number) => high === low ? 50 : 100 * ((high - v) / (high - low));
  const ticks = low === high ? [low] : [high, (low + high) / 2, low];
  const inspect = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pick(nearestPoint(points, (event.clientX - rect.left) / rect.width));
  };
  const line = (ys: number[], secondary = false) => (
    <polyline points={ys.map((v, i) => x(i) + "," + y(v)).join(" ")} fill="none"
      stroke={secondary ? "var(--color-parked)" : "var(--color-accent)"} strokeWidth={secondary ? 2 : 2.5}
      strokeDasharray={secondary ? "5 5" : undefined} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
  );
  return <>
    <output className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] tabular-nums">
      <span>{data.x} <b>{points[index]![0]}</b></span>
      <span className="text-accent">● {data.y} <b>{values[index]}</b></span>
      {compare && <span className="text-parked">◆ {compare.name} <b>{compare.values[index]}</b></span>}
    </output>
    <div className="mt-6 mr-4 mb-7 ml-14">
      <div className="relative h-40 cursor-crosshair touch-pan-y select-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          inspect(e);
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse" && !e.buttons) return;
          inspect(e);
        }}>
        {ticks.map((v, i) => <div key={i} style={{ top: y(v) + "%" }} className="absolute w-full border-t border-line">
          <span className="absolute right-full -translate-y-1/2 pr-2 text-[11px] whitespace-nowrap text-ink-2 tabular-nums">{tick(v)}</span>
        </div>)}
        {low < 0 && high > 0 && <div style={{ top: y(0) + "%" }} className="absolute w-full border-t border-ink-2" />}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute size-full overflow-visible" role="img" aria-label={data.title}>
          {compare && line(compare.values, true)}
          {line(values)}
        </svg>
        <div className="absolute h-full border-l border-dashed border-accent" style={{ left: x(index) + "%" }} />
        {points.map(([a, b], i) => <span key={i} style={{ left: x(i) + "%", top: y(b) + "%" }}
          className={"absolute -translate-1/2 rounded-full bg-accent " + (i === index ? "size-3 ring-4 ring-accent/15" : "size-1.5")} title={a + ", " + b} />)}
        {compare && <span className="absolute size-2.5 -translate-1/2 rotate-45 bg-parked ring-2 ring-raised"
          style={{ left: x(index) + "%", top: y(compare.values[index]!) + "%" }} />}
        <div className="absolute top-full mt-2 flex w-full justify-between text-[11px] text-ink-2 tabular-nums"><span>{tick(start)}</span><span>{tick(end)}</span></div>
      </div>
    </div>
    <input type="range" min={0} max={points.length - 1} value={index} aria-label={data.x} aria-valuetext={String(points[index]![0])}
      onChange={(e) => pick(e.target.valueAsNumber)} className="ml-12 w-[calc(100%-56px)] cursor-pointer accent-accent" />
  </>;
}

export function Bars({ data }: { data: Figure<"bars"> }) {
  const { zero, widths } = barScale(data.items);
  return <div className="space-y-3">
    {data.items.map(([label, value], i) => <div key={i}>
      <div className="mb-1 flex justify-between gap-3 text-[13px]"><span>{label}</span><strong className="font-medium tabular-nums">{value} {data.unit}</strong></div>
      <div className="relative h-3 rounded-sm bg-line/60" aria-hidden>
        <span className="absolute inset-y-0 border-l border-ink-2" style={{ left: zero + "%" }} />
        <span className={"absolute inset-y-0 rounded-sm " + (value < 0 ? "bg-parked" : "bg-accent")}
          style={{ left: (value < 0 ? zero - widths[i]! : zero) + "%", width: widths[i] + "%" }} />
      </div>
    </div>)}
  </div>;
}

const sample = () => Array.from({ length: 100 }, () => Math.random() * 100);

export function Trials({ data }: { data: Figure<"trials"> }) {
  const [chance, setChance] = useState(data.chance);
  // Keep the random draws fixed while the learner varies the probability.
  const [draws, redraw] = useState(sample);
  const hits = draws.filter((draw) => draw < chance).length;
  return <div className="grid items-center gap-6 @min-[430px]:grid-cols-[1fr_180px]">
    <div>
      <label className="block text-[13px] text-ink-2">{data.event}
        <span className="mt-1 block font-reading text-3xl text-ink tabular-nums">{chance}% chance</span>
        <input type="range" min="0" max="100" value={chance} onChange={(e) => setChance(e.target.valueAsNumber)}
          className="my-3 w-full cursor-pointer accent-accent" />
      </label>
      <output className="block text-[13px] text-ink-2"><strong className="text-accent">{hits} of 100</strong> in this sample</output>
      <button type="button" className="mt-4 inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-accent-ink hover:bg-accent-hover" onClick={() => redraw(sample())}>
        <Shuffle size={14} /> Run 100 more
      </button>
    </div>
    <div aria-hidden className="mx-auto grid w-full max-w-[180px] grid-cols-10 gap-1">
      {draws.map((draw, i) => <span key={i} className={"aspect-square rounded-full " + (draw < chance ? "bg-accent" : "border border-edge")} />)}
    </div>
  </div>;
}
