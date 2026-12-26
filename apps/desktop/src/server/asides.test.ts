import { describe, expect, it } from "vitest";
import type { LatiApp } from "./app.ts";
import { idle, seedTree, sleep } from "./test-support.ts";
import { answer, lastCard, seededCard, setup } from "./test-tutor.ts";

describe("explanations and quick questions", () => {
  /** A goal being taught, with A to learn under the milestone. */
  function teaching() {
    const ctx = setup();
    const { chatId, ids } = seedTree(ctx.app.repo, { at: "teach", ideas: { A: ["T"] } });
    return { ...ctx, chatId, a: ids.A! };
  }

  async function asideDone(app: LatiApp, chatId: string, cardId: string) {
    for (let i = 0; i < 200; i++) {
      if (!app.engine.aside(chatId, cardId).running) return;
      await sleep(5);
    }
    throw new Error("the helper never finished");
  }

  it("refuses a prediction with nothing written before it, and takes one after a short lead-in", async () => {
    const { app, provider, a, chatId } = teaching();
    provider.scripts.push(async ({ call, say }) => {
      await expect(call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a] })).rejects.toThrow(/Set up the new case/);
      await say("Both recipes have eight slots.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("predict");
  });

  it("runs the tutor at its effort, and the quick helper on its own model, effort and no web", async () => {
    const { app, provider, a, chatId } = teaching();
    await app.handle("settings.save", { tutorEffort: "high", quickModel: "claude-haiku-5-5", quickEffort: "low" });
    provider.scripts.push(async ({ call, say }) => {
      await say("Two recipes, one rule.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(provider.inputs.at(-1)!.effort).toBe("high");
    expect(provider.inputs.at(-1)!.model).toBe("claude-sonnet-5-5");
    const card = lastCard(app, chatId);

    provider.scripts.push(async ({ say }) => {
      await say("It asks what you'd expect A to do in that case.");
      return "";
    });
    await app.handle("asides.send", { chatId, cardId: card.id, text: "What is it asking?" });
    expect(app.engine.aside(chatId, card.id).running).toBe(true);
    await asideDone(app, chatId, card.id);
    const helper = provider.inputs.at(-1)!;
    expect(helper.model).toBe("claude-haiku-5-5");
    expect(helper.effort).toBe("low");
    expect(helper.noWeb).toBe(true);
    expect(helper.tools).toEqual([]);
    expect(helper.resumeSessionId).toBeNull();
    expect(helper.prompt).toContain("Two recipes, one rule.");
    expect(helper.prompt).toContain("Guess what A says?");
    expect(helper.prompt).toContain("open prediction");
    const view = await app.handle("asides.get", { chatId, cardId: card.id });
    expect(view.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "What is it asking?"],
      ["helper", "It asks what you'd expect A to do in that case."],
    ]);
    expect(app.repo.messages(chatId).some((m) => m.role === "user")).toBe(false);
    expect(app.engine.queued(chatId)).toBe(0);

    provider.scripts.push(async ({ say }) => {
      await say("Yes.");
      return "";
    });
    await app.handle("asides.send", { chatId, cardId: card.id, text: "So just a guess?" });
    await asideDone(app, chatId, card.id);
    expect(provider.inputs.at(-1)!.prompt).toContain("Learner: What is it asking?");
    expect(provider.inputs.at(-1)!.prompt).toContain("You: It asks what you'd expect A to do");

    provider.scripts.push(async ({ input, call, say }) => {
      expect(input.prompt).toContain("they asked a quick helper");
      expect(input.prompt).toContain("- What is it asking?");
      expect(input.prompt).toContain("- So just a guess?");
      await say("Your guess was close; here is what A says and why it has to be so.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a] });
      return "";
    });
    app.engine.answerCard(chatId, card.id, { ...answer(3), confidence: null });
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("check");
  });

  it("allows one helper answer at a time per card, and records a failure as an error line", async () => {
    const { app, provider, a, chatId } = teaching();
    provider.scripts.push(async ({ call, say }) => {
      await say("A case.");
      await call("ask", { kind: "predict", question: "Guess?", claimIds: [a] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    let release!: () => void;
    provider.scripts.push(async () => {
      await new Promise<void>((r) => (release = r));
      throw new Error("Claude Code process exited with code 1");
    });
    await app.handle("asides.send", { chatId, cardId: card.id, text: "One?" });
    await expect(app.handle("asides.send", { chatId, cardId: card.id, text: "Two?" })).rejects.toThrow(/Wait for the answer/);
    for (let i = 0; i < 100 && provider.inputs.length < 2; i++) await sleep(5);
    release();
    await asideDone(app, chatId, card.id);
    const view = app.engine.aside(chatId, card.id);
    expect(view.messages.map((m) => m.role)).toEqual(["user", "error"]);
    expect(view.messages[1]!.text).toMatch(/exited with code 1/);
  });

  it("shuffles a question's choices, keeping every one", async () => {
    const { app, provider, a, chatId } = teaching();
    const choices = ["First choice", "Second choice", "Third choice", "Fourth choice"];
    const orders = new Set<string>();
    for (let i = 0; i < 12; i++) {
      provider.scripts.push(async ({ call, say }) => {
        await say("A holds here because of how the parts fit together, step by step.");
        await call("ask", { kind: "check", question: "Which holds here?", choices, claimIds: [a], modelSolution: "First choice" });
        return "";
      });
      app.engine.retry(chatId);
      await idle(app, chatId);
      const card = lastCard(app, chatId);
      expect(card.choices!.toSorted()).toEqual(choices.toSorted());
      orders.add(card.choices!.join("|"));
      app.repo.removeCard(chatId, card.id);
    }
    expect(orders.size).toBeGreaterThan(1);
  });

  it("can be asked again after a quit was called off in the same moment", async () => {
    const { app } = setup();
    const { chatId, ids } = seedTree(app.repo, { at: "teach" });
    const card = seededCard("quit", "check", ids.T!);
    app.repo.insertMessage(chatId, "tutor", [{ type: "card", card }]);
    app.engine.askAside(chatId, card.id, "What does it ask?");
    await app.engine.shutdown();
    app.engine.resume();
    expect(app.engine.anyBusy()).toBe(false);
    app.engine.askAside(chatId, card.id, "And now?");
  });
});
