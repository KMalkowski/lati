import { useState } from "react";
import type { LessonVisual } from "../lib/visual.ts";
import { LessonFigure } from "./LessonFigure.tsx";
import { GeneratedVisuals, VisualLab } from "./VisualLab.tsx";
import growth from "../../../../prototypes/visuals/growth.html?raw";
import search from "../../../../prototypes/visuals/search.html?raw";
import vectors from "../../../../prototypes/visuals/vectors.html?raw";
import flips from "../../../../prototypes/visuals/flips.html?raw";

// The samples are whole pages, so they open by themselves. In a lesson the tutor writes only the figure and its script.
const kit = (name: string, page: string): { name: string; question: string; visual: LessonVisual } => {
  const html = page.slice(page.indexOf("<figure"));
  return { name, question: "Written with the visual kit, the way the tutor would write it.", visual: { type: "html", title: /k-title">([^<]+)</.exec(html)?.[1] ?? name, html } };
};

const SLOPE = `<title>How steep is the line?</title>
<style>
  .wrap { display: grid; gap: 14px; }
  svg { display: block; width: 100%; height: auto; border-radius: 12px; background: var(--color-canvas); }
  :root[data-fullscreen] svg { max-height: calc(100vh - 120px); }
  label { display: flex; align-items: center; gap: 12px; }
  input { flex: 1; min-width: 0; accent-color: var(--color-accent); }
  output { min-width: 5ch; text-align: right; font-variant-numeric: tabular-nums; }
  p { margin: 0; color: var(--color-ink-2); }
</style>
<div class="wrap">
  <svg viewBox="0 0 320 170" role="img" aria-label="A line through the corner of a grid">
    <path d="M20 150H310M40 160V10" fill="none" stroke="var(--color-line-strong)" />
    <path id="step" fill="none" stroke="var(--color-ink-2)" stroke-dasharray="4 4" />
    <line id="line" x1="40" y1="150" stroke="var(--color-accent)" stroke-width="3" stroke-linecap="round" />
  </svg>
  <label>Slope <input id="slope" type="range" min="-1" max="3" step="0.25" value="1"> <output id="value"></output></label>
  <p id="words"></p>
</div>
<script>
  const slope = document.getElementById("slope");
  function draw() {
    const m = Number(slope.value);
    const line = document.getElementById("line");
    line.setAttribute("x2", 40 + 4.5 * 60);
    line.setAttribute("y2", 150 - m * 4.5 * 60);
    document.getElementById("step").setAttribute("d", "M40 150H100V" + (150 - m * 60));
    document.getElementById("value").textContent = m.toFixed(2);
    document.getElementById("words").textContent = m === 0 ? "Flat: one step right, no change in height."
      : "One step right, " + Math.abs(m) + (m > 0 ? " up." : " down.");
  }
  slope.addEventListener("input", draw);
  draw();
</script>
`;

const examples: { name: string; question: string; visual: LessonVisual }[] = [
  kit("Compound", growth),
  kit("Search", search),
  kit("Vectors", vectors),
  kit("Flips", flips),
  {
    name: "Slope",
    question: "Drag the slider. What happens to the dashed step when the slope goes below zero?",
    visual: { type: "html", title: "How steep is the line?", html: SLOPE },
  },
  {
    name: "Growth",
    question: "Start at one. Which grows faster at first, adding two or doubling? Drag across the chart to find when the lead changes.",
    visual: {
      type: "series", title: "Two ways to grow", x: "Round", y: "Add two",
      points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [6, 13]],
      compare: { name: "Double", values: [1, 2, 4, 8, 16, 32, 64] },
    },
  },
  {
    name: "Chance",
    question: "A fair coin has a 50% chance of heads. Does every batch of 100 flips give exactly 50 heads? Run a few batches, then try a biased coin.",
    visual: { type: "trials", title: "Flip a coin 100 times", event: "Heads", chance: 50 },
  },
  {
    name: "Sorting",
    question: "Compare neighboring values and swap them if the larger one is on the left. How far can the largest value travel in one pass?",
    visual: {
      type: "trace", title: "One pass of bubble sort", labels: ["First", "Second", "Third", "Fourth"],
      steps: [
        ["Start", "The largest value is at the front."],
        ["Compare 7 and 2", "7 is larger, so the two values swap places."],
        ["Compare 7 and 5", "Swap again. The largest value moves another place to the right."],
        ["Compare 7 and 3", "7 reaches its final position. The middle two values still need another pass."],
      ],
      frames: [["7", "2", "5", "3"], ["2", "7", "5", "3"], ["2", "5", "7", "3"], ["2", "5", "3", "7"]],
    },
  },
  {
    name: "Connections",
    question: "Everyone shakes hands once with everyone else. Predict the number of new handshakes before you add a person.",
    visual: { type: "pairs", title: "How many handshakes?" },
  },
];

export function SampleLab() {
  const [index, pick] = useState(0);
  const example = examples[index]!;
  return <section className="mt-8">
    <h2 className="mb-3 font-reading text-2xl">Try a sample experiment</h2>
    <div className="flex flex-wrap gap-1">
      {examples.map(({ name }, i) => <button key={name} type="button" aria-pressed={i === index} onClick={() => pick(i)}
        className="rounded-lg px-3 py-1.5 text-[13px] text-ink-2 hover:bg-raised aria-pressed:bg-accent-soft aria-pressed:text-accent">{name}</button>)}
    </div>
    <p className="mt-4 max-w-prose text-[15px] leading-relaxed">{example.question}</p>
    <LessonFigure key={index} data={example.visual} />
    {(import.meta.env.DEV || import.meta.env.VITE_VISUAL_LAB === "1") && <><GeneratedVisuals /><VisualLab sample={SLOPE} /></>}
  </section>;
}
