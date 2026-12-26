import { describe, expect, it } from "vitest";
import type { LatiApp } from "./app.ts";
import { nowIso } from "./db.ts";
import { planDelete } from "./graph-delete.ts";
import { GoalSnapshot } from "./goal-snapshot.ts";
import { addAnswer, addIdea, idle, openApp } from "./test-support.ts";
import { allMet, answer, askCheck, CAPSTONE, current, type DraftClaim, idsByName, lastCard, milestone, outcome, outlineScript, partsOf, rubric3, type Script, setup, treeGoal, WORDS } from "./test-tutor.ts";
import { chatSummaries } from "./views.ts";

describe("tree goals: an outline, milestones one at a time, a final task", () => {
  /** A branch for the current milestone: these new ideas, each resting under the milestone (or as `edges` say). */
  const expand =
    (app: LatiApp, goalId: () => string, ideas: string[], edges?: [string, string][], extra: DraftClaim[] = []): Script =>
    async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId()) }, ...ideas.map((n) => ({ key: n, name: n, statement: `${n} holds in this branch.` })), ...extra],
        edges: edges ? edges.map(([premise, claim]) => ({ premise, claim })) : ideas.map((n) => ({ premise: n, claim: "m" })),
      });
      return "";
    };

  it("checks the outline: no loops in the order (naming the existing one), at most 10 at first, a capstone only with two or more", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call, input, say }) => {
      expect(input.prompt).toContain("Write the outline with set_outline");
      await say("Notes the learner never sees.");
      const a = milestone("a", "Alpha", ["b"]);
      const b = milestone("b", "Beta", ["a"]);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [a, b] })).rejects.toThrow(/"Alpha" can't come after "Beta": "Beta" already comes after "Alpha"/);
      const eleven = Array.from({ length: 11 }, (_, i) => milestone(`m${i}`, `M${i}`));
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: eleven })).rejects.toThrow(/at most 10/);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: null, milestones: [milestone("a", "Alpha"), milestone("b", "Beta")] })).rejects.toThrow(/add a capstone/);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha")] })).rejects.toThrow(/one milestone has no capstone/);
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")] });
      return "";
    });
    const chatId = app.engine.createGoal("Learn S, the whole of it");
    await idle(app, chatId);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect(goal.stage).toBe("draft");
    expect(goal.outline!.startedAt).toBeNull();
    const card = partsOf(app, chatId).find((p) => p.type === "outline");
    expect(card).toMatchObject({ type: "outline", revision: 1 });
    expect(partsOf(app, chatId).some((p) => p.type === "text" && p.text.includes("never sees"))).toBe(false);
    expect(app.repo.claimCount()).toBe(0);
  });

  it("shapes the outline from messages (a new revision and card), and answers when nothing changes", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("a", "Alpha"), milestone("b", "Beta", ["a"])]));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Their message: add gamma");
      expect(input.prompt).toContain("b: Beta");
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")] });
      return "";
    });
    app.engine.send(chatId, "add gamma");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outlineRevision).toBe(2);
    expect(partsOf(app, chatId).filter((p) => p.type === "outline").map((p) => (p as { revision: number }).revision)).toEqual([1, 2]);
    provider.scripts.push(async () => "Beta builds on Alpha, so it comes second.");
    app.engine.send(chatId, "why is beta second?");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outlineRevision).toBe(2);
    expect(partsOf(app, chatId).at(-1)).toMatchObject({ type: "text", text: "Beta builds on Alpha, so it comes second." });
    expect(() => app.engine.startOutline(goalId, 1, ["a"])).toThrow(/outline changed/);
  });

  it("starts with the ticked milestones: targets of their own branches, a capstone, the order kept out of the graph", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma", ["b"])]));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 1, ["a", "c"]);
    const goal = app.repo.goal(goalId)!;
    const outline = goal.outline!;
    expect(outline.startedAt).not.toBeNull();
    expect(outline.milestones.find((m) => m.key === "b")!.dropped).toBe(true);
    expect(outline.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    const rows = app.repo.goalClaims(goalId);
    const alpha = outline.milestones.find((m) => m.key === "a")!.claimId!;
    expect(rows.map((r) => r.role)).toEqual(["target", "target", "target"]);
    expect(rows.find((r) => r.claimId === alpha)).toMatchObject({ branch: alpha, owned: true, milestoneOrder: 0 });
    expect(goal.capstoneClaimId).not.toBeNull();
    expect(app.repo.allEdges(null)).toEqual([]);
    expect(goal.currentMilestoneId).toBe(alpha);
    expect(goal.stage).toBe("draft");
    await idle(app, chatId);
    expect(expandPrompt).toContain("The milestone to build now");
    expect(expandPrompt).toContain(`existingId: "${alpha}"`);
    expect(expandPrompt).toContain("Gamma (Use Gamma)");
    await expect(app.handle("goals.planAction", { goalId, claimId: alpha, action: "know" })).rejects.toThrow(/reached in writing/);
  });

  it("keeps a branch to its own milestone: reused ideas only as premises, at most 25 new ones, rows tagged with the branch", async () => {
    const { app, provider } = setup();
    const outside = app.repo.insertClaim({ name: "Outside", statement: "An idea from elsewhere in the graph.", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      const m = current(app, goalId);
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: m }, { key: "o", existingId: outside.id }, { key: "n", name: "New", statement: "A new idea here." }], edges: [{ premise: "n", claim: "o" }, { premise: "o", claim: "m" }] }),
      ).rejects.toThrow(/only be premises/);
      const many = Array.from({ length: 26 }, (_, i) => ({ key: `i${i}`, name: `I${i}`, statement: `Idea ${i} holds.` }));
      await expect(call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: m }, ...many], edges: many.map((c) => ({ premise: c.key, claim: "m" })) })).rejects.toThrow(/At most 25 new ideas/);
      await expect(call("add_draft_tree", { targets: ["n"], claims: [{ key: "m", existingId: m }, { key: "n", name: "New", statement: "A new idea here." }], edges: [] })).rejects.toThrow(/only target/);
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: m }, { key: "o", existingId: outside.id }, { key: "n", name: "New", statement: "A new idea here." }],
        edges: [{ premise: "o", claim: "n" }, { premise: "n", claim: "m" }],
      });
      return "";
    }, async () => "");
    goalId = (await treeGoal(app, provider, "Learn S")).goalId;
    await idle(app, app.repo.goal(goalId)!.chatId);
    const m = current(app, goalId);
    const rows = app.repo.goalClaims(goalId);
    const idNew = rows.find((r) => r.role === "draft" && r.claimId !== outside.id)!.claimId;
    expect(rows.find((r) => r.claimId === idNew)).toMatchObject({ branch: m, owned: true, depth: 1 });
    expect(rows.find((r) => r.claimId === outside.id)).toMatchObject({ branch: m, owned: false, depth: 2 });
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === m)!.expanded).toBe(true);
    expect(app.repo.goal(goalId)!.stage).toBe("measure");
  });

  it("reaches a milestone by a written probe that meets every criterion (whatever the confidence), then pauses with nothing started", async () => {
    const { app, provider } = setup();
    let goalId = "";
    const chat = () => app.repo.goal(goalId)!.chatId;
    // The branch: one idea under the milestone, which the learner places by a click; then the milestone's probe.
    provider.scripts.push(expand(app, () => goalId, ["Part"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [idsByName(app, chat()).Part!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"])])).goalId;
    await idle(app, chat());
    const click = lastCard(app, chat());
    expect(click.targetId).toBe(current(app, goalId));
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: click.id, verdict: "correct" });
      expect(res).toContain("criteria the answer must meet");
      const m = current(app, goalId);
      await expect(call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [m], modelSolution: "x" })).rejects.toThrow(/exactly 3 criteria/);
      await call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [m], modelSolution: "x", rubric: rubric3("Alpha") });
      return "";
    });
    app.engine.answerCard(chat(), click.id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chat());
    const probe = lastCard(app, chat());
    expect(probe.rubric!.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
    expect(probe.rubric!.every((r) => r.met === null)).toBe(true);
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("c2: Alpha: first part");
      await expect(call("grade", { cardId: probe.id, verdict: "correct" })).rejects.toThrow(/rubric: one \{ id, met \}/);
      await expect(call("grade", { cardId: probe.id, rubric: [{ id: "c1", met: true }] })).rejects.toThrow(/exactly one result per criterion/);
      await call("grade", { cardId: probe.id, rubric: allMet(probe) });
      return "";
    });
    // Unsure, but every criterion met in writing: it counts.
    app.engine.answerCard(chat(), probe.id, answer(2, "A full answer, written out."));
    await idle(app, chat());
    const goal = app.repo.goal(goalId)!;
    const alpha = goal.outline!.milestones[0]!.claimId!;
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === alpha)!.reachedAt).not.toBeNull();
    expect(goal.stage).toBe("paused");
    expect(goal.currentMilestoneId).toBeNull();
    expect(lastCard(app, chat()).verdict).toBe("correct");
    expect(partsOf(app, chat()).at(-1)).toEqual({ type: "milestone", event: "reached", key: "a" });
    expect(app.engine.queued(chat())).toBe(0);
    expect(app.engine.resumable(chat())).toBeNull();
    app.repo.insertEvidence({ claimId: alpha, type: "missed", confidence: 5, chatId: null, goalId: null, cardKind: "problem", note: null, jobId: null });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "a")!.state).toBe("reached");
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("ready");
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("locked");
    await expect(app.handle("goals.startCapstone", { goalId })).rejects.toThrow(/every milestone is reached/);
  });

  /** Mark milestones reached (their branch drafted, measured, reached in writing), as if done earlier. */
  const reach = (app: LatiApp, goalId: string, ...keys: string[]) => {
    const outline = app.repo.goal(goalId)!.outline!;
    const at = nowIso();
    for (const k of keys) app.repo.setMilestone(goalId, outline.milestones.find((m) => m.key === k)!.claimId!, { expanded: true, measuredAt: at, reachedAt: at });
  };
  const claimOf = (app: LatiApp, goalId: string, key: string) => app.repo.goal(goalId)!.outline!.milestones.find((m) => m.key === key)!.claimId!;

  describe("the learner changes the path", () => {
    /** Alpha under way, its first question open; Beta comes after it, Gamma after Beta. */
    const learning = async () => {
      const { app, provider } = setup();
      let goalId = "";
      provider.scripts.push(expand(app, () => goalId, ["Part"]), async ({ call }) => {
        await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [idsByName(app, app.repo.goal(goalId)!.chatId).Part!], modelSolution: "This" });
        return "";
      });
      const made = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma", ["b"])]);
      goalId = made.goalId;
      await idle(app, made.chatId);
      return { app, provider, ...made };
    };

    it("drops the milestone they don't want when they say so in chat: its question closes and the next one starts", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const alpha = current(app, goalId);
      expect(app.engine.openCardId(chatId)).not.toBeNull();
      provider.scripts.push(
        async ({ call, input }) => {
          expect(input.prompt).toContain("- a: Alpha [learning now]");
          expect(input.prompt).toContain("Don't argue for the milestone");
          await expect(call("change_plan", {})).rejects.toThrow(/Say what to change/);
          await expect(call("change_plan", { drop: ["nope"] })).rejects.toThrow(/Not on the plan: nope/);
          await expect(call("change_plan", { drop: ["a", "b", "c"] })).rejects.toThrow(/drop every milestone/);
          expect(await call("change_plan", { drop: ["a"] })).toContain("Beta starts as soon as your turn ends");
          await expect(call("change_plan", { drop: ["b"] })).rejects.toThrow(/already changed/);
          return "Alpha is off the plan; Beta is next.";
        },
        async ({ input }) => {
          expect(input.prompt).toContain("The milestone to build now");
          expect(input.prompt).toContain("they said: skip alpha, I just want the content");
          await expand(app, () => goalId, ["BetaPart"])({ input, call: async (n: string, a: unknown) => (await input.tools.find((t) => t.name === n)!.handler(a)).text } as never);
          return "";
        },
        async () => "",
      );
      app.engine.send(chatId, "skip alpha, I just want the content");
      await idle(app, chatId);
      const goal = app.repo.goal(goalId)!;
      expect(goal.outline!.milestones.map((m) => [m.key, m.dropped ?? false, m.after])).toEqual([["a", true, []], ["b", false, []], ["c", false, ["b"]]]);
      expect(goal.currentMilestoneId).toBe(claimOf(app, goalId, "b"));
      expect(app.repo.parkedSet(goalId, null).has(alpha)).toBe(true);
      expect(app.repo.evidence(alpha, null)).toEqual([]);
      expect(partsOf(app, chatId).some((p) => p.type === "card" && p.card.question === "Which?")).toBe(false);
      expect(partsOf(app, chatId)).toContainEqual({ type: "notice", tone: "info", text: "Dropped from the plan: Alpha. Next: Beta.", action: "show-plan" });
    });

    it("goes to the milestone they name even if it comes after others, keeping the one they leave", async () => {
      const { app, provider, goalId, chatId } = await learning();
      provider.scripts.push(async ({ call }) => {
        await expect(call("change_plan", { start: "a" })).rejects.toThrow(/already learning Alpha/);
        await call("change_plan", { start: "c" });
        return "Gamma now.";
      }, expand(app, () => goalId, ["GammaPart"]), async () => "");
      app.engine.send(chatId, "take me to gamma");
      await idle(app, chatId);
      const goal = app.repo.goal(goalId)!;
      expect(goal.currentMilestoneId).toBe(claimOf(app, goalId, "c"));
      expect(goal.outline!.milestones.map((m) => [m.dropped ?? false, m.after])).toEqual([[false, []], [false, ["a"]], [false, []]]);
    });

    it("takes a request written in a card as a request: no grade, no evidence, and the path changes", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const card = lastCard(app, chatId);
      const part = idsByName(app, chatId).Part!;
      provider.scripts.push(async ({ call, input }) => {
        expect(input.prompt).toContain("don't grade it: call change_plan instead");
        await call("change_plan", { drop: ["a"] });
        await expect(call("grade", { cardId: card.id, verdict: "wrong" })).rejects.toThrow(/plan just changed/);
        await expect(call("ask", { kind: "measure", question: "Another?", choices: ["This", "That", "Neither"], claimIds: [part], modelSolution: "This" })).rejects.toThrow(/plan just changed/);
        return "Alpha is off the plan.";
      }, expand(app, () => goalId, ["BetaPart"]), async () => "");
      app.engine.answerCard(chatId, card.id, { ...answer(5), choice: "That", text: "", reasoning: "I don't want to learn how to learn" });
      await idle(app, chatId);
      expect(app.repo.evidence(part, null)).toEqual([]);
      expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBeNull();
      expect(app.repo.goal(goalId)!.currentMilestoneId).toBe(claimOf(app, goalId, "b"));
      expect(app.repo.goal(goalId)!.outline!.brief).toContain("I don't want to learn how to learn");
    });

    it("keeps the question open when the change is elsewhere, and works in what they add in its own step", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const open = app.engine.openCardId(chatId);
      provider.scripts.push(
        async ({ call }) => {
          await call("change_plan", { drop: ["b"], add: "something on delta" });
          return "Beta is off; Delta is being added.";
        },
        async ({ call, input }) => {
          expect(input.prompt).toContain("The learner wants to add: something on delta");
          await call("set_outline", { subject: "The subject", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), milestone("d", "Delta")] });
          return "";
        },
      );
      app.engine.send(chatId, "drop beta and add something on delta");
      await idle(app, chatId);
      expect(app.engine.openCardId(chatId)).toBe(open);
      expect(app.repo.goal(goalId)!.outline!.milestones.map((m) => [m.key, m.dropped ?? false])).toEqual([["a", false], ["b", true], ["c", false], ["d", false]]);
    });

    it("changes nothing when the step fails, and offers the tool only where the learner's words can ask for it", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const open = app.engine.openCardId(chatId);
      provider.scripts.push(async ({ call }) => {
        await call("change_plan", { drop: ["a"] });
        throw new Error("the API went away");
      });
      app.engine.send(chatId, "skip alpha");
      await idle(app, chatId);
      expect(app.repo.goal(goalId)!.outline!.milestones[0]!.dropped ?? false).toBe(false);
      expect(app.engine.openCardId(chatId)).toBe(open);
      provider.scripts.push(async ({ input, call }) => {
        expect(input.tools.map((t) => t.name)).not.toContain("change_plan");
        await call("grade", { cardId: open, verdict: "correct" });
        await call("ask", { kind: "probe", question: "Use Alpha.", claimIds: [current(app, goalId)], modelSolution: "x", rubric: rubric3("Alpha") });
        return "";
      });
      app.engine.answerCard(chatId, open!, { ...answer(5), choice: "This", text: "", reasoning: "" });
      await idle(app, chatId);
      const free = app.engine.createFree();
      provider.scripts.push(async ({ input }) => {
        expect(input.tools.map((t) => t.name)).not.toContain("change_plan");
        return "Hello.";
      });
      app.engine.send(free, "hi");
      await idle(app, free);
      expect(outcome(app, free).status.status).toBe("done");
    });
  });

  it("marks a milestone stuck when it runs out of attempts, and Try again starts a fresh budget (and brings back what its branch set aside)", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["Q"]));
    goalId = (await treeGoal(app, provider, "Learn S")).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const m = current(app, goalId);
    const q = idsByName(app, chatId).Q!;
    app.engine.skipMeasure(goalId);
    await idle(app, chatId);
    // As if earlier: three missed checks, two premises already proposed (held), and Q set aside.
    for (let i = 0; i < 3; i++) addAnswer(app.repo, goalId, m, "check", "wrong");
    for (const name of ["P1", "P2"]) addAnswer(app.repo, goalId, addIdea(app.repo, goalId, name, { under: [m], proposedFor: m }), "check", "correct");
    app.repo.logGoalChange(goalId, q, "parked", null);
    app.repo.updateGoal(goalId, { checkDue: m });
    const check: Script = async ({ call }) => {
      await call("ask", { kind: "check", question: "Use it now.", claimIds: [m], rubric: rubric3("Main") });
      return "";
    };
    provider.scripts.push(check);
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId), false) });
      expect(res).toContain("pauses here");
      await expect(call("ask", { kind: "check", question: "Again?", claimIds: [m], rubric: rubric3("Main") })).rejects.toThrow(/pauses here/);
      return "It pauses here for now.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "My attempt."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === m)!.stuck).toBe(true);
    expect(app.repo.goal(goalId)!.stage).toBe("paused");
    expect(app.repo.parkedSet(goalId, null).has(m)).toBe(false);
    expect(partsOf(app, chatId).at(-1)).toEqual({ type: "milestone", event: "stuck", key: "main" });
    expect(app.engine.resumable(chatId)).toBeNull();
    await expect(app.handle("goals.milestone", { goalId, key: "main", action: "start" })).rejects.toThrow(/stuck/);

    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain(`[${q}] Q`);
      await say("Here is Q, built up step by step from what you already hold.");
      await call("ask", { kind: "check", question: "Use Q here.", claimIds: [q] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "main", action: "retry" });
    await idle(app, chatId);
    const row = app.repo.goalClaims(goalId).find((r) => r.claimId === m)!;
    expect(row.stuck).toBe(false);
    expect(GoalSnapshot.load(app.repo, goalId)!.checkAttempts(m, row)).toBe(0);
    expect(app.repo.parkedSet(goalId, null).has(q)).toBe(false);
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
  });

  it("teaches another branch's unknown idea in place, and a miss there it can't recover marks this milestone stuck, setting nothing aside", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["X"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const x = idsByName(app, chatId).X!;
    // Alpha's questions skipped; on to Beta, whose branch rests on Alpha's X.
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", existingId: x }], edges: [{ premise: "x", claim: "m" }] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    const b = current(app, goalId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === x)!.branch).toBe(claimOf(app, goalId, "a"));
    const measuring = app.goal(goalId)!.tree!.branches.b!;
    expect(measuring.find((i) => i.id === x)).toMatchObject({ from: "a", statement: "" });
    expect(measuring.find((i) => i.id === b)!.statement).not.toBe("");
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, x, "check", "wrong");
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain(`[${x}] X`);
      await say("Here is X, built up from what you hold, one step at a time.");
      await call("ask", { kind: "check", question: "Use X here.", claimIds: [x] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("pauses here");
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "No."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === b)!.stuck).toBe(true);
    expect(app.repo.parkedSet(goalId, null).has(x)).toBe(false);
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("stuck");
  });

  it("switches only once the open question is answered or skipped, drops what isn't reached (what came after stops waiting), and keeps reached ones", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["P"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [idsByName(app, app.repo.goal(goalId)!.chatId).P!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["b"])])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(app.goal(goalId)!.measure).toEqual({ asked: 1, more: 0 });
    await expect(app.handle("goals.milestone", { goalId, key: "b", action: "start" })).rejects.toThrow(/open question/);
    await expect(app.handle("goals.milestone", { goalId, key: "c", action: "start" })).rejects.toThrow(/comes after others/);
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    const outline = app.repo.goal(goalId)!.outline!;
    expect(outline.milestones.find((m) => m.key === "b")!.dropped).toBe(true);
    expect(outline.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    expect([...app.repo.parkedSet(goalId, null)]).toEqual([claimOf(app, goalId, "b")]);
    await app.handle("goals.milestone", { goalId, key: "a", action: "drop" });
    expect(app.engine.openCardId(chatId)).toBeNull();
    expect(app.repo.goal(goalId)!.stage).toBe("paused");
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "c", action: "start" });
    expect(app.repo.goal(goalId)!.currentMilestoneId).toBe(claimOf(app, goalId, "c"));
    app.engine.cancel(chatId);
    await idle(app, chatId);
    reach(app, goalId, "c");
    await expect(app.handle("goals.milestone", { goalId, key: "c", action: "drop" })).rejects.toThrow(/reached milestone stays/);
  });

  it("opens the final task when every kept milestone is reached: its criteria narrow to what's still missing, and it closes the goal in writing", async () => {
    const { app, provider, dir } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("open");
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("The final task");
      expect(input.prompt).toContain("- Use Alpha");
      await expect(call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap] })).rejects.toThrow(/tradeoff/);
      await call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap], tradeoff: "Keep Alpha while adding Beta" });
      return "";
    });
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    const first = lastCard(app, chatId);
    expect(first.rubric!.map((r) => r.id)).toEqual(["m:a", "m:b", "tradeoff"]);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: first.id, rubric: [{ id: "m:a", met: true }, { id: "m:b", met: false }, { id: "tradeoff", met: true }] });
      expect(res).toContain("Still missing: Use Beta");
      expect(res).not.toContain("Use Alpha");
      await expect(call("ask", { kind: "check", question: "Too soon.", claimIds: [cap] })).rejects.toThrow(/its own step|Teach before/);
      await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [cap] })).rejects.toThrow(/This is a repair.*end your turn with no card/);
      await say("Beta was missing: here is how it fits with what you built, step by step.");
      return "";
    }, async ({ call, input }) => {
      expect(input.prompt).toContain("- Use Beta");
      expect(input.prompt).not.toContain("- Use Alpha");
      await call("ask", { kind: "check", question: "Another piece of work.", claimIds: [cap] });
      return "";
    });
    app.engine.answerCard(chatId, first.id, answer(4, "My whole piece of work."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.capstoneRubric!.map((r) => r.met)).toEqual([true, false, true]);
    const second = lastCard(app, chatId);
    expect(second.id).not.toBe(first.id);
    expect(second.rubric!.map((r) => r.id)).toEqual(["m:b", "tradeoff"]);
    expect(app.goal(goalId)!.tree!.capstone!.misses).toBe(1);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: second.id, rubric: allMet(second) });
      expect(res).toContain("goal is reached");
      return "That's the whole of it.";
    });
    app.engine.answerCard(chatId, second.id, answer(3, "This time with Beta."));
    await idle(app, chatId);
    const goal = app.repo.goal(goalId)!;
    expect(goal.stage).toBe("done");
    expect(goal.closedReason).toBe("reached");
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === cap)!.reachedAt).not.toBeNull();
    const result = app.goal(goalId)!.outcome!;
    expect(result.capstone).toMatchObject({ passed: true });
    expect(result.milestones.map((m) => m.reachedAt !== null)).toEqual([true, true]);
    const again = openApp(provider, { dir });
    again.start();
    expect(again.repo.goal(goalId)!.stage).toBe("done");
  });

  it("closes the final task again when a milestone is added, keeping what was met; wraps up and keeps going", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Build it.", claimIds: [cap], tradeoff: "Alpha against Beta" });
      return "";
    });
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    await expect(app.handle("goals.milestone", { goalId, key: "a", action: "drop" })).rejects.toThrow(/reached milestone|final task/);
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("The learner wants to add: gamma too");
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha")] })).rejects.toThrow(/Keep every milestone/);
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["a"])] });
      return "";
    });
    await app.handle("goals.addMilestones", { goalId, text: "gamma too" });
    await idle(app, chatId);
    const goal = app.repo.goal(goalId)!;
    expect(goal.currentMilestoneId).toBeNull();
    expect(app.engine.openCardId(chatId)).toBeNull();
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("locked");
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")).toMatchObject({ state: "ready", after: ["a"] });
    expect(goal.capstoneRubric).not.toBeNull();
    await expect(app.handle("goals.startCapstone", { goalId })).rejects.toThrow(/every milestone/);

    await app.handle("goals.wrapUp", { goalId });
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "done", closedReason: "wrapped" });
    expect(partsOf(app, chatId).at(-1)).toMatchObject({ type: "notice", text: "Wrapped up here: 2 of 3 milestones reached." });
    expect(app.goal(goalId)!.outcome!.closedReason).toBe("wrapped");
    await app.handle("goals.keepGoing", { goalId });
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "paused", closedReason: null, closedAt: null });
  });

  it("reaches a milestone only in writing here: an \"I know this\" elsewhere on the same claim doesn't, and a branch never rests on another milestone", async () => {
    const { app, provider } = setup();
    const same = app.repo.insertClaim({ name: "Alpha", statement: "Alpha holds as stated.", jobId: null });
    app.repo.insertEvidence({ claimId: same.id, type: "self_reported", confidence: null, chatId: null, goalId: null, note: "I know this", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      const beta = claimOf(app, goalId, "b");
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "b", existingId: beta }], edges: [{ premise: "b", claim: "m" }] }),
      ).rejects.toThrow(/another milestone/);
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "p", name: "P", statement: "P holds here." }], edges: [{ premise: "p", claim: "m" }] });
      return "";
    }, async () => "");
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(current(app, goalId)).toBe(same.id);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.owned).toBe(false);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.reachedAt).toBeNull();
    // Even a milestone reusing a claim gets new premises from this goal (it's its own branch's root), not set aside.
    app.repo.insertEvidence({ claimId: idsByName(app, chatId).P!, type: "checked_correct", confidence: 5, chatId, goalId, cardKind: "check", note: null, jobId: null });
    for (let i = 0; i < 3; i++) addAnswer(app.repo, goalId, same.id, "check", "wrong");
    app.repo.updateGoal(goalId, { checkDue: same.id });
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Use Alpha now.", claimIds: [same.id], rubric: rubric3("Alpha") });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId), false) });
      expect(res).toContain("propose_premise");
      await call("propose_premise", { claimId: same.id, name: "Under", statement: "What Alpha rests on holds." });
      await say("Underneath Alpha there is one more idea; here it is, built up step by step.");
      return "";
    }, askCheck(() => ({ question: "Does the part under it hold?", claimIds: [idsByName(app, chatId).Under!] })));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "An attempt."));
    await idle(app, chatId);
    expect(app.repo.parkedSet(goalId, null).has(same.id)).toBe(false);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.reachedAt).toBeNull();
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === idsByName(app, chatId).Under)).toMatchObject({ branch: same.id, owned: true });
  });

  it("tests the final task's tradeoff again each time: met before doesn't carry over", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    const task = (tradeoff?: string): Script => async ({ call }) => {
      await call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap], ...(tradeoff ? { tradeoff } : {}) });
      return "";
    };
    const repair: Script = async ({ say }) => {
      await say("Here is what was missing, repaired step by step from your answer.");
      return "";
    };
    provider.scripts.push(task("Alpha against Beta"));
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, rubric: [{ id: "m:a", met: true }, { id: "m:b", met: false }, { id: "tradeoff", met: true }] });
      return "";
    }, repair, task());
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "First try."));
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: [{ id: "m:b", met: true }, { id: "tradeoff", met: false }] });
      expect(res).toContain("Still missing: Alpha against Beta");
      return "";
    }, repair, task());
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "Second try."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).not.toBe("done");
    expect(app.repo.goal(goalId)!.capstoneRubric!.find((r) => r.id === "tradeoff")!.met).toBe(false);
    expect(lastCard(app, chatId).rubric!.map((r) => r.id)).toEqual(["tradeoff"]);
  });

  it("adds milestones from every request (each against the outline as it then stands) and brings a dropped one back by its key", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    provider.scripts.push(
      async ({ call, input }) => {
        expect(input.prompt).toContain("b: Beta [dropped");
        await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma")] });
        return "";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain("c: Gamma");
        await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), { ...milestone("d", "Delta"), statement: "Alpha holds as stated." }] })).rejects.toThrow(/say the same thing/);
        await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), milestone("b", "Beta")] });
        return "";
      },
    );
    await app.handle("goals.addMilestones", { goalId, text: "gamma" });
    await app.handle("goals.addMilestones", { goalId, text: "beta again" });
    await idle(app, chatId);
    const ms = app.goal(goalId)!.tree!.milestones;
    expect(ms.map((m) => `${m.key}:${m.state}`)).toEqual(["a:reached", "b:ready", "c:ready"]);
    expect(app.repo.parkedSet(goalId, null).has(claimOf(app, goalId, "b"))).toBe(false);
    expect(chatSummaries(app.repo).find((c) => c.id === chatId)!.milestones).toEqual({ reached: 1, kept: 3, states: ["reached", "open", "open"] });
  });

  it("won't switch or try again past an open question, and a stuck mark goes with a grade the learner overruled", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["X"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const x = idsByName(app, chatId).X!;
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", existingId: x }], edges: [{ premise: "x", claim: "m" }] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, x, "check", "wrong");
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is X, built up from what you hold, one step at a time.");
      await call("ask", { kind: "check", question: "Use X here.", claimIds: [x] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    app.repo.setMilestone(goalId, claimOf(app, goalId, "a"), { stuck: true });
    await expect(app.handle("goals.milestone", { goalId, key: "a", action: "retry" })).rejects.toThrow(/open question/);
    app.repo.setMilestone(goalId, claimOf(app, goalId, "b"), { stuck: true });
    const outline = app.repo.goal(goalId)!.outline!;
    app.repo.updateGoal(goalId, { outline: { ...outline, milestones: outline.milestones.map((m) => (m.key === "b" ? { ...m, after: ["a"] } : m)) } });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("waiting");
    await expect(app.handle("goals.milestone", { goalId, key: "b", action: "retry" })).rejects.toThrow(/comes after others/);
    app.repo.setMilestone(goalId, claimOf(app, goalId, "b"), { stuck: false });
    app.repo.updateGoal(goalId, { outline });
    // The last miss on X would make Beta stuck, but the learner says "I know this" on X while it's graded: their word wins.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("pauses here");
      await app.handle("goals.planAction", { goalId, claimId: x, action: "know" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "No."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === current(app, goalId))!.stuck).toBe(false);
  });

  it("keeps each milestone to itself: graph links from milestones aren't premises, clicks count only where they were asked, hidden statements stay hidden in every branch", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["P"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const p = idsByName(app, chatId).P!;
    const alpha = claimOf(app, goalId, "a");
    const beta = claimOf(app, goalId, "b");
    // The map already links Beta under Alpha (from elsewhere): order only, never a premise here.
    app.repo.insertEdge(beta, alpha, null);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    // Beta borrows P; a right click on P in Beta's questions places it for Beta only.
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "p", existingId: p }], edges: [{ premise: "p", claim: "m" }] });
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [p], modelSolution: "This" });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    const tree = app.goal(goalId)!.tree!;
    expect(tree.branches.a!.find((i) => i.id === p)!.statement).toBe("");
    expect(tree.branches.b!.find((i) => i.id === p)!.statement).toBe("");
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "Use Beta here.", claimIds: [beta], modelSolution: "x", rubric: rubric3("Beta") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chatId);
    const ofA = GoalSnapshot.load(app.repo, goalId)!.milestone(alpha);
    const ofB = GoalSnapshot.load(app.repo, goalId)!.milestone(beta);
    expect(ofA.ids).not.toContain(beta);
    expect(ofA.states.find((s) => s.claimId === p)!.placed).toBe(false);
    expect(ofB.states.find((s) => s.claimId === p)!.placed).toBe(true);
    expect(app.goal(goalId)!.tree!.branches.a!.find((i) => i.id === p)!.state).toBe("ready");
  });

  it("lets a written pass reach a milestone the learner had said they knew elsewhere, and refuses plan changes while measuring or once closed", async () => {
    const { app, provider } = setup();
    const same = app.repo.insertClaim({ name: "Alpha", statement: "Alpha holds as stated.", jobId: null });
    app.repo.insertEvidence({ claimId: same.id, type: "self_reported", confidence: null, chatId: null, goalId: null, note: "I know this", jobId: null });
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["P"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [idsByName(app, app.repo.goal(goalId)!.chatId).P!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(current(app, goalId)).toBe(same.id);
    await expect(app.handle("goals.planAction", { goalId, claimId: idsByName(app, chatId).P!, action: "know" })).rejects.toThrow(/Finish or skip the questions/);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [same.id], modelSolution: "x", rubric: rubric3("Alpha") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId)) });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "Written out in full."));
    await idle(app, chatId);
    expect(lastCard(app, chatId).verdict).toBe("correct");
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "done", closedReason: "reached" });
    await expect(app.handle("goals.planAction", { goalId, claimId: idsByName(app, chatId).P!, action: "park" })).rejects.toThrow(/closed/);
  });

  it("on Try again keeps what the learner set aside, brings a dropped milestone back into what came after it, and keeps a check due across a switch", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["Q", "R"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["b"])])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const alpha = claimOf(app, goalId, "a");
    const { Q: q, R: r } = idsByName(app, chatId);
    // The learner set Q aside; the rules set R aside in this attempt; then Alpha got stuck.
    await app.handle("goals.planAction", { goalId, claimId: q!, action: "park" });
    app.repo.logGoalChange(goalId, r!, "parked", null);
    app.repo.setMilestone(goalId, alpha, { stuck: true });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "a", action: "retry" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const parked = app.repo.parkedSet(goalId, null);
    expect(parked.has(q!)).toBe(true);
    expect(parked.has(r!)).toBe(false);
    expect(partsOf(app, chatId).some((x) => x.type === "text" && x.text === "Try again: Alpha.")).toBe(true);
    app.repo.updateGoal(goalId, { checkDue: alpha });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.checkDue).toBeNull();
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "a", action: "start" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.checkDue).toBe(alpha);
    app.repo.updateGoal(goalId, { currentMilestoneId: null, checkDue: null });
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    provider.scripts.length = 0;
    provider.scripts.push(async ({ call }) => {
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma", ["b"]), milestone("b", "Beta")] });
      return "";
    });
    await app.handle("goals.addMilestones", { goalId, text: "beta back" });
    await idle(app, chatId);
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")).toMatchObject({ after: ["b"], state: "waiting" });
  });

  it("keeps a skill shown on the final task when more milestones regroup its criteria", async () => {
    const { app, provider } = setup();
    const keys = ["a", "b", "c", "d", "e", "f", "g"];
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", keys.map((k) => milestone(k, `M${k}`)));
    reach(app, goalId, ...keys);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    // Shown before Mg was added: Ma and Mb (each its own criterion then).
    app.repo.updateGoal(goalId, { capstoneRubric: [{ id: "m:a", criterion: "Use Ma", met: true }, { id: "m:b", criterion: "Use Mb", met: true }, { id: "m:c", criterion: "Use Mc", met: false }] });
    provider.scripts.push(async () => "");
    await app.handle("goals.startCapstone", { goalId });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const rubric = app.repo.goal(goalId)!.capstoneRubric!;
    expect(rubric.map((r) => `${r.id}:${r.met}`)).toEqual(["m:a:true", "m:b:true", "m:c:false", "m:d:false", "m:e:false", "m:f:false", "m:g:false"]);
  });

  it("refuses an addition whose order would loop once merged, keeps check budgets per milestone, and leaves a closed goal's plan with nothing to start", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")]);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await app.handle("goals.milestone", { goalId, key: "c", action: "drop" });
    provider.scripts.length = 0;
    provider.scripts.push(async ({ call }) => {
      // No loop as written, but on the plan Beta still comes after Alpha.
      await expect(
        call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha", ["c"]), milestone("b", "Beta"), milestone("c", "Gamma", ["b"])] }),
      ).rejects.toThrow(/in the plan as it stands/);
      return "That order would loop.";
    });
    await app.handle("goals.addMilestones", { goalId, text: "gamma back, before alpha" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outline!.milestones.find((m) => m.key === "c")!.dropped).toBe(true);
    const shared = app.repo.insertClaim({ name: "Shared", statement: "A shared idea holds.", jobId: null });
    app.repo.addGoalClaim(goalId, shared.id, "draft", 1, null);
    const [alpha, beta] = [claimOf(app, goalId, "a"), claimOf(app, goalId, "b")];
    for (let i = 0; i < 3; i++) app.repo.insertEvidence({ claimId: shared.id, type: "checked_wrong", confidence: 5, chatId, goalId, cardKind: "check", targetId: beta, note: null, jobId: null });
    expect(GoalSnapshot.load(app.repo, goalId)!.checkAttempts(shared.id, { claimId: beta, attemptFrom: null })).toBe(3);
    expect(GoalSnapshot.load(app.repo, goalId)!.checkAttempts(shared.id, { claimId: alpha, attemptFrom: null })).toBe(0);
    app.repo.logGoalChange(goalId, shared.id, "parked", null);
    app.repo.logGoalChange(goalId, shared.id, "unparked", null, true);
    app.repo.logGoalChange(goalId, shared.id, "parked", null, true);
    expect(app.repo.parkedSince(goalId, null)).not.toContain(shared.id);
    await app.handle("goals.wrapUp", { goalId });
    expect(app.goal(goalId)!.tree!.milestones.filter((m) => m.state !== "dropped").map((m) => `${m.key}:${m.state}:${m.waitsOn.length}`)).toEqual(["a:unreached:0", "b:unreached:0"]);
    const capPlan = planDelete(app.repo, { claimId: app.repo.goal(goalId)!.capstoneClaimId! }, () => false);
    expect(capPlan.plan.blocked).toMatch(/is what the goal/);
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("unreached");
    expect(app.repo.goal(goalId)!.outline!.startedRevision).toBe(1);
  });
});
