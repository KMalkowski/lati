import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { addAnswer, idle, seedTree } from "./test-support.ts";
import { answer, current, lastCard, milestone, outcome, outlineScript, rubric3, seededCard, setup } from "./test-tutor.ts";

describe("study preferences & multiple choice only", () => {
  it("inherits global defaults into new goals and isolates paired client defaults", async () => {
    const { app, provider } = setup();
    const updated = await app.handle("study.defaults", { defaultQuestionFormat: "choices", defaultExplanationLength: "brief" });
    expect(updated.defaultQuestionFormat).toBe("choices");
    expect(updated.defaultExplanationLength).toBe("brief");

    provider.scripts.push(outlineScript([milestone("main", "Main")]));
    const { chatId } = await app.handle("chats.createGoal", { text: "Wine regions" });
    await idle(app, chatId);
    expect(await app.handle("study.summary", { chatId })).toMatchObject({
      questionFormat: "choices",
      explanationLength: "brief",
      target: 3,
    });

    // Changing global defaults later does not mutate an existing thread.
    await app.handle("study.defaults", { defaultQuestionFormat: "mixed", defaultExplanationLength: "standard" });
    expect(await app.handle("study.summary", { chatId })).toMatchObject({
      questionFormat: "choices",
      explanationLength: "brief",
    });

    // A paired client keeps its own study defaults separate from the Mac.
    const client = app.openClient("phone-1", () => {});
    try {
      expect((await client.handle("app.bootstrap", {})).settings).toMatchObject({
        defaultQuestionFormat: "mixed",
        defaultExplanationLength: "standard",
      });
      await client.handle("study.defaults", { defaultQuestionFormat: "choices" });
      expect((await client.handle("app.bootstrap", {})).settings.defaultQuestionFormat).toBe("choices");
      expect((await app.handle("app.bootstrap", {})).settings.defaultQuestionFormat).toBe("mixed");
    } finally {
      await Effect.runPromise(client.close());
    }
  });

  it("enforces choices-only in toolAsk and reaches a milestone via a confident choice pick (not a guess)", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("main", "Main")]));
    const chatId = app.engine.createGoal("Capital cities");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;

    // Start with multiple choice only on the outline card, single milestone with no premises so it teaches the milestone directly.
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", {
          targets: ["m"],
          claims: [{ key: "m", existingId: current(app, goalId) }],
          edges: [],
        });
        return "";
      },
      // Teach the milestone (target): lesson turn ends with no card.
      async ({ say }) => {
        await say("Each region has a distinct capital tied to its historical center.");
        return "";
      },
      // Target check step: first tries written (no choices) -> rejected; retries with choices -> accepted with no rubric.
      async ({ call, input }) => {
        expect(input.prompt).toContain("with 3–4 choices");
        await expect(call("ask", { kind: "check", question: "Explain the capital.", claimIds: [current(app, goalId)], modelSolution: "A" })).rejects.toThrow(/multiple choice only/i);
        await call("ask", {
          kind: "check",
          question: "Which city is the capital?",
          claimIds: [current(app, goalId)],
          choices: ["Paris", "Lyon", "Marseille"],
          modelSolution: "Paris is the capital.",
        });
        return "";
      },
    );

    await app.handle("goals.startOutline", { goalId, revision: 1, keep: ["main"], quickStart: true, questionFormat: "choices" });
    await idle(app, chatId);

    const card = lastCard(app, chatId);
    expect(card.kind).toBe("check");
    expect(card.choices?.toSorted()).toEqual(["Lyon", "Marseille", "Paris"]);
    expect(card.rubric).toBeUndefined();

    // A guess (confidence 2) does NOT reach the milestone.
    provider.scripts.push(
      async ({ call, say }) => {
        const res = await call("grade", { cardId: card.id, verdict: "correct", feedback: "Right pick, but a guess." });
        expect(res).toContain("Not held yet");
        await say("Let's make sure why Paris holds that role before trying once more.");
        return "";
      },
      async ({ call }) => {
        await call("ask", {
          kind: "check",
          question: "Try another capital check.",
          claimIds: [current(app, goalId)],
          choices: ["Berlin", "Munich", "Hamburg"],
          modelSolution: "Berlin is the capital.",
        });
        return "";
      },
    );
    app.engine.answerCard(chatId, card.id, { ...answer(2, ""), choice: "Paris", reasoning: "" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)?.stage).toBe("teach");

    // A confident pick (confidence 4) reaches the milestone and finishes the single-milestone goal.
    const card2 = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: card2.id, verdict: "correct", feedback: "Solid." });
      expect(res).toContain("milestone is reached");
      await say("You hold the capital cities cleanly now.");
      return "";
    });
    app.engine.answerCard(chatId, card2.id, { ...answer(4, ""), choice: "Berlin", reasoning: "" });
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status, outcome(app, chatId).status.error ?? "").toBe("done");
    expect(app.repo.goal(goalId)?.stage).toBe("done");
  });

  it("lets the tutor adjust preferences via set_study_preferences and replace an open written card", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("main", "Main")]));
    const chatId = app.engine.createGoal("Intervals");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    const subKey = "sub";

    // Draft a branch with one premise, skip measure, open a written check on the premise.
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", {
          targets: ["m"],
          claims: [
            { key: "m", existingId: current(app, goalId) },
            { key: subKey, name: "Semitone", statement: "A semitone is the smallest step on a piano." },
          ],
          edges: [{ premise: subKey, claim: "m" }],
        });
        return "";
      },
      async ({ call, input }) => {
        const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)![1]!;
        await call("ask", { kind: "measure", question: "Measure?", claimIds: [want], choices: ["A", "B", "C"], modelSolution: "A" });
        return "";
      },
    );
    await app.handle("goals.startOutline", { goalId, revision: 1, keep: ["main"], quickStart: false });
    await idle(app, chatId);

    // Skip measure -> teach opens an open-ended check card.
    provider.scripts.push(async ({ call, say, input }) => {
      const id = /Claim to teach now:\n- \[([^\]]+)\]/.exec(input.prompt)![1]!;
      await say("A semitone is the distance between two adjacent keys on a keyboard, white or black.");
      await call("ask", { kind: "check", question: "Explain what a semitone is in your own words.", claimIds: [id], modelSolution: "Adjacent keys." });
      return "";
    });
    await app.handle("goals.skipMeasure", { goalId });
    await idle(app, chatId);
    const openWritten = lastCard(app, chatId);
    expect(openWritten.choices).toBeNull();

    // Learner messages the tutor asking to switch to multiple choice, brief explanations, 5 questions, and redo this card.
    provider.scripts.push(
      // 1. Chat job calls set_study_preferences with replaceOpenCard: true
      async ({ call, say }) => {
        const reply = await call("set_study_preferences", {
          questionFormat: "choices",
          explanationLength: "brief",
          target: 5,
          replaceOpenCard: true,
          reason: "Learner asked for multiple choice, brief explanations, 5 questions, and redoing this card",
        });
        expect(reply).toContain("retires the open card");
        await say("Switched — I'll redo that question as multiple choice now.");
        return "";
      },
      // 2. Automatically queued reformat teach job asks a fresh choice check (without needing to repeat the full lesson!)
      async ({ call, input }) => {
        expect(input.prompt).toContain("Multiple choice only");
        expect(input.prompt).toContain("Brief explanations");
        const id = /Claim to teach now:\n- \[([^\]]+)\]/.exec(input.prompt)![1]!;
        await call("ask", {
          kind: "check",
          question: "Which pair of keys is one semitone apart?",
          claimIds: [id],
          choices: ["E and F", "C and D", "F and G"],
          modelSolution: "E and F are adjacent keys with no black key between them.",
        });
        return "";
      },
    );

    await app.handle("chats.send", { chatId, text: "Can we switch to multiple choice only, keep explanations brief, do 5 questions, and redo this one?" });
    await idle(app, chatId);

    // Preferences saved and reflected in study.summary
    expect(await app.handle("study.summary", { chatId })).toMatchObject({
      questionFormat: "choices",
      explanationLength: "brief",
      target: 5,
    });
    // Quiet system notice posted
    const notices = app.repo.messages(chatId).flatMap((m) => m.parts.filter((p) => p.type === "notice").map((p) => p.text));
    expect(notices.some((t) => t.includes("Multiple choice only") && t.includes("Brief explanations") && t.includes("5 questions per session"))).toBe(true);
    // Old written card was retired and replaced with the multiple-choice card
    expect(app.repo.findCard(chatId, openWritten.id)).toBeNull();
    const replaced = lastCard(app, chatId);
    expect(replaced.kind).toBe("check");
    expect(replaced.choices?.toSorted()).toEqual(["C and D", "E and F", "F and G"]);
  });

  it("lets the tutor switch preferences mid-answer and applies them to the next card in the same turn", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("main", "Main")]));
    const chatId = app.engine.createGoal("Chords");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;

    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", {
          targets: ["m"],
          claims: [
            { key: "m", existingId: current(app, goalId) },
            { key: "a", name: "Root", statement: "The root names a chord." },
            { key: "b", name: "Third", statement: "The third sets major or minor." },
          ],
          edges: [{ premise: "a", claim: "b" }, { premise: "b", claim: "m" }],
        });
        return "";
      },
      async ({ call, input }) => {
        const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)![1]!;
        await call("ask", { kind: "measure", question: "Measure?", claimIds: [want], choices: ["A", "B", "C"], modelSolution: "A" });
        return "";
      },
    );
    await app.handle("goals.startOutline", { goalId, revision: 1, keep: ["main"], quickStart: false });
    await idle(app, chatId);

    provider.scripts.push(async ({ call, say, input }) => {
      const id = /Claim to teach now:\n- \[([^\]]+)\]/.exec(input.prompt)![1]!;
      await say("The root note gives a triad its letter name and harmonic anchor.");
      await call("ask", { kind: "check", question: "What gives a triad its letter name?", claimIds: [id], modelSolution: "The root." });
      return "";
    });
    await app.handle("goals.skipMeasure", { goalId });
    await idle(app, chatId);

    const firstCard = lastCard(app, chatId);
    let secondClaimId = "";
    // Learner answers firstCard and asks in Think aloud for multiple choice only.
    // Tutor grades firstCard, calls set_study_preferences, teaches second claim (turn 1), then asks check (turn 2).
    provider.scripts.push(
      async ({ call, say }) => {
        const next = await call("grade", { cardId: firstCard.id, verdict: "correct", feedback: "Right." });
        secondClaimId = /Next claim:\n- \[([^\]]+)\]/.exec(next)![1]!;
        await call("set_study_preferences", { questionFormat: "choices", reason: "Learner asked in Think aloud for multiple choice only" });
        await say("A major third is four semitones above the root, while a minor third is three semitones.");
        return "";
      },
      async ({ call }) => {
        // Without choices, toolAsk immediately enforces the preference set earlier in the SAME job!
        await expect(call("ask", { kind: "check", question: "Explain minor third.", claimIds: [secondClaimId], modelSolution: "Three semitones." })).rejects.toThrow(/multiple choice only/i);
        await call("ask", {
          kind: "check",
          question: "How many semitones make a minor third?",
          claimIds: [secondClaimId],
          choices: ["3", "4", "5"],
          modelSolution: "3 semitones.",
        });
        return "";
      },
    );
    app.engine.answerCard(chatId, firstCard.id, { ...answer(5, "The root."), reasoning: "Please switch to multiple choice only from now on." });
    await idle(app, chatId);

    expect(await app.handle("study.summary", { chatId })).toMatchObject({ questionFormat: "choices" });
    const nextCard = lastCard(app, chatId);
    expect(nextCard.claimIds).toEqual([secondClaimId]);
    expect(nextCard.choices?.toSorted()).toEqual(["3", "4", "5"]);
  });

  it("replaces an open written question from the session bar, ungraded, and asks it again with choices", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    const written = seededCard("written", "check", ids.A!);
    app.repo.updateGoal(goalId, { currentClaimId: ids.A! });
    app.repo.insertMessage(chatId, "tutor", [{ type: "card", card: written }]);
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Multiple choice only");
      await expect(call("ask", { kind: "check", question: "In your words?", claimIds: [ids.A!], modelSolution: "x" })).rejects.toThrow(/multiple choice only/i);
      await call("ask", { kind: "check", question: "Which?", claimIds: [ids.A!], choices: ["a", "b", "c"], modelSolution: "a" });
      return "";
    });
    await app.handle("study.preferences", { chatId, questionFormat: "choices", replaceOpenCard: true });
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, written.id)).toBeNull();
    expect(lastCard(app, chatId).choices).toHaveLength(3);
    expect(app.repo.evidence(ids.A!)).toEqual([]);
  });

  it("asks a goal target's probe with choices when it's redone", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", ideas: { A: ["T"] } });
    addAnswer(app.repo, goalId, ids.A!, "measure", "correct");
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "probe", question: "In your words?", claimIds: [ids.T!], modelSolution: "x", rubric: rubric3("It") });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const probe = lastCard(app, chatId);
    expect(probe).toMatchObject({ kind: "probe", choices: null });
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Ask its probe now");
      await call("ask", { kind: "probe", question: "Which?", claimIds: [ids.T!], choices: ["a", "b", "c"], modelSolution: "a" });
      return "";
    });
    await app.handle("study.preferences", { chatId, questionFormat: "choices", replaceOpenCard: true });
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, probe.id)).toBeNull();
    const redone = lastCard(app, chatId);
    expect(redone.choices).toHaveLength(3);
    expect(redone.rubric).toBeUndefined();
  });
});
