import { useState } from "react";
import { ArrowLeft, ArrowRight, RotateCcw } from "lucide-react";
import { pairDiagram, type LessonVisual } from "../lib/visual.ts";
import { Bars, Series, Trials } from "./Experiments.tsx";
import { HtmlFigure } from "./HtmlFigure.tsx";
import { VisualOffer } from "./VisualOffer.tsx";

export function LessonFigure({ data }: { data: LessonVisual }) {
  if (data.type === "pairs") return <PairFigure title={data.title} />;
  if (data.type === "html") return <HtmlFigure data={data} />;
  if (data.type === "show") return <VisualOffer data={data} />;
  return (
    <figure className="@container my-6 rounded-2xl bg-raised p-5 text-[14px] break-words">
      <figcaption className="mb-4 font-reading text-[23px] leading-tight tracking-tight">{data.title}</figcaption>
      {data.type === "series" ? <Series data={data} />
        : data.type === "bars" ? <Bars data={data} />
        : data.type === "trials" ? <Trials data={data} />
        : data.type === "compare" ? (
          <dl className="grid gap-3 @min-[400px]:grid-cols-2">
            {data.steps.map(([name, description], i) => <div key={i} className="rounded-xl bg-canvas p-4">
              <dt className="mb-1 font-medium text-accent">{name}</dt>
              <dd className="selectable leading-relaxed">{description}</dd>
            </div>)}
          </dl>
        ) : <Steps data={data} />}
    </figure>
  );
}

function Steps({ data }: { data: Extract<LessonVisual, { steps: [string, string][] }> }) {
  const { steps } = data;
  const [picked, pick] = useState(0);
  const index = Math.min(picked, steps.length - 1);
  const last = index === steps.length - 1;
  return <>
    <div className="flex items-center">
      {steps.map(([name], i) => <div key={i} className={i ? "flex min-w-0 flex-1 items-center" : ""}>
        {i > 0 && <span className={"h-px flex-1 " + (i <= index ? "bg-accent" : "bg-line-strong")} />}
        <button type="button" aria-label={`Step ${i + 1}, ${name}`} aria-pressed={i === index} title={name}
          className={"size-6 shrink-0 rounded-full border text-xs hover:border-accent aria-pressed:bg-accent aria-pressed:text-accent-ink " + (i <= index ? "border-accent text-accent" : "border-line-strong text-ink-2")}
          onClick={() => pick(i)}>{i + 1}</button>
      </div>)}
    </div>
    <div aria-live="polite" className="selectable mt-4 leading-relaxed">
      {data.type === "trace" && <dl className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,100px),1fr))] gap-2">
        {data.labels.map((label, i) => {
          const value = data.frames[index]![i];
          const previous = data.frames[index - 1]?.[i];
          const changed = previous !== undefined && value !== previous;
          return <div key={i} className={"rounded-lg border p-3 " + (changed ? "border-accent bg-accent-soft" : "border-transparent bg-canvas")}>
            <dt className="text-xs text-ink-2">{label}</dt>
            <dd className="mt-1 font-mono text-[15px] break-all">
              {changed && <><span className="text-ink-2 line-through">{previous}</span> → </>}
              <strong className={changed ? "text-accent" : "font-medium"}>{value}</strong>
            </dd>
          </div>;
        })}
      </dl>}
      <h3 className="font-medium text-accent">{steps[index]![0]}</h3>
      <p className="mt-1">{steps[index]![1]}</p>
    </div>
    <div className="mt-4 flex justify-between text-[13px]">
      <button type="button" className="inline-flex items-center gap-1 text-ink-2 disabled:opacity-40" disabled={!index} onClick={() => pick(index - 1)}><ArrowLeft size={14} /> Previous</button>
      <button type="button" className="inline-flex items-center gap-1 font-medium text-accent" onClick={() => pick(last ? 0 : index + 1)}>
        {last ? <>Restart <RotateCcw size={14} /></> : <>Next step <ArrowRight size={14} /></>}
      </button>
    </div>
  </>;
}

export function PairFigure({ title }: { title: string }) {
  const [count, setCount] = useState(5);
  const { people, links } = pairDiagram(count);
  const total = links.length;
  return (
    <figure className="@container my-6 rounded-2xl bg-raised p-5">
      <div className="grid items-center gap-5 @min-[460px]:grid-cols-[1.2fr_1fr]">
        <div>
          <figcaption className="font-reading text-[25px] leading-tight tracking-tight">{title}</figcaption>
          <p className="mt-2 text-[14px] leading-relaxed text-ink-2">
            Each line connects two people. The solid dot is the newest person. How many pairs does each new person add?
          </p>
          <div className="mt-4 flex items-center gap-3 text-[13px]">
            <button type="button" className="rounded-lg bg-accent px-3.5 py-2 font-medium text-accent-ink"
              onClick={() => setCount(count === 8 ? 3 : count + 1)}>
              {count === 8 ? "Start with three" : "Add a person +"}
            </button>
            <button type="button" className="rounded-lg px-2 py-2 text-ink-2 hover:text-ink hover:underline" onClick={() => setCount(5)}>Reset</button>
          </div>
        </div>
        <div className="text-center">
          <svg className="mx-auto h-44 w-full" viewBox="0 0 200 200" role="img" aria-label="Thick lines connect the newest person to each other person.">
            {links.map(({ person, other, added }, i) => (
              <line key={i} x1={person.x} y1={person.y} x2={other.x} y2={other.y}
                stroke={added ? "var(--color-accent)" : "var(--color-ink-2)"} strokeWidth={added ? 3 : 1.25} />
            ))}
            {people.map(({ x, y }, i) => {
              const latest = i === count - 1;
              return <circle key={i} cx={x} cy={y} r={latest ? 9 : 6} strokeWidth={2}
                stroke={latest ? "var(--color-accent)" : "var(--color-ink)"} fill={latest ? "var(--color-accent)" : "var(--color-raised)"} />;
            })}
          </svg>
          <output className="text-[13px] text-ink-2 tabular-nums">{count} people · {total} pairs · {count - 1} new</output>
        </div>
      </div>
    </figure>
  );
}
