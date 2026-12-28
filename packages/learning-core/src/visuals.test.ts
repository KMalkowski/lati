import { describe, expect, it } from "vitest";
import { visualFaults, visualFrom, visualOffers, visualRepairJob, withoutExamples } from "./visuals.ts";

const VISUAL = `<figure class="k-fig">
  <figcaption class="k-title">Growth on growth</figcaption>
  <svg class="k-stage" id="plot" role="img" aria-label="A curve" xmlns="http://www.w3.org/2000/svg"></svg>
  <label class="k-slider">Rate <input type="range" name="rate" min="0" max="10" value="5"></label>
</figure>
<script>
Lati.run({ draw(s) { const p = Lati.plot("#plot", { x: [0, 1], y: [0, 1] }); for (let i = 0; i < s.rate; i++) {} p.draw('<path class="k-line" fill="none" d=""/>'); return {}; } });
</script>`;

describe("finding the visual in a reply", () => {
  it("takes the fenced block that holds the figure, whatever the fence is called", () => {
    expect(visualFrom("```lati-html\n" + VISUAL + "\n```")).toBe(VISUAL);
    expect(visualFrom("Here it is.\n\n```html\n" + VISUAL + "\n```\n\nEnjoy.")).toBe(VISUAL);
    expect(visualFrom("```js\nconst a = 1;\n```\n\n```lati-html\n" + VISUAL + "\n```")).toBe(VISUAL);
  });

  it("takes a bare figure and script when the fence was left off", () => {
    expect(visualFrom("Sure:\n" + VISUAL + "\nDone.")).toBe(VISUAL);
  });

  it("finds nothing in words alone, or in a fence that never closes", () => {
    expect(visualFrom("A sentence shows this better than a picture.")).toBeNull();
    expect(visualFrom("```lati-html\n" + VISUAL)).toBeNull();
  });
});

describe("what a visual's text gives away", () => {
  const texts = (html: string) => visualFaults(html).map((p) => p.text).join("\n");

  it("passes a visual written with the kit", () => {
    expect(visualFaults(VISUAL)).toEqual([]);
  });

  it("stops at once when there is nothing to run", () => {
    for (const html of ["<p>Just words</p>", VISUAL.replace(/<script>[\s\S]*<\/script>/, ""), VISUAL.replace("Lati.run(", "start("), VISUAL + " ".repeat(60_001)]) {
      const found = visualFaults(html);
      expect(found).toHaveLength(1);
      expect(found[0]!.fatal).toBe(true);
    }
  });

  it("asks for own styles, colours, addresses and network calls to go, without calling the visual broken", () => {
    const styled = visualFaults(VISUAL.replace('class="k-stage"', 'class="k-stage" style="height:300px"'));
    expect(styled.map((p) => p.fatal)).toEqual([false]);
    expect(styled[0]!.text).toContain("style attribute");
    expect(texts(VISUAL.replace("p.draw(", "document.body.style.margin = 0; p.draw("))).toContain("style attribute");
    expect(texts(VISUAL.replace('fill="none"', 'stroke="#ff0000"'))).toContain("colours");
    expect(texts(VISUAL.replace('fill="none"', 'fill="red"'))).toContain("colours");
    expect(texts(VISUAL.replace("</figure>", '<img src="https://example.com/a.png"></figure>'))).toMatch(/<img>[\s\S]*web address/);
    expect(texts(VISUAL.replace("p.draw(", 'fetch("/x"); p.draw('))).toContain("Remove fetch");
  });
});

describe("what a lesson offers to show", () => {
  const offer = { type: "show", title: "Growth on growth", idea: "Interest earns interest." };
  const block = (data: unknown) => "```lati\n" + JSON.stringify(data) + "\n```";

  it("finds each offer, and nothing in other examples or broken blocks", () => {
    const text = ["Words.", block(offer), block({ type: "bars", title: "Time", unit: "min", items: [["A", 1], ["B", 2]] }), "```lati\n{not json\n```", block({ ...offer, idea: "x".repeat(601) })].join("\n\n");
    expect(visualOffers(text)).toEqual([{ title: offer.title, idea: offer.idea }]);
  });

  it("hands the drawing model the lesson's words without its examples", () => {
    expect(withoutExamples(["Before.", block(offer), "After."].join("\n\n"))).toBe("Before.\n\nAfter.");
  });
});

describe("the repair job", () => {
  it("hands back the first try with every problem found in it", () => {
    const job = visualRepairJob({ idea: "Interest compounds.", reply: "```lati-html\n" + VISUAL + "\n```", problems: [{ text: 'The slider "rate" changes nothing.', fatal: true }, { text: "Two labels overlap.", fatal: false }] });
    expect(job).toContain("Idea: Interest compounds.");
    expect(job).toContain(VISUAL);
    expect(job).toContain('- The slider "rate" changes nothing.\n- Two labels overlap.');
  });
});
