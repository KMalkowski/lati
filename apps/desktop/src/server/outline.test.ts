import { describe, expect, it } from "vitest";
import { type LatiApp } from "./app.ts";
import { idle, sleep, until } from "./test-support.ts";
import { aborted, CAPSTONE, milestone, type MilestoneSpec, outcome, partsOf, type Script, setup, treeGoal, WORDS } from "./test-tutor.ts";

describe("shaping a goal: the tutor's reading and question, replies, one name", () => {
  const twoMilestones = [milestone("a", "Alpha"), milestone("b", "Beta", ["a"])];
  const outlineWith =
    (extra: Record<string, unknown>, ms: MilestoneSpec[] = twoMilestones, subject = "Subject S"): Script =>
    async ({ call }) => {
      await call("set_outline", { subject, capstone: CAPSTONE, milestones: ms, ...extra });
      return "";
    };
  const goalOf = (app: LatiApp, chatId: string) => app.repo.goal(app.repo.chat(chatId)!.goalId!)!;

  it("asks for the tutor's words before Start: a reading, a question on the first outline, replies only with a question, a short subject", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call }) => {
      const base = { subject: "Subject S", capstone: CAPSTONE, milestones: twoMilestones };
      await expect(call("set_outline", base)).rejects.toThrow(/Add reading/);
      await expect(call("set_outline", { ...base, reading: WORDS.reading })).rejects.toThrow(/Ask your question/);
      await expect(call("set_outline", { ...base, ...WORDS, subject: "A subject named in far more words than any goal title needs" })).rejects.toThrow(/48 characters/);
      await call("set_outline", { ...base, ...WORDS, replies: ["Almost nothing", "Most of it"] });
      return "";
    });
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goal = goalOf(app, chatId);
    expect(goal.outline).toMatchObject({ reading: WORDS.reading, question: WORDS.question, replies: ["Almost nothing", "Most of it"] });
    expect(partsOf(app, chatId).find((p) => p.type === "outline")).toMatchObject({ outline: { reading: WORDS.reading, question: WORDS.question } });

    provider.scripts.push(async ({ call }) => {
      await expect(call("set_outline", { subject: "Subject S", capstone: CAPSTONE, milestones: twoMilestones, reading: "Dropped nothing.", replies: ["Yes"] })).rejects.toThrow(/Replies answer a question/);
      await call("set_outline", { subject: "Subject S", capstone: CAPSTONE, milestones: [...twoMilestones, milestone("c", "Gamma")], reading: "Added Gamma, as you asked." });
      return "";
    });
    app.engine.send(chatId, "add gamma");
    await idle(app, chatId);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "Added Gamma, as you asked." });
    expect(goalOf(app, chatId).outline!.question).toBeUndefined();

    app.engine.startOutline(goal.id, 2, ["a", "b", "c"]);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "Added Gamma, as you asked." });
  });

  it("doesn't force a second question after a clarifying one was answered", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async () => "Which part of S do you mean?");
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    provider.scripts.push(outlineWith({ reading: "You meant the practical part, so it starts there." }));
    app.engine.send(chatId, "the practical part");
    await idle(app, chatId);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "You meant the practical part, so it starts there." });
  });

  it("names the goal by its subject while the chat keeps a title Lati gave it, never over the learner's own", async () => {
    const { app, provider, events } = setup();
    const long = "I want to learn S properly, from the ground up, because my job needs it and I keep running into it every week";
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal(long);
    expect(app.repo.chat(chatId)!.title).toBe(`${long.slice(0, 77)}…`);
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject S");
    expect(events.some((e) => e.type === "chats.changed")).toBe(true);
    provider.scripts.push(outlineWith({ reading: "Narrowed it." }, twoMilestones, "Subject S, narrowed"));
    app.engine.send(chatId, "narrow it");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject S, narrowed");
    provider.scripts.push(async ({ call }) => {
      app.repo.renameChat(chatId, "My S");
      await call("set_outline", { subject: "Subject T", capstone: CAPSTONE, milestones: twoMilestones, reading: "Changed the subject." });
      return "";
    });
    app.engine.send(chatId, "make it T");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("My S");
    expect(goalOf(app, chatId).outline!.subject).toBe("Subject T");
  });

  it("never renames after Start: adding milestones keeps the name", async () => {
    const { app, provider } = setup();
    const { chatId, goalId } = await treeGoal(app, provider, "Learn S", twoMilestones);
    expect(app.repo.chat(chatId)!.title).toBe("The subject");
    app.repo.renameChat(chatId, "Learn S");
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("set_outline", { subject: "Another subject", capstone: CAPSTONE, milestones: [...twoMilestones, milestone("c", "Gamma")] });
      return "";
    });
    app.engine.addMilestones(goalId, "add gamma");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Learn S");
  });

  it("tells the outline job what the card asked and what was unticked on it, while that card is current", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    let prompt = "";
    // It fails first: the retry still has the card's state.
    provider.scripts.push(async () => {
      throw new Error("boom");
    }, async ({ input }) => {
      prompt = input.prompt;
      return "Nothing changes: the basics stay as quick checks.";
    });
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: ["b", "zz"] });
    await idle(app, chatId);
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(prompt).toContain(`You asked: "${WORDS.question}"`);
    expect(prompt).toContain(`You told them: ${WORDS.reading}`);
    expect(prompt).toContain("They unticked: Beta. If you rewrite the outline, drop those");
    expect(prompt).toContain("Their message: Most of it");

    provider.scripts.push(outlineWith({ reading: "Added Gamma." }, [...twoMilestones, milestone("c", "Gamma")]));
    app.engine.send(chatId, "add gamma", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      return "Fine.";
    });
    app.engine.send(chatId, "ok", { revision: 1, leftOut: ["a"] });
    await idle(app, chatId);
    expect(prompt).not.toContain("You asked");
    expect(prompt).not.toContain("They unticked");
  });

  it("carries what was said while shaping into later jobs: the tutor's words and the learner's settled replies, not the first message twice or a failed one", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // A reply whose step fails doesn't count.
    provider.scripts.push(async () => {
      throw new Error("boom");
    });
    app.engine.send(chatId, "I only want the theory");
    await idle(app, chatId);
    provider.scripts.push(outlineWith({ reading: "You know most of it, so the basics are quick checks." }));
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 2, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("Goal: Learn S\nWhile shaping it, before Start:");
    expect(expandPrompt).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(expandPrompt).toContain("They: Most of it");
    expect(expandPrompt).toContain("You: You know most of it, so the basics are quick checks.");
    expect(expandPrompt).toContain("Subject: Subject S");
    expect(expandPrompt).not.toContain("only want the theory");
    expect(expandPrompt).not.toContain("They: Learn S");
    expect(expandPrompt).not.toContain("They: Start:");
  });

  it("keeps the rest of the shaping when one reply is very long (clipped, never the whole brief lost)", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async () => "Noted: the list already fits that.");
    app.engine.send(chatId, `Here is my job description: ${"x".repeat(1200)}`, { revision: 1, leftOut: [] });
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("They: Here is my job description: xxx");
    expect(expandPrompt).toContain("…");
    expect(expandPrompt).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(expandPrompt).toContain("You: Noted: the list already fits that.");
  });

  it("never tells the tutor a message answered a question its writer hadn't seen yet", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    // Typed while the first outline is still being written: no card yet.
    app.engine.send(chatId, "Actually I use Python");
    let prompt = "";
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      return "Python examples it is.";
    });
    await idle(app, chatId);
    expect(prompt).toContain("Their message: Actually I use Python");
    expect(prompt).not.toContain("You asked");
    expect(prompt).not.toContain("You told them");
  });

  it("stops repeating the card's question once a reply to it was answered", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const prompts: string[] = [];
    provider.scripts.push(async ({ input }) => {
      prompts.push(input.prompt);
      return "Then the list stays: Measure will skip what you hold.";
    });
    provider.scripts.push(async ({ input }) => {
      prompts.push(input.prompt);
      return "Motion fits under the second part.";
    });
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    app.engine.send(chatId, "add motion", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    expect(prompts[0]).toContain("You asked:");
    expect(prompts[1]).not.toContain("You asked:");
    expect(prompts[1]).toContain(`You told them: ${WORDS.reading}`);
  });

  it("keeps a goal's own title when another goal already goes by its subject", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const first = app.engine.createGoal("Learn S");
    await idle(app, first);
    expect(app.repo.chat(first)!.title).toBe("Subject S");
    provider.scripts.push(outlineWith(WORDS));
    const second = app.engine.createGoal("Learn S again, the practical side");
    await idle(app, second);
    expect(app.repo.chat(second)!.title).toBe("Learn S again, the practical side");
  });

  it("fixes the brief at Start and leaves out an answer the learner stopped halfway", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ say, signal }) => {
      await say("Half of an answer about");
      await aborted(signal);
      return "";
    });
    app.engine.send(chatId, "what about mobile?", { revision: 1, leftOut: [] });
    await until(() => provider.prompts.length === 2);
    await sleep(20);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.undoneUserMessageIds(chatId).size).toBe(1);
    expect(partsOf(app, chatId).some((p) => p.type === "text" && p.text.includes("Half of an answer"))).toBe(true);
    provider.scripts.push(async () => "");
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    const brief = app.repo.goal(goalId)!.outline!.brief!;
    expect(brief).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(brief).not.toContain("Half of an answer");
    expect(brief).not.toContain("what about mobile");
  });

  it("follows the subject past a draft whose subject another goal had taken", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS, twoMilestones, "Subject taken"));
    const other = app.engine.createGoal("Learn the taken thing");
    await idle(app, other);
    provider.scripts.push(outlineWith(WORDS, twoMilestones, "Subject A"));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject A");
    provider.scripts.push(outlineWith({ reading: "Renamed." }, twoMilestones, "Subject taken"));
    app.engine.send(chatId, "call it the taken thing");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject A");
    provider.scripts.push(outlineWith({ reading: "Renamed again." }, twoMilestones, "Subject C"));
    app.engine.send(chatId, "call it Subject C");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject C");
  });

  it("counts a failed reply once its retry succeeds", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async () => {
      throw new Error("boom");
    });
    app.engine.send(chatId, "Mostly theory, please");
    await idle(app, chatId);
    provider.scripts.push(async () => "Theory it is: the list already leans that way.");
    app.engine.retry(chatId);
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("They: Mostly theory, please");
    expect(expandPrompt).toContain("You: Theory it is");
  });

  it("recaps outline cards, so a lost session still knows what it asked", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    app.repo.setProviderSession(chatId, null);
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt.match(/<recap>[\s\S]*<\/recap>/)?.[0]).toContain(`tutor outline: Subject S: Alpha, Beta. ${WORDS.reading} ${WORDS.question}`);
      return "Still with you.";
    });
    app.engine.send(chatId, "where were we?");
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
  });
});
