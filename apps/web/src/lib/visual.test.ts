import { DEFAULT_PROMPTS } from "../../../../packages/learning-core/src/prompts.ts";
import { describe, expect, it } from "vitest";
import { barScale, hasBirthdayExample, HTML_LIMIT, HTML_REJECTED, lessonParts, lessonVisuals, nearestPoint, pairDiagram, parseHtmlVisual, parseVisual } from "./visual.ts";

describe("lesson illustrations", () => {
  const visual = { type: "series", title: "Speed", x: "s", y: "m", points: [[0, 0], [1, 3]] };
  it("keeps the surrounding lesson and works after streaming finishes", () => {
    const start = "Before\n```lati\n" + JSON.stringify(visual);
    expect(lessonParts(start)).toEqual([start]);
    expect(lessonParts(start, true)).toEqual(["Before\nPreparing an example…"]);
    expect(lessonParts(start + "\n```\nAfter")).toEqual(["Before\n", visual, "\nAfter"]);
  });
  it("rejects malformed, unordered and unbounded data", () => {
    for (const points of [[[0,0]], [[0,0],[0,2]], [[1,1],[0,1]], [[0,0],[1,"2"]], [[0,0],[1,1e100]]]) {
      expect(parseVisual(JSON.stringify({ ...visual, points }))).toBeNull();
    }
    expect(parseVisual('{"type":"script","title":"Run"}')).toBeNull();
    expect(parseVisual("invalid")).toBeNull();
  });
  it("supports steps and comparisons with plain labels", () => {
    for (const type of ["steps", "compare"]) {
      const data = { type, title: "Storage", steps: [["RAM", "Fast"], ["Disk", "Durable"]] };
      expect(parseVisual(JSON.stringify(data))).toEqual(data);
      expect(parseVisual(JSON.stringify({ ...data, steps: [[1,2], [3,4]] }))).toBeNull();
    }
  });
});

describe("tutor-written pages", () => {
  const html = '<title>Slope of a line</title>\n<input type="range" id="m">\n<script>document.title = `x`;</script>';
  const fenced = "Before\n```lati-html\n" + html + "\n```\nAfter";

  it("takes a closed block out of the lesson and names it by its title", () => {
    expect(lessonParts(fenced)).toEqual(["Before\n", { type: "html", title: "Slope of a line", html: html + "\n" }, "\nAfter"]);
    expect(lessonParts('```lati-html\n<figure class="k-fig"><figcaption class="k-title">Growth on growth</figcaption></figure>\n```')[0]).toMatchObject({ title: "Growth on growth" });
    expect(parseHtmlVisual("<p>Hi</p>")?.title).toBe("Interactive visual");
    expect(lessonVisuals(fenced)).toHaveLength(1);
  });

  it("never shows markup while the block streams in", () => {
    for (let end = 0; end <= fenced.length; end++) {
      const text = lessonParts(fenced.slice(0, end), true).filter((part) => typeof part === "string").join("");
      expect(text, `after ${end} characters`).not.toMatch(/<|script|range/);
    }
    expect(lessonParts("Before\n```lati-html\n<p>Hal", true)).toEqual(["Before\nPreparing a visual…"]);
  });

  it("replaces a block that is too large, empty or cut off with a short note", () => {
    const large = "```lati-html\n" + "x".repeat(HTML_LIMIT + 1) + "\n```";
    expect(lessonParts("Before\n" + large + "\nAfter")).toEqual(["Before\n", HTML_REJECTED, "\nAfter"]);
    expect(lessonParts("```lati-html\n \n```")).toEqual([HTML_REJECTED]);
    expect(lessonParts("Before\n```lati-html\n<p>Half")).toEqual(["Before\n" + HTML_REJECTED]);
  });

  it("leaves the fixed figures working next to it", () => {
    const series = { type: "series", title: "Speed", x: "s", y: "m", points: [[0, 0], [1, 3]] };
    const parts = lessonParts("```lati\n" + JSON.stringify(series) + "\n```\n" + fenced);
    expect(parts.filter((part) => typeof part !== "string").map((part) => part.type)).toEqual(["series", "html"]);
  });
});

describe("pair experiment", () => {
  it("accepts a title and ignores supplied diagram geometry", () => {
    expect(parseVisual('{"type":"pairs","title":"Pair up","count":1e9}')).toEqual({ type: "pairs", title: "Pair up" });
    expect(parseVisual('{"type":"pairs"}')).toBeNull();
  });

  it("connects each pair once, with a new link to every previous person", () => {
    for (let n = 3; n <= 8; n++) {
      const { people, links } = pairDiagram(n);
      expect(links).toHaveLength(n * (n - 1) / 2);
      expect(links.filter((l) => l.added).map((l) => l.other)).toEqual(people.slice(0, -1));
      for (const { person, other } of links) expect(people.indexOf(person)).toBeGreaterThan(people.indexOf(other));
      expect(new Set(links.map((l) => [people.indexOf(l.person), people.indexOf(l.other)].join("-"))).size).toBe(links.length);
    }
  });

  it("recognizes earlier birthday explanations without duplicating structured examples", () => {
    const example = "Two people share a birthday. With four friends we can compare six pairs.";
    expect(hasBirthdayExample(example)).toBe(true);
    expect(hasBirthdayExample("A pair of people share a birthday.")).toBe(false);
    expect(hasBirthdayExample("Compare pairs of hashes for a collision.")).toBe(false);
    expect(hasBirthdayExample(example + "\n```lati\n")).toBe(false);
  });
});

describe("interactive lesson data", () => {
  it("can render every example sent to the tutor", () => {
    const examples = DEFAULT_PROMPTS.core.body.split("## Interactive examples")[1]!.split("## Cards")[0]!.split("\n").filter((line) => line.startsWith("{"));
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) expect(parseVisual(example), example).not.toBeNull();
  });

  const read = (data: unknown) => parseVisual(JSON.stringify(data));
  it("takes an offer to draw an idea, and doesn't count it as a figure until it is drawn", () => {
    const offer = { type: "show", title: "Growth on growth", idea: "Interest earns interest." };
    expect(read(offer)).toEqual(offer);
    expect(read({ ...offer, idea: "" })).toBeNull();
    expect(read({ ...offer, idea: "x".repeat(601) })).toBeNull();
    expect(lessonVisuals("```lati\n" + JSON.stringify(offer) + "\n```")).toEqual([]);
  });

  it("keeps a second curve aligned to the first", () => {
    const data = { type: "series", title: "Rates", x: "Time", y: "A", points: [[0, 0], [1, 1]], compare: { name: "B", values: [0, 3] } };
    expect(read(data)).toEqual(data);
    for (const values of [[1], [1, 2, 3], [0, null], [3, "4"], [1, 1e17]]) {
      expect(read({ ...data, compare: { name: "B", values } })).toBeNull();
    }
  });

  it("finds the closest sample on irregular and negative x axes", () => {
    const points: [number, number][] = [[-10, 4], [-9, 2], [20, 1]];
    expect([-.1, .1, .4, .6, 1.1].map((x) => nearestPoint(points, x))).toEqual([0, 1, 1, 2, 2]);
  });

  it("keeps zero in view for negative, positive and flat bars", () => {
    const data = { type: "bars", title: "Change", unit: "m", items: [["A", -1], ["B", 3]] };
    expect(read(data)).toEqual(data);
    expect(read({ ...data, items: [["A", -1], ["B", "3"]] })).toBeNull();
    expect(barScale([["A", -1], ["B", 3]])).toEqual({ zero: 25, widths: [25, 75] });
    expect(barScale([["A", 0], ["B", 0]]).widths).toEqual([0, 0]);
    expect(barScale([["A", -4], ["B", -2]])).toEqual({ zero: 100, widths: [100, 50] });
  });

  it("accepts only whole percentages", () => {
    const trial = { type: "trials", title: "Chance", event: "Red" };
    for (const chance of [0, 50, 100]) expect(read({ ...trial, chance })).toEqual({ ...trial, chance });
    for (const chance of [-1, 0.1, 101, "50", null]) expect(read({ ...trial, chance })).toBeNull();
  });

  it("requires one complete snapshot per step", () => {
    const trace = { type: "trace", title: "Swap", labels: ["a", "b"], steps: [["Start", "Before"], ["Swap", "After"]], frames: [["1", "2"], ["2", "1"]] };
    expect(read(trace)).toEqual(trace);
    for (const frames of [[], [["1", "2"]], [["1", "2"], ["2"]], [["1", "2"], [{}, "1"]]]) {
      expect(read({ ...trace, frames })).toBeNull();
    }
  });

  it("indexes only valid visuals and recognizes legacy examples", () => {
    const pairs = { type: "pairs", title: "Connections" };
    expect(lessonVisuals("Intro\n```lati\n" + JSON.stringify(pairs) + "\n```\n```lati\n{}\n```")).toEqual([pairs]);
    expect(lessonVisuals("Two people share a birthday. Compare all pairs.")[0]?.type).toBe("pairs");
  });
});
