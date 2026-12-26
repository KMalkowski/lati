import { useState } from "react";
import type { LessonVisual } from "../lib/visual.ts";
import { LessonFigure } from "./LessonFigure.tsx";

const examples: { name: string; question: string; visual: LessonVisual }[] = [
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
  </section>;
}
