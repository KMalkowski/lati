import { describe, expect, it } from "vitest";
import { type LatiApp } from "./app.ts";
import { GoalSnapshot } from "./goal-snapshot.ts";
import { addAnswer, addIdea, endQuestions, idle, seedTree } from "./test-support.ts";
import { answer, askCheck, current, FakeProvider, idsByName, lastCard, seededCard, setup, teachIdea, treeGoal } from "./test-tutor.ts";

describe("where you are: clicks place, written answers settle", () => {
  /** A goal T ← A, T ← B. */
  function goalWith(app: LatiApp, at: "measure" | "teach") {
    const { chatId, goalId, ids } = seedTree(app.repo, { at, ideas: { A: ["T"], B: ["T"] } });
    return {
      chatId,
      goalId,
      t: ids.T!,
      a: ids.A!,
      b: ids.B!,
      answered: (claimId: string, kind: "measure" | "probe" | "check", verdict: "correct" | "wrong") => addAnswer(app.repo, goalId, claimId, kind, verdict),
      stateOf: (claimId: string) => app.goal(goalId)!.tree!.branches.T!.find((i) => i.id === claimId)!.state,
    };
  }

  /** B held, A only clicked through, and T out of rechecks: A's ladder probe comes next. */
  function ladderDue(app: LatiApp) {
    const g = goalWith(app, "measure");
    g.answered(g.a, "measure", "correct");
    endQuestions(app.repo, g.goalId);
    g.answered(g.b, "check", "correct");
    for (let i = 0; i < 3; i++) g.answered(g.t, "check", "wrong");
    return g;
  }

  /** What Lati asks the tutor to do next in Teach. The step itself fails, so it can be asked again. */
  async function nextStep(app: LatiApp, provider: FakeProvider, chatId: string) {
    let prompt = "";
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      throw new Error("only looking");
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const [, kind, claimId] = /Claim to (teach|probe) now[^\n]*\n- \[(\w+)\]/.exec(prompt) ?? [];
    return { kind, claimId };
  }

  it("keeps a ladder probe through an unrelated tap, and teaches the part a ladder miss opens before the claim", async () => {
    const { app, provider } = setup();
    const g = ladderDue(app);
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Claim to probe now");
      await call("ask", { kind: "probe", question: "Why does A hold here?", claimIds: [g.a], modelSolution: "Because." });
      return "";
    });
    app.engine.retry(g.chatId);
    await idle(app, g.chatId);
    const probe = lastCard(app, g.chatId);
    expect(probe.kind).toBe("probe");
    await app.handle("goals.planAction", { goalId: g.goalId, claimId: g.b, action: "know" });
    await idle(app, g.chatId);
    expect(app.engine.openCardId(g.chatId)).toBe(probe.id);
    expect(g.stateOf(g.a)).toBe("placed");
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: probe.id, verdict: "wrong" })).toContain(`Next claim:\n- [${g.a}]`);
      await say("Not quite. Here's a case for A.");
      await call("ask", { kind: "predict", question: "Guess why A holds?", claimIds: [g.a] });
      return "";
    });
    app.engine.answerCard(g.chatId, probe.id, answer(4, "No idea really, a guess."));
    await idle(app, g.chatId);
    expect(lastCard(app, g.chatId)).toMatchObject({ kind: "predict", claimIds: [g.a] });
    expect(g.stateOf(g.a)).toBe("now");
  });

  it("teaches the part a missed probe opens in one turn and checks it in the next", async () => {
    const { app, provider } = setup();
    const g = ladderDue(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "probe", question: "Why does A hold here?", claimIds: [g.a], modelSolution: "Because." });
      return "";
    });
    app.engine.retry(g.chatId);
    await idle(app, g.chatId);
    const probe = lastCard(app, g.chatId);
    provider.scripts.push(
      async ({ call, say }) => {
        expect(await call("grade", { cardId: probe.id, verdict: "wrong" })).toContain("Lati asks you for the check next");
        await expect(call("ask", { kind: "check", question: "Use A.", claimIds: [g.a] })).rejects.toThrow(/end your turn/);
        await say("A holds here because the case gives you exactly what A needs, every time.");
        return "";
      },
      askCheck(() => ({ question: "Use A. One reason.", claimIds: [g.a] })),
    );
    app.engine.answerCard(g.chatId, probe.id, answer(4, "A guess."));
    await idle(app, g.chatId);
    expect(lastCard(app, g.chatId)).toMatchObject({ kind: "check", claimIds: [g.a] });
  });

  it("closes a ladder probe that stopped being the step: its idea un-placed by a written miss elsewhere", () => {
    const { app } = setup();
    const g = ladderDue(app);
    const probe = seededCard("LADDER", "probe", g.a);
    app.repo.insertMessage(g.chatId, "tutor", [{ type: "card", card: probe }]);
    expect(app.engine.openCardId(g.chatId)).toBe(probe.id);
    addAnswer(app.repo, null, g.a, "check", "wrong");
    expect(g.stateOf(g.a)).toBe("ready");
    expect(app.engine.openCardId(g.chatId)).toBeNull();
  });

  it("ladders the highest placed parts first, then in draft order", async () => {
    const { app, provider } = setup();
    // C is under T directly and under B, so it's the deepest of the three, though drafted first.
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", ideas: { C: ["T", "B"], B: ["T"], A: ["T"] } });
    for (const name of ["C", "B", "A"]) addAnswer(app.repo, goalId, ids[name]!, "measure", "correct");
    endQuestions(app.repo, goalId);
    for (let i = 0; i < 3; i++) addAnswer(app.repo, goalId, ids.T!, "check", "wrong");
    for (const name of ["B", "A", "C"]) {
      expect(await nextStep(app, provider, chatId)).toEqual({ kind: "probe", claimId: ids[name] });
      addAnswer(app.repo, goalId, ids[name]!, "probe", "correct");
    }
  });

  it("probes cold only what the milestone's own probe vouched for, as things stood when teaching started", async () => {
    const { app, provider } = setup();
    // T1 rests on A, A on B; T2 needs B directly.
    const two = seedTree(app.repo, { at: "measure", milestones: ["T1", "T2"], ideas: { A: ["T1"], B: ["A", "T2"] } });
    for (let i = 0; i < 2; i++) addAnswer(app.repo, two.goalId, two.ids.A!, "measure", "correct");
    addAnswer(app.repo, two.goalId, two.ids.T1!, "probe", "wrong");
    endQuestions(app.repo, two.goalId);
    expect(await nextStep(app, provider, two.chatId)).toEqual({ kind: "teach", claimId: two.ids.T1 });
    // A's ladder probe misses, which opens B: it was behind a placed part when teaching started, so it's taught.
    addAnswer(app.repo, two.goalId, two.ids.A!, "probe", "wrong");
    expect(await nextStep(app, provider, two.chatId)).toEqual({ kind: "teach", claimId: two.ids.B });

    // B was set aside when teaching started, and came back since.
    const aside = seedTree(app.repo, { at: "measure", milestones: ["U"], ideas: { UA: ["U"], UB: ["U"] } });
    addAnswer(app.repo, aside.goalId, aside.ids.UA!, "measure", "correct");
    addAnswer(app.repo, aside.goalId, aside.ids.U!, "probe", "wrong");
    app.repo.logGoalChange(aside.goalId, aside.ids.UB!, "parked", null);
    endQuestions(app.repo, aside.goalId);
    app.repo.logGoalChange(aside.goalId, aside.ids.UB!, "unparked", null);
    expect(await nextStep(app, provider, aside.chatId)).toEqual({ kind: "teach", claimId: aside.ids.UB });

    // The answers on VA vouch for X under it, so a link made since, putting X under VB too, doesn't bring it back.
    const linked = seedTree(app.repo, { at: "measure", milestones: ["V"], ideas: { VA: ["V"], VB: ["V"], X: ["VA"] } });
    for (let i = 0; i < 2; i++) addAnswer(app.repo, linked.goalId, linked.ids.VA!, "measure", "correct");
    addAnswer(app.repo, linked.goalId, linked.ids.V!, "probe", "wrong");
    endQuestions(app.repo, linked.goalId);
    app.repo.insertEdge(linked.ids.X!, linked.ids.VB!, null);
    expect(await nextStep(app, provider, linked.chatId)).toEqual({ kind: "probe", claimId: linked.ids.VB });
  });

  it("teaches a premise proposed mid-Teach to a beginner, never probing it cold", async () => {
    const { app, provider } = setup();
    const g = goalWith(app, "measure");
    g.answered(g.a, "measure", "wrong");
    g.answered(g.b, "measure", "wrong");
    endQuestions(app.repo, g.goalId);
    g.answered(g.a, "check", "correct");
    g.answered(g.b, "check", "correct");
    for (let i = 0; i < 3; i++) g.answered(g.t, "check", "wrong");
    const p = addIdea(app.repo, g.goalId, "P", { under: [g.t], proposedFor: g.t });
    expect(await nextStep(app, provider, g.chatId)).toEqual({ kind: "teach", claimId: p });
  });

  it("closes an open click whose idea was learned elsewhere meanwhile", () => {
    const { app } = setup();
    const g = goalWith(app, "measure");
    app.repo.insertMessage(g.chatId, "tutor", [{ type: "card", card: { ...seededCard("OPEN", "measure", g.a), targetId: g.t } }]);
    expect(app.engine.openCardId(g.chatId)).not.toBeNull();
    addAnswer(app.repo, null, g.a, "check", "correct");
    expect(app.engine.openCardId(g.chatId)).toBeNull();
  });

  it("never lets an answer given elsewhere reach a goal's milestone", () => {
    const { app } = setup();
    const g = goalWith(app, "teach");
    addAnswer(app.repo, null, g.t, "check", "correct");
    expect(app.repo.knownSet([g.t]).has(g.t)).toBe(true);
    expect(g.stateOf(g.t)).not.toBe("known");
    expect(app.goal(g.goalId)!.tree!.milestones[0]!.state).toBe("current");
  });

  it("keeps click-only ideas out of Practice", () => {
    const { app } = setup();
    const g = goalWith(app, "teach");
    g.answered(g.a, "measure", "correct");
    expect(app.repo.unpracticedClaims()).not.toContain(g.a);
  });

  it("starts from the basics after a skip: earlier clicks stop placing anything", async () => {
    const { app, provider } = setup();
    const g = goalWith(app, "measure");
    g.answered(g.a, "measure", "correct");
    expect(g.stateOf(g.a)).toBe("placed");
    provider.scripts.push(teachIdea(() => g.a));
    await app.handle("goals.skipMeasure", { goalId: g.goalId });
    expect(g.stateOf(g.a)).toBe("ready");
    await idle(app, g.chatId);
    expect(lastCard(app, g.chatId).claimIds).toEqual([g.a]);
  });

  it("probes an untested idea in writing first only when its milestone's probe showed competence", async () => {
    for (const probed of [true, false]) {
      const { app, provider } = setup();
      const g = goalWith(app, "measure");
      g.answered(g.a, "measure", "correct");
      if (probed) g.answered(g.t, "probe", "wrong");
      endQuestions(app.repo, g.goalId);
      provider.scripts.push(async ({ input, call, say }) => {
        expect(input.prompt).toContain(probed ? "Claim to probe now" : "Claim to teach now");
        expect(input.prompt).toContain(`[${g.b}]`);
        if (probed) {
          await expect(call("ask", { kind: "check", question: "Does B hold?", claimIds: [g.b] })).rejects.toThrow(/written probe/);
          await call("ask", { kind: "probe", question: "Why does B hold here?", claimIds: [g.b], modelSolution: "Because." });
        } else {
          await expect(call("ask", { kind: "probe", question: "B in words?", claimIds: [g.b], modelSolution: "Because." })).rejects.toThrow(/being taught/);
          await say("Here is why B holds, from the ground up, one step at a time.");
          await call("ask", { kind: "check", question: "Does B hold?", claimIds: [g.b] });
        }
        return "";
      });
      app.engine.retry(g.chatId);
      await idle(app, g.chatId);
      expect(lastCard(app, g.chatId).kind).toBe(probed ? "probe" : "check");
    }
  });
});

describe("pace: too easy, too hard, and I know this already", () => {
  /** A tree goal whose milestone M rests on A and B, questions skipped: teaching starts at A. Returns ids. */
  async function teachingTree() {
    const ctx = setup();
    const { app, provider } = ctx;
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId) }, { key: "A", name: "A", statement: "A holds in this branch." }, { key: "B", name: "B", statement: "B holds in this branch." }],
        edges: [{ premise: "A", claim: "m" }, { premise: "B", claim: "m" }],
      });
      return "";
    });
    // Its first question, asked by the measure job the draft hands over to.
    provider.scripts.push(async ({ call, input }) => {
      const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)![1]!;
      await call("ask", { kind: "measure", question: "Which?", claimIds: [want], choices: ["x", "y", "z"], modelSolution: "x" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn M")).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const names = () => idsByName(app, chatId);
    return { ...ctx, goalId, chatId, names };
  }

  /** Skip the questions, then teach A up to its check (the step that follows is queued). */
  async function toFirstCheck(t: Awaited<ReturnType<typeof teachingTree>>) {
    const { app, provider, goalId, chatId, names } = t;
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use A here. Give one reason.", claimIds: [names().A!] });
      return "";
    });
    app.engine.skipMeasure(goalId);
    await idle(app, chatId);
    return lastCard(app, chatId);
  }

  it("too easy on a held check opens the next idea with a test-out probe, once, and the probe stays the open card after commit", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5, "A, since…"), felt: "easy" });
    let probeId = "";
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Marked: too easy");
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).toContain("tests out first");
      expect(res).toContain(`[${names().B}]`);
      await call("ask", { kind: "probe", question: "B, in your own words, here?", claimIds: [names().B!], modelSolution: "Because." });
      probeId = lastCard(app, chatId).id;
      expect(app.engine.openCardId(chatId)).toBe(probeId);
      return "";
    });
    await idle(app, chatId);
    const probe = lastCard(app, chatId);
    expect(probe.id).toBe(probeId);
    expect(probe.framing).toMatch(/too easy, so this one starts with a question/);
    const source = app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!;
    expect(source.felt).toBe("easy");
    expect(source.optIn).toBe(probeId);
    expect(app.engine.openCardId(chatId)).toBe(probeId);
    app.engine.answerCard(chatId, probeId, answer(5, "B because…"));
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: probeId, verdict: "correct" });
      expect(res).not.toContain("probe this claim");
      expect(res).toContain("Start teaching it");
      return "";
    });
    await idle(app, chatId);
  });

  it("reminds a step that moved to a probe, and forgot to ask it, to probe with no teaching first", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5, "A, since…"), felt: "easy" });
    provider.scripts.push(
      async ({ call }) => {
        expect(await call("grade", { cardId: check.id, verdict: "correct" })).toContain("tests out first");
        return "Held.";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain(`The claim to probe (ask kind "probe", with no teaching first):\n- [${names().B}]`);
        expect(input.prompt).not.toContain("Your lesson is on screen");
        await call("ask", { kind: "probe", question: "B, in your own words, here?", claimIds: [names().B!], modelSolution: "Because." });
        return "";
      },
    );
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("probe");
  });

  it("a too easy mark lapses when no new idea follows, and never wakes later", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    // B is already known, so after A the next step is the milestone itself (a target): no test-out.
    app.repo.insertEvidence({ claimId: names().B!, type: "self_reported", confidence: null, chatId, goalId, note: null, jobId: null });
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "easy" });
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).not.toContain("tests out first");
      await say("Here is the milestone itself, from what you now hold, one move at a time.");
      return "";
    });
    await idle(app, chatId);
    expect(app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!.optIn).toBe("lapsed");
  });

  it("too hard with \"I don't know\" on a Teach probe reaches the next step, which is marked smaller", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "easy" });
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: check.id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "B here?", claimIds: [names().B!], modelSolution: "Because." });
      return "";
    });
    await idle(app, chatId);
    const probe = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("marked it too hard");
      await say("B, from the ground up, with one worked example.");
      await call("ask", { kind: "check", question: "Use B. One reason.", claimIds: [names().B!] });
      return "";
    });
    app.engine.answerCard(chatId, probe.id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true, felt: "hard" });
    await idle(app, chatId);
    const miss = app.repo.evidence(names().B!).find((e) => e.cardKind === "probe")!;
    expect(miss).toMatchObject({ felt: "hard", targetId: current(app, t.goalId) });
    expect(lastCard(app, chatId).framing).toBe("Smaller steps for this one.");
  });

  it("\"I know this already\" in Teach marks the idea known from the card, moves on, and Undo revokes just that tap", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    const check = await toFirstCheck(t);
    expect(() => app.engine.knowFromCard(chatId, "01ARZ3NDEKTSV4RRFFQ69G5FAV")).toThrow(/closed/);
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("They marked A as already known");
      await say("On to B, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use B. One reason.", claimIds: [names().B!] });
      return "";
    });
    app.engine.knowFromCard(chatId, check.id);
    await idle(app, chatId);
    const closed = app.repo.findCard(chatId, check.id)!.card;
    expect(closed.answer).toMatchObject({ knownAlready: true });
    expect(closed.verdict).toBeNull();
    const tap = app.repo.evidenceRow(closed.knownTap!.evidenceId)!;
    expect(tap).toMatchObject({ type: "self_reported", targetId: current(app, goalId) });
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(true);
    expect(app.repo.schedule(names().A!)).not.toBeNull();
    expect(app.engine.cardFlags(chatId, closed).canUndoKnown).toBe(true);
    const bCard = lastCard(app, chatId);
    app.engine.unknowFromCard(chatId, check.id);
    expect(app.repo.evidenceRow(tap.id)!.revokedAt).not.toBeNull();
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(false);
    expect(app.repo.schedule(names().A!)).toBeNull();
    expect(app.engine.openCardId(chatId)).toBe(bCard.id);
    expect(() => app.engine.unknowFromCard(chatId, check.id)).not.toThrow();
    await idle(app, chatId);
  });

  it("Undo while the tap's next step is still waiting replaces that step with one from the committed state", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    const check = await toFirstCheck(t);
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain(`Claim to teach now:\n- [${names().A}]`);
      expect(input.prompt).not.toContain("already known");
      await say("A again, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use A. One reason.", claimIds: [names().A!] });
      return "";
    });
    app.engine.knowFromCard(chatId, check.id);
    app.engine.unknowFromCard(chatId, check.id);
    await idle(app, chatId);
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(false);
    expect(lastCard(app, chatId).claimIds).toEqual([names().A]);
    expect(app.engine.resumable(chatId)).toBeNull();
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(names().A);
  });

  it("after a too hard mark, the next new idea is taught, never probed cold", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "hard" });
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).toContain("Start teaching it");
      expect(res).not.toContain("probe this claim");
      await say("B, in smaller steps, with one worked example first.");
      return "";
    }, askCheck(() => ({ question: "Use B. One reason.", claimIds: [names().B!] })));
    await idle(app, chatId);
    expect(app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!.felt).toBe("hard");
    expect(lastCard(app, chatId).framing).toBe("Smaller steps for this one.");
  });

  it("\"I know this already\" in Measure: the search reads it as known, it uses a question while it stands, and the next job is told", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId } = t;
    const first = lastCard(app, chatId);
    expect(first.kind).toBe("measure");
    expect(first.framing).toMatch(/Misses here are expected/);
    let second = "";
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toMatch(/They said they already know \w, so Lati skipped that question/);
      expect(input.prompt).not.toContain("I don't know");
      expect(input.prompt).toContain("They reported knowing a part of this goal target");
      const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)!;
      await call("ask", { kind: "probe", question: "In your own words, here?", claimIds: [want[1]!], modelSolution: "x", rubric: ["Use Main", "one part", "another part"] });
      second = lastCard(app, chatId).id;
      return "";
    });
    app.engine.knowFromCard(chatId, first.id);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, first.id)!.card.answer).toMatchObject({ knownAlready: true });
    const d = GoalSnapshot.load(app.repo, goalId)!.current();
    expect(d.states.find((s) => s.claimId === first.claimIds[0])!.known).toBe(true);
    expect(second).not.toBe("");
  });

  it("rejects a partial grade on a plain click: the pick decides", async () => {
    const t = await teachingTree();
    const { app, provider, chatId } = t;
    const first = lastCard(app, chatId);
    app.engine.answerCard(chatId, first.id, { text: "", choice: "x", confidence: 4, reasoning: "", dontKnow: false });
    provider.scripts.push(async ({ call }) => {
      await expect(call("grade", { cardId: first.id, verdict: "partial" })).rejects.toThrow(/A plain click is correct or wrong/);
      const res = await call("grade", { cardId: first.id, verdict: "correct" });
      const want = /kind "(\w+)", claimIds \["([^"]+)"\]/.exec(res);
      if (want?.[1] === "probe") await call("ask", { kind: "probe", question: "In your own words, here?", claimIds: [want[2]!], modelSolution: "x", rubric: ["Use Main", "one part", "another part"] });
      else if (want) await call("ask", { kind: "measure", question: "Which?", claimIds: [want[2]!], choices: ["x", "y", "z"], modelSolution: "x" });
      return "";
    });
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, first.id)!.card.verdict).toBe("correct");
  });

  it("keeps answers away from the renderer until a card is graded", async () => {
    const t = await teachingTree();
    const { app, chatId } = t;
    const view = await app.handle("chats.get", { chatId });
    const card = view.messages.flatMap((m) => m.parts).flatMap((p) => (p.type === "card" ? [p.card] : [])).at(-1)!;
    expect(card.modelSolution).toBeNull();
    expect(card.isTarget).toBe(false);
    expect(view.goal!.goal.capstoneRubric).toBeNull();
  });

  it("shows the resume cue on every other eligible return to a check left open, and never on a fresh one", async () => {
    const t = await teachingTree();
    const { app, chatId } = t;
    const check = await toFirstCheck(t);
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: false });
    const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    app.repo.db.prepare("INSERT INTO card_events (id, chat_id, card_id, event, meta, at) VALUES (?, ?, ?, 'exposed', NULL, ?)").run("01ARZ3NDEKTSV4RRFFQ69G5FA1", chatId, check.id, old);
    app.repo.db.prepare("DELETE FROM card_events WHERE event = 'returned'").run();
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: true });
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: false });
  });
});
