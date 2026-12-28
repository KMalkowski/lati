import type { VisualProblem } from "@lati/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { LIMITS, tempDir } from "./test-support.ts";
import { FakeProvider } from "./test-tutor.ts";
import type { TurnRunner } from "./tutor.ts";
import { type VisualCheck, makeVisual } from "./visuals.ts";

const visual = (title: string) => `<figure class="k-fig"><figcaption class="k-title">${title}</figcaption><svg class="k-stage" id="plot"></svg></figure>\n<script>Lati.run({ draw() { return {}; } });</script>`;
const fenced = (html: string) => "```lati-html\n" + html + "\n```";
const fatal = (text: string): VisualProblem => ({ text, fatal: true });
const untidy = (text: string): VisualProblem => ({ text, fatal: false });

/** Each reply is one turn of the model; `found` is what the check says about each draft, by its title. */
function make(replies: string[], found: Record<string, VisualProblem[]> = {}, check?: VisualCheck) {
  const provider = new FakeProvider();
  provider.scripts = replies.map((reply) => async () => reply);
  const tutor: TurnRunner = { limits: () => LIMITS, run: (role, turn) => provider.runTurn({ ...turn, model: role, env: {} }) };
  const checked: string[] = [];
  const byTitle: VisualCheck = async (html) => {
    const title = /k-title">([^<]*)</.exec(html)![1]!;
    checked.push(title);
    return found[title] ?? [];
  };
  const made = Effect.runPromise(makeVisual({ tutor, cwd: tempDir(), check: check ?? byTitle }, { idea: "Interest compounds." }));
  return { made, provider, checked };
}

describe("writing a visual", () => {
  it("shows a first draft that passes the check, with no second turn", async () => {
    const { made, provider, checked } = make([fenced(visual("First"))]);
    const result = await made;
    expect(result.html).toBe(visual("First"));
    expect(result.drafts).toHaveLength(1);
    expect(provider.prompts).toEqual(["Idea: Interest compounds."]);
    expect(provider.inputs[0]).toMatchObject({ model: "tutor", tools: [], noWeb: true, ephemeral: true, resumeSessionId: null });
    expect(checked).toEqual(["First"]);
  });

  it("sends a draft with problems back once, with what was found, and shows the repair", async () => {
    const { made, provider } = make([fenced(visual("First")), fenced(visual("Second"))], { First: [fatal('The slider "rate" changes nothing.'), untidy("Two labels overlap.")] });
    const result = await made;
    expect(result.html).toBe(visual("Second"));
    expect(provider.prompts).toHaveLength(2);
    expect(provider.prompts[1]).toContain(visual("First"));
    expect(provider.prompts[1]).toContain('- The slider "rate" changes nothing.\n- Two labels overlap.');
    expect(result.drafts.map((d) => d.problems.length)).toEqual([2, 0]);
  });

  it("shows nothing when the repair is still broken, and never asks a third time", async () => {
    const { made, provider } = make([fenced(visual("First")), fenced(visual("Second"))], { First: [fatal("The script threw.")], Second: [fatal("The script threw.")] });
    const result = await made;
    expect(result.html).toBeNull();
    expect(result.drafts).toHaveLength(2);
    expect(provider.prompts).toHaveLength(2);
  });

  it("shows a repair that is only untidy, and keeps the first draft when the repair made things worse", async () => {
    const tidied = await make([fenced(visual("First")), fenced(visual("Second"))], { First: [fatal("The script threw.")], Second: [untidy("Two labels overlap.")] }).made;
    expect(tidied.html).toBe(visual("Second"));
    const worse = await make([fenced(visual("First")), fenced(visual("Second"))], { First: [untidy("Two labels overlap.")], Second: [fatal("The script threw.")] }).made;
    expect(worse.html).toBe(visual("First"));
    const noBetter = await make([fenced(visual("First")), fenced(visual("Second"))], { First: [untidy("Two labels overlap.")], Second: [untidy("A label is cut off."), untidy("Two labels overlap.")] }).made;
    expect(noBetter.html).toBe(visual("First"));
  });

  it("asks again when the reply holds no visual", async () => {
    const { made, provider, checked } = make(["A sentence shows this better.", fenced(visual("Second"))]);
    expect((await made).html).toBe(visual("Second"));
    expect(provider.prompts[1]).toContain("The reply holds no visual");
    expect(checked).toEqual(["Second"]);
  });

  it("doesn't run a draft that has nothing to run", async () => {
    const { made, checked } = make([fenced(visual("First").replace("Lati.run(", "start(")), fenced(visual("Second"))]);
    expect((await made).html).toBe(visual("Second"));
    expect(checked).toEqual(["Second"]);
  });

  it("goes by the written rules alone when the check itself fails", async () => {
    const result = await make([fenced(visual("First"))], {}, async () => {
      throw new Error("no window");
    }).made;
    expect(result.html).toBe(visual("First"));
    expect(result.drafts).toHaveLength(1);
  });
});
