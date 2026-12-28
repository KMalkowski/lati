import type { Card } from "@lati/contracts";
import { GoalSnapshot } from "./goal-snapshot.ts";
import { describe, expect, it } from "vitest";
import { type LatiApp } from "./app.ts";
import { addAnswer, addIdea, idle, openApp, seedTree, sleep, until } from "./test-support.ts";
import { aborted, allMet, answer, askCheck, checkMilestone, current, DONT_KNOW, FakeProvider, idsByName, jobsOf, lastCard, measureCard, milestone, noticesOf, outcome, outlineScript, partsOf, rubric3, type Script, seededCard, setup, teachIdea, textsOf, treeGoal } from "./test-tutor.ts";

describe("engine: the learning loop", () => {
  it("places the edge by click, probes the milestone in writing, teaches with the ladder, and reaches the goal", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", milestones: ["Routing"], ideas: { Packets: ["Routing"], Bits: ["Packets"] } });
    const { Routing: routing, Packets: packets, Bits: bits } = ids as { Routing: string; Packets: string; Bits: string };
    addAnswer(app.repo, goalId, bits, "measure", "correct");
    provider.scripts.push(async ({ call }) => {
      await expect(call("ask", { kind: "measure", choices: ["Forwards", "Stores", "Drops"], question: "What does a router do?", claimIds: [routing], modelSolution: "Forwards" })).rejects.toThrow(/this claim alone/);
      await expect(call("ask", { kind: "measure", question: "How does data travel?", claimIds: [packets], modelSolution: "Yes" })).rejects.toThrow(/choices/);
      await expect(call("ask", { kind: "measure", question: "How?", choices: ["In packets", "In packets ", "As a stream"], claimIds: [packets], modelSolution: "Yes" })).rejects.toThrow(/three or four/);
      await expect(call("ask", { kind: "measure", question: "How?", choices: ["In packets", "As a stream", "By post"], claimIds: [packets] })).rejects.toThrow(/modelSolution/);
      await call("ask", { kind: "measure", choices: ["In packets", "As one stream", "By post", "In packets?"], question: "How does an email travel?", claimIds: [packets], modelSolution: "In packets" });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("measure");

    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain('kind "probe"');
      expect(res).toContain(routing);
      await expect(call("ask", { kind: "probe", question: "Route it", choices: ["A", "B", "C"], claimIds: [routing], modelSolution: "x" })).rejects.toThrow(/own words/);
      await call("ask", { kind: "probe", question: "A packet leaves your laptop for a server across the world. Who decides its path, and how?", claimIds: [routing], modelSolution: "Each router, hop by hop.", rubric: rubric3("Routing") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "In packets", text: "" });
    await idle(app, chatId);
    expect(app.repo.knownSet([packets]).has(packets)).toBe(false);
    expect(() => app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(4), text: "" })).toThrow(/own words/);

    // The probe misses, which ends the questions. Packets is placed, so teaching starts above it, at Routing.
    provider.scripts.push(
      async ({ call }) => {
        const card = lastCard(app, chatId);
        expect(await call("grade", { cardId: card.id, rubric: allMet(card, false) })).toContain("Measuring is complete");
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Maybe"], question: "One more?", claimIds: [bits], modelSolution: "Yes" })).rejects.toThrow(/Measuring is complete/);
        return "That's all the questions.";
      },
      async ({ call, input, say }) => {
        expect(input.prompt).toContain(`Claim to teach now:\n- [${routing}]`);
        expect(input.prompt).toContain("placed: rely on it");
        await say("Two networks, one packet.");
        await call("ask", { kind: "predict", question: "Guess: how does a packet find its way?", claimIds: [routing] });
        return "";
      },
    );
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "The sender plans the whole route."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(app.goal(goalId)!.tree!.branches.Routing!.find((i) => i.id === packets)!.state).toBe("placed");

    const checkStep = (question: string): Script => async ({ call, input }) => {
      expect(input.prompt).toContain("Ask its check now");
      expect(input.prompt).toContain("`material`");
      await call("ask", { kind: "check", question, claimIds: [routing], modelSolution: "hop by hop", material: "| Router | Next hop |\n|---|---|\n| R1 | R2 |", rubric: rubric3("Routing") });
      return "";
    };
    provider.scripts.push(
      async ({ call }) => {
        await expect(call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).rejects.toThrow(/Predictions aren't graded/);
        await expect(call("ask", { kind: "check", question: "Check 1", claimIds: [routing] })).rejects.toThrow(/its own step/);
        return "";
      },
      async ({ say }) => {
        await say("Each router reads the destination and hands the packet one hop closer. Nobody plans the whole route.");
        return "";
      },
      async ({ call }) => {
        await expect(call("ask", { kind: "check", question: "Check 1", choices: ["A", "B", "C"], claimIds: [routing], modelSolution: "x", rubric: rubric3("Routing") })).rejects.toThrow(/own words/);
        await call("ask", { kind: "check", question: "Check 1", claimIds: [routing], modelSolution: "hop by hop", rubric: rubric3("Routing") });
        return "";
      },
    );
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(3), confidence: null });
    await idle(app, chatId);

    for (const n of [1, 2]) {
      provider.scripts.push(async ({ call, say }) => {
        const card = lastCard(app, chatId);
        const res = await call("grade", { cardId: card.id, rubric: allMet(card, false) });
        expect(res).toContain("Not held yet");
        expect(res).toContain("its own step");
        await say("Your answer assumes a central map of the network. There isn't one; each hop decides locally.");
        return "";
      }, checkStep(`Check ${n + 1}`));
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
      expect(lastCard(app, chatId).question).toBe(`Check ${n + 1}`);
    }

    // Rechecks used up: the placed part gets a written probe before any missing premise is asked for.
    provider.scripts.push(async ({ call }) => {
      const card = lastCard(app, chatId);
      const res = await call("grade", { cardId: card.id, rubric: allMet(card, false) });
      expect(res).toContain("only clicked through");
      expect(res).toContain(packets);
      await expect(call("ask", { kind: "check", question: "Packets?", claimIds: [packets] })).rejects.toThrow(/written probe/);
      await call("ask", { kind: "probe", question: "An email leaves your laptop. What happens to it before the first router?", claimIds: [packets], modelSolution: "It's split into packets." });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(3));
    await idle(app, chatId);

    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).toContain("Routing");
      await say("You have packets. Now: each router only looks one hop ahead, and picks the next one.");
      return "";
    }, checkStep("Routing again?"));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5, "Split into packets, each addressed."));
    await idle(app, chatId);
    expect(app.repo.knownSet([packets]).has(packets)).toBe(true);

    // Nothing placed is left under it: now a missing premise.
    provider.scripts.push(
      async ({ call, say }) => {
        const card = lastCard(app, chatId);
        expect(await call("grade", { cardId: card.id, rubric: allMet(card, false) })).toContain("propose_premise");
        await say("Something underneath is missing: how a router even knows where a packet is going.");
        await expect(call("ask", { kind: "check", question: "too early", claimIds: [routing] })).rejects.toThrow(/propose_premise first/);
        expect(await call("propose_premise", { claimId: routing, name: "Addresses", statement: "Every packet carries a destination address." })).toContain("end your turn");
        await expect(call("ask", { kind: "check", question: "What does a packet carry?", claimIds: [idsByName(app, chatId).Addresses!] })).rejects.toThrow(/end your turn/);
        await say("Every packet carries the address it is going to, the way a letter carries one on its envelope.");
        return "";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain("Your lesson is on screen");
        expect(input.prompt).toContain(idsByName(app, chatId).Addresses!);
        await call("ask", { kind: "check", question: "What does a packet carry?", claimIds: [idsByName(app, chatId).Addresses!] });
        return "";
      },
    );
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(3));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === idsByName(app, chatId).Addresses)!.proposedFor).toBe(routing);

    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).toContain("Routing");
      await say("With an address on every packet, each router can pick the next hop by looking it up.");
      return "";
    }, checkStep("Now routing?"));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);

    provider.scripts.push(async ({ call }) => {
      const card = lastCard(app, chatId);
      expect(await call("grade", { cardId: card.id, rubric: allMet(card) })).toContain("milestone is reached");
      return "You now hold routing.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "done", closedReason: "reached" });
    expect(app.repo.schedule(routing)).not.toBeNull();
    expect(app.repo.schedule(packets)).not.toBeNull();
    expect(app.repo.schedule(bits)).toBeNull();
  });

  it("discards pending graph writes when a job fails", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", name: "X", statement: "X is a thing that holds." }],
        edges: [{ premise: "x", claim: "m" }],
      });
      throw new Error("provider crashed");
    });
    const started = await treeGoal(app, provider, "Learn X");
    goalId = started.goalId;
    const chatId = started.chatId;
    await idle(app, chatId);
    expect(app.repo.claimCount()).toBe(1);
    expect(app.repo.pendingClaimIds().size).toBe(0);
    expect(app.repo.goal(goalId)!.stage).toBe("draft");
    const notices = partsOf(app, chatId).filter((p) => p.type === "notice");
    expect(notices.at(-1)).toMatchObject({ tone: "warning" });
  });

  it("sends one follow-up when a required tool is missing", async () => {
    const { app, provider } = setup();
    provider.scripts.push(
      async () => "Here is a tree in prose instead.",
      async ({ input, call }) => {
        expect(input.prompt).toContain("without calling add_draft_tree");
        await call("add_draft_tree", {
          targets: ["m"],
          claims: [
            { key: "m", existingId: current(app, app.repo.chat(chatId)!.goalId!) },
            { key: "b", name: "YBase", statement: "Y's base holds always." },
          ],
          edges: [{ premise: "b", claim: "m" }],
        });
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Y?", claimIds: [idsByName(app, chatId).YBase!], modelSolution: "Yes" });
        return "";
      },
    );
    const { chatId } = await treeGoal(app, provider, "Learn Y");
    await idle(app, chatId);
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("measure");
  });

  it("runs practice: problem, grade, reschedule, and keeps a miss available for a retest", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const b = app.repo.insertClaim({ name: "Routing", statement: "Routers forward packets hop by hop.", jobId: null });
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const later = new Date(Date.now() + 5 * 86_400_000).toISOString();
    app.repo.setSchedule(a.id, 2, past);
    app.repo.setSchedule(b.id, 1, later);

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain(a.id);
      expect(input.prompt).not.toContain(b.id);
      await expect(call("ask", { kind: "problem", question: "A file is sent…", claimIds: [a.id] })).rejects.toThrow(/modelSolution/);
      await call("ask", { kind: "problem", question: "A file is sent across the internet. What happens to it?", claimIds: [a.id], modelSolution: "Split into packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);

    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "wrong" }] });
      expect(res).toContain("model solution");
      return "You were stuck at how the data is divided.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "It goes as one big stream", choice: null, confidence: 3, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    // A miss sends the claim back to one day and makes it unknown again.
    const sched = app.repo.schedule(a.id)!;
    expect(sched.step).toBe(0);
    expect(app.repo.knownSet([a.id]).has(a.id)).toBe(false);

    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain(a.id);
      expect(input.prompt).toContain("Pose the next problem");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "problem", question: "Retest", claimIds: [a.id], modelSolution: "x" });
      return "";
    });
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
  });

  it("leaves a card ungraded when the job fails after grading, so Retry works", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", milestones: ["Z"], ideas: { ZBase: ["Z"] } });
    addAnswer(app.repo, goalId, ids.ZBase!, "measure", "wrong");
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(ids.ZBase!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);

    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "wrong" });
      throw new Error("provider exited");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(ids.ZBase!)).toHaveLength(1);
    expect(app.repo.providerSession(chatId)).toBeNull();

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("<recap>");
      expect(await call("grade", { cardId: card.id, verdict: "wrong" })).toContain("Measuring is complete");
      return "That's the questions done.";
    }, teachIdea(() => ids.ZBase!));
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBe("wrong");
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
  });

  it("keeps one chat's pending claims invisible to another", async () => {
    const { app, provider } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let pendingId = "";
    let firstGoal = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, firstGoal) }, { key: "p", name: "Photons", statement: "Light comes in photons." }], edges: [{ premise: "p", claim: "m" }] });
      pendingId = app.repo.pendingClaimIds().values().next().value!;
      await gate;
      throw new Error("first chat fails");
    });
    const one = await treeGoal(app, provider, "Learn photons", [milestone("photons", "Photon picture")]);
    firstGoal = one.goalId;
    const first = one.chatId;
    await sleep(20);
    let secondGoal = "";
    provider.scripts.push(outlineScript([milestone("light", "Light picture")]));
    const second = app.engine.createGoal("Learn light");
    await idle(app, second);
    secondGoal = app.repo.chat(second)!.goalId!;
    provider.scripts.push(async ({ call }) => {
      const found = await call("search_claims", { query: "photons light" });
      expect(found).toContain("Light picture");
      expect(found).not.toContain(pendingId);
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, secondGoal) }, { key: "p", existingId: pendingId }], edges: [{ premise: "p", claim: "m" }] }),
      ).rejects.toThrow(/No existing claim/);
      return "Which part of light?";
    });
    app.engine.startOutline(secondGoal, 1, ["light"]);
    await idle(app, second);
    release();
    await idle(app, first);
    expect(app.repo.claimCount()).toBe(2);
  });

  it("only lets a card speak for the claims the rules allow", async () => {
    const { app, provider } = setup();
    const { chatId, ids } = seedTree(app.repo, { at: "measure", milestones: ["Top"], ideas: { Base: ["Top"] } });
    provider.scripts.push(async ({ call }) => {
      await expect(call("ask", { ...measureCard(ids.Top!), claimIds: [ids.Top, ids.Base] })).rejects.toThrow(/this claim alone/);
      await expect(call("ask", measureCard(ids.Top!))).rejects.toThrow(/this claim alone/);
      await expect(call("ask", { kind: "probe", question: "Top in words?", claimIds: [ids.Top], modelSolution: "Yes", rubric: rubric3("Top") })).rejects.toThrow(/this claim alone/);
      await call("ask", measureCard(ids.Base!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId)).toMatchObject({ kind: "measure", claimIds: [ids.Base] });
  });

  it("reworks the lesson from a note sent while reading: the question pauses with no grade", async () => {
    const { app, provider } = setup();
    const { chatId, ids } = seedTree(app.repo, { at: "teach", ideas: { LeafX: ["T"] } });
    const x = ids.LeafX!;
    provider.scripts.push(teachIdea(() => x, "Check X"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    const first = lastCard(app, chatId);

    const note = "“explained from what you already hold”\nI don't hold any of that yet";
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("sent this note while reading your lesson");
      expect(input.prompt).toContain("NOT an attempt");
      expect(input.prompt).toContain("I don't hold any of that yet");
      await expect(call("grade", { cardId: first.id, verdict: "wrong" })).rejects.toThrow();
      await say("Here it is again, from one step further back.");
      await call("ask", { kind: "check", question: "Check X afresh", claimIds: [x] });
      return "";
    });
    app.engine.sendNote(chatId, note);
    expect(() => app.engine.sendNote(chatId, "More")).toThrow(/Wait for the tutor/);
    await idle(app, chatId);

    expect(textsOf(app, chatId)).toContain(note);
    expect(app.repo.findCard(chatId, first.id)!.card).toMatchObject({ answer: null, verdict: null, pausedForBackground: true });
    expect(lastCard(app, chatId).question).toBe("Check X afresh");
    expect(() => app.engine.answerCard(chatId, first.id, answer(5))).toThrow(/paused/);
  });

  it("sends a note on a question that can't pause as a message, and leaves the question open", async () => {
    const { app, provider } = setup();
    const { chatId, ids } = seedTree(app.repo, { at: "measure", ideas: { LeafX: ["T"] } });
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(ids.LeafX!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const open = lastCard(app, chatId);

    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain("sent this as a note while working");
      expect(input.prompt).toContain("without giving the answer away");
      return "“Holds” here means it stays true in every case.";
    });
    app.engine.sendNote(chatId, "what does holds mean here");
    await idle(app, chatId);
    expect(lastCard(app, chatId)).toMatchObject({ id: open.id, answer: null });
    expect(lastCard(app, chatId).pausedForBackground).toBeUndefined();
  });

  it("after a proposed premise is held, returns to the original claim, not another ready branch", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { LeafX: ["T"], LeafZ: ["T"] } });
    const [x, z] = [ids.LeafX!, ids.LeafZ!];
    provider.scripts.push(teachIdea(() => x, "Check X"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) {
      provider.scripts.push(async ({ call, say }) => {
        await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
        await say("A repair of the gap your reasoning shows, before the next check.");
        return "";
      }, askCheck(() => ({ question: "Check X again", claimIds: [x] })));
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      await call("propose_premise", { claimId: x, name: "PremiseP", statement: "Premise P holds." });
      await say("Underneath X there is P. Here is P, explained from the ground up.");
      return "";
    }, askCheck(() => ({ question: "Check P", claimIds: [idsByName(app, chatId).PremiseP!] })));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("PremiseP");
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Held.");
      expect(res).toContain(x);
      expect(res).not.toContain(z);
      return "Now back to X.";
    }, async ({ call, say }) => {
      await say("With P in hand, X follows: here is the step from P to X.");
      await call("ask", { kind: "check", question: "Check X once more", claimIds: [x] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(x);
  });

  it("keeps a failed learning step retryable across a restart, even after a failed side question", async () => {
    const { app, provider, dir } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", milestones: ["W"], ideas: { WBase: ["W"] } });
    addAnswer(app.repo, goalId, ids.WBase!, "measure", "wrong");
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(ids.WBase!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    provider.scripts.push(async () => {
      throw new Error("usage limit");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    provider.scripts.push(async () => {
      throw new Error("side question failed too");
    });
    app.engine.send(chatId, "What does W mean?");
    await idle(app, chatId);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: card.id } });

    const again = openApp(provider, { dir });
    again.start();
    expect(again.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: card.id } });
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "wrong" });
      return "Noted.";
    }, teachIdea(() => ids.WBase!));
    again.engine.retry(chatId);
    await idle(again, chatId);
    expect(again.repo.goal(goalId)!.stage).toBe("teach");
    expect(again.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "message", text: "What does W mean?" } });
  });

  it("setting aside the claim being taught retires its open card and moves on", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, a, b, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(teachIdea(() => b, "Check B"));
    await app.handle("goals.planAction", { goalId, claimId: a, action: "park" });
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)).toBeNull();
    expect(lastCard(app, chatId).claimIds).toEqual([b]);
  });

  it("refuses a card on a claim set aside while the job runs, and points to the next claim", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    const [a, b] = [ids.A!, ids.B!];
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await app.handle("goals.planAction", { goalId, claimId: a, action: "park" });
      await expect(call("ask", { kind: "check", question: "Check A", claimIds: [a] })).rejects.toThrow(`Move on to [${b}]`);
      await expect(call("ask", { kind: "check", question: "Check B now", claimIds: [b] })).rejects.toThrow(/Teach before you check/);
      await say("Then on to B, built from what you already hold, one step at a time.");
      await call("ask", { kind: "check", question: "Check B", claimIds: [b] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([b]);
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(b);
  });

  /** A goal teaching A (an idea under the milestone T), its first check on A asked and waiting. */
  async function checkOnA(app: LatiApp, provider: FakeProvider) {
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    provider.scripts.push(teachIdea(() => ids.A!, "Check A"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    return { chatId, goalId, a: ids.A!, t: ids.T!, check: lastCard(app, chatId) };
  }

  it("repairs a check that wasn't held in writing, straight to a new check: no prediction to skip the repair", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: check.id, verdict: "partial" })).toContain("your thinking isn't shown");
      await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a] })).rejects.toThrow(/thinking isn't shown/);
      await expect(call("ask", { kind: "predict", question: "Guess what A does here?", claimIds: [a] })).rejects.toThrow(/This is a repair/);
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a] })).rejects.toThrow(/end your turn/);
      return "";
    }, askCheck(() => ({ question: "Check A again", claimIds: [a] })));
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId)).toMatchObject({ kind: "check", question: "Check A again" });
  });

  /** A goal teaching A, then B (both under the milestone T), its first check on A asked and waiting. */
  async function checkOnAthenB(app: LatiApp, provider: FakeProvider) {
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    provider.scripts.push(teachIdea(() => ids.A!, "Check A"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    return { chatId, goalId, a: ids.A!, b: ids.B!, t: ids.T!, check: lastCard(app, chatId) };
  }

  it("after a grade, teaches in one turn and asks the check in the next, with the same tools, in one message", async () => {
    const { app, provider } = setup();
    const { chatId, b, check } = await checkOnAthenB(app, provider);
    const table = "| Principle | Guideline |\n|---|---|\n| 1 Perceivable | 1.1 Text alternatives |";
    provider.scripts.push(
      async ({ call, say }) => {
        const res = await call("grade", { cardId: check.id, verdict: "correct" });
        expect(res).toContain("Next claim");
        expect(res).toContain("Lati asks you for the check next");
        await expect(call("ask", { kind: "check", question: "Use B.", claimIds: [b] })).rejects.toThrow(/end your turn/);
        await say(`B follows from A in one move. Here is how the numbers line up:\n\n${table}`);
        return "";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain("Your lesson is on screen");
        expect(input.prompt).toContain(`[${b}] B`);
        await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [b] })).rejects.toThrow(/can only open the step/);
        await expect(call("ask", { kind: "check", question: "Too long", claimIds: [b], material: "x".repeat(3_001) })).rejects.toThrow(/3000|3,000/);
        await call("ask", { kind: "check", question: "Which guideline covers alt text? One reason.", claimIds: [b], material: table });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    const [first, second] = provider.inputs.slice(-2);
    expect(second!.tools.map((t) => t.name)).toEqual(first!.tools.map((t) => t.name));
    const card = lastCard(app, chatId);
    expect(card).toMatchObject({ kind: "check", claimIds: [b], material: table });
    const message = app.repo.messages(chatId).find((m) => m.parts.some((p) => p.type === "card" && p.card.id === card.id))!;
    expect(message.parts.map((p) => p.type)).toEqual(["text", "card"]);
    // Side questions, a fresh session's recap and the grade all see the material.
    app.repo.setProviderSession(chatId, null);
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt.match(/<recap>[\s\S]*<\/recap>/)?.[0]).toContain("[material: | Principle | Guideline |");
      expect(input.prompt.replace(/<recap>[\s\S]*<\/recap>/, "")).toContain(table);
      return "It's about alt text.";
    });
    app.engine.send(chatId, "What does the table show?");
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain(`Material shown in the card:\n${table}`);
      throw new Error("far enough");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.error).toBe("far enough");
  });

  it("lets a prediction open the step after a grade, with no second turn", async () => {
    const { app, provider } = setup();
    const { chatId, b, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: check.id, verdict: "correct" })).toContain("or open with a prediction");
      await say("Here is a case where A alone doesn't settle it.");
      await call("ask", { kind: "predict", question: "What happens here?", claimIds: [b] });
      return "";
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 1);
    expect(lastCard(app, chatId).kind).toBe("predict");
  });

  it("asks for a grade still owed with the plain follow-up, and keeps today's wording after the first turn", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async () => "Let me look at your answer.",
      async ({ call, say, input }) => {
        expect(input.prompt).toContain("without calling grade and ask");
        expect(input.prompt).not.toContain("Your lesson is on screen");
        // Before its grade the step may move to another claim, so the follow-up names none.
        expect(input.prompt).not.toContain("The claim being taught");
        expect(await call("grade", { cardId: check.id, verdict: "partial" })).toContain("ask a new check in a different form");
        await say("You had the first half; the second half follows because A holds in every case like this.");
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("needs a lesson on a proposed premise before its check, even after prose written for the old claim", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const goalId = app.repo.chat(chatId)!.goalId!;
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, a, "check", "wrong");
    provider.scripts.push(
      async ({ call, say }) => {
        expect(await call("grade", { cardId: check.id, verdict: "wrong" })).toContain("propose_premise");
        await say("Your answer shows a gap under A that more repair of A won't close.");
        return "";
      },
      async ({ call, say }) => {
        // Turn 2: the premise was owed. The prose above was about A, so the premise's check needs its own lesson.
        expect(await call("propose_premise", { claimId: a, name: "P", statement: "P holds underneath A." })).toContain("Teach it now, then Lati returns");
        const p = idsByName(app, chatId).P!;
        await expect(call("ask", { kind: "check", question: "Check P", claimIds: [p] })).rejects.toThrow(/Teach before you check/);
        await say("Underneath A there is P. Here is P, explained from the ground up.");
        await call("ask", { kind: "check", question: "Check P", claimIds: [p] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(lastCard(app, chatId).question).toBe("Check P");
  });

  it("ends a milestone's turn when the premise it proposes is already known, with no loop", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach" });
    const t = ids.T!;
    const k = app.repo.insertClaim({ name: "K", statement: "K holds underneath T.", jobId: null });
    addAnswer(app.repo, null, k.id, "check", "correct");
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, t, "check", "wrong");
    app.repo.updateGoal(goalId, { checkDue: t });
    provider.scripts.push(checkMilestone(() => t, "Check T"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: card.id, rubric: allMet(card, false) })).toContain("propose_premise");
      const res = await call("propose_premise", { claimId: t, name: "K", statement: "K holds underneath T." });
      expect(res).toContain("already known");
      expect(res).toContain("end your turn with no card");
      await say("You already hold K. T follows from K directly: whenever K holds, so does T, here and everywhere.");
      return "";
    }, checkMilestone(() => t, "Check T again"));
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, card.id, answer(4));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(lastCard(app, chatId).question).toBe("Check T again");
  });

  it("discards the grade when the learner stops between the lesson and its check, and Retry runs the step again", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      app.engine.cancel(chatId);
      return "";
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 1);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: check.id } });
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a] })),
    );
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("recaps the lesson this step already wrote when its session is lost before the check", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const lesson = `You had the first half; the second half follows because A holds in every case like this. ${"More detail. ".repeat(150)}End of lesson.`;
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say(lesson);
        return "";
      },
      async () => {
        throw new Error("No conversation found with session ID: s1");
      },
      async ({ call, input }) => {
        expect(input.resumeSessionId).toBeNull();
        expect(input.prompt).toContain("End of lesson.");
        expect(input.prompt).toContain(`[${a}] A`);
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("tells a tutor whose lesson is already up to end the turn, and keeps the plain follow-up after a short first turn", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a] })).rejects.toThrow(/Your lesson is on screen: end your turn now/);
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a] })),
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    const again = lastCard(app, chatId);
    // A first turn that wrote under 40 characters gets the plain follow-up, and the floor still wants a lesson.
    provider.scripts.push(
      async ({ call }) => {
        await call("grade", { cardId: again.id, verdict: "partial" });
        return "Close.";
      },
      async ({ call, say, input }) => {
        expect(input.prompt).not.toContain("Your lesson is on screen");
        expect(input.prompt).toContain(`The claim being taught:\n- [${a}] A`);
        await expect(call("ask", { kind: "check", question: "Check A, third", claimIds: [a] })).rejects.toThrow(/Teach before you check/);
        await say("The half you missed: A holds in every case like this one, so the second step follows.");
        await call("ask", { kind: "check", question: "Check A, third", claimIds: [a] });
        return "";
      },
    );
    app.engine.answerCard(chatId, again.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A, third");
  });

  it("lets a claim the learner moves to in the check turn open with a prediction, after its own setup", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, b, t, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "correct" });
        await say("B follows from A in one move: whatever A gives you here, B adds the one step after it.");
        return "";
      },
      async ({ call, say }) => {
        await app.handle("goals.planAction", { goalId, claimId: b, action: "park" });
        await expect(call("ask", { kind: "check", question: "Use B.", claimIds: [b] })).rejects.toThrow(/Move on to/);
        await expect(call("ask", { kind: "predict", question: "What does T say here?", claimIds: [t] })).rejects.toThrow(/Set up the new case/);
        await say("Here is a case where A alone doesn't settle T.");
        await call("ask", { kind: "predict", question: "What does T say here?", claimIds: [t] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(lastCard(app, chatId)).toMatchObject({ kind: "predict", claimIds: [t] });
  });

  it("fails a step that hangs after its lesson, before the check, and Retry runs it again", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say, signal }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await aborted(signal);
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a] })),
    );
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("drops the lesson and the grade when the learner moves on during the check turn", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("A lesson the learner moves on from before its check.");
        return "";
      },
      async ({ signal }) => {
        app.engine.wrapUp(goalId);
        await aborted(signal);
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    const texts = app.repo.visibleMessages(chatId).flatMap((m) => m.parts).flatMap((p) => (p.type === "text" ? [p.text] : []));
    expect(texts.some((x) => x.includes("moves on from"))).toBe(false);
  });

  it("points a repair whose claim the learner just set aside to the next claim, not to the repair", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await app.handle("goals.planAction", { goalId, claimId: a, action: "park" });
      const err = await call("ask", { kind: "predict", question: "Guess what A does here?", claimIds: [a] }).catch((e: Error) => e.message);
      expect(err).toContain("Move on to");
      expect(err).not.toContain("This is a repair");
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
  });

  it("refuses a prediction in a milestone's repair with the milestone's own next move: end the turn, no card", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach" });
    const t = ids.T!;
    app.repo.updateGoal(goalId, { checkDue: t });
    provider.scripts.push(checkMilestone(() => t, "Check T"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    const check = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, rubric: allMet(check, false) });
      const err = await call("ask", { kind: "predict", question: "Guess?", claimIds: [t] }).catch((e: Error) => e.message);
      expect(err).toContain("This is a repair");
      expect(err).toContain("end your turn with no card");
      await say("Your answer missed why T holds: it follows from the case itself, every time.");
      return "";
    }, checkMilestone(() => t, "Check T again"));
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("wrong");
    expect(lastCard(app, chatId).question).toBe("Check T again");
  });

  it("keeps a step whose card was shown when the provider then goes quiet, grade included", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, a, t, check } = await checkOnA(app, provider);
    const activity: (string | null | undefined)[] = [];
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call, emit, signal }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
      activity.push(app.engine.jobState(chatId)?.activity);
      // The ask's own label can arrive after its result; then Claude starts the request that ends the turn, and no
      // reply ever comes.
      await emit({ type: "activity", label: "Writing a question" });
      activity.push(app.engine.jobState(chatId)?.activity);
      await emit({ type: "activity", label: "Thinking" });
      activity.push(app.engine.jobState(chatId)?.activity);
      await emit({ type: "activity", label: "Claude usage limit reached. It resets at 18:00.", urgent: true });
      activity.push(app.engine.jobState(chatId)?.activity);
      await aborted(signal);
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(activity).toEqual(["Finishing up", "Finishing up", "Finishing up", "Claude usage limit reached. It resets at 18:00."]);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(partsOf(app, chatId).some((p) => p.type === "notice" && p.tone === "warning")).toBe(false);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId)).toMatchObject({ kind: "check", question: "Check A again", verdict: null });
    expect(app.repo.providerSession(chatId)).toBeNull();
    const again = lastCard(app, chatId);
    provider.scripts.push(async ({ input, call, say }) => {
      expect(input.resumeSessionId).toBeNull();
      expect(input.prompt.match(/<recap>[\s\S]*<\/recap>/)?.[0]).toContain("tutor card (check): Check A again");
      expect(await call("grade", { cardId: again.id, verdict: "correct" })).toContain("Next claim");
      await say("T builds on A: since A holds in every case like this, T follows directly.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check T", claimIds: [t], modelSolution: "T", rubric: rubric3("T") });
      return "";
    });
    app.engine.answerCard(chatId, again.id, answer(5));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(app.repo.findCard(chatId, again.id)?.card.verdict).toBe("correct");
    expect(lastCard(app, chatId).question).toBe("Check T");
  });

  /** A's check graded partial and repaired; the next turn shows a new check, then hangs. */
  const hangsAfterCard = (app: LatiApp, chatId: string, a: string, check: Card, shown: () => void): Script[] => [
    async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    },
    async ({ call, signal }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
      shown();
      await aborted(signal);
      return "";
    },
  ];

  it("keeps a step whose card was shown when the learner stops the hung turn, but not when they move on", async () => {
    const { app, provider } = setup();
    const one = await checkOnA(app, provider);
    provider.scripts.push(...hangsAfterCard(app, one.chatId, one.a, one.check, () => app.engine.cancel(one.chatId)));
    app.engine.answerCard(one.chatId, one.check.id, answer(4));
    await idle(app, one.chatId);
    expect(outcome(app, one.chatId).status.status).toBe("done");
    expect(app.repo.messages(one.chatId).flatMap((m) => m.parts).some((p) => p.type === "notice" && p.text.startsWith("Stopped"))).toBe(false);
    expect(app.repo.findCard(one.chatId, one.check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, one.chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(one.chatId)).toBeNull();

    // Stop wins over an error the provider sends before the interrupt lands.
    const race = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: race.check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [race.a] });
      app.engine.cancel(race.chatId);
      throw new Error("API Error: socket closed");
    });
    app.engine.answerCard(race.chatId, race.check.id, answer(4));
    await idle(app, race.chatId);
    expect(outcome(app, race.chatId).status.status).toBe("done");
    expect(app.repo.findCard(race.chatId, race.check.id)?.card.verdict).toBe("partial");

    // The learner sets A aside (its new card goes with it), then stops: the step is kept, and nothing more starts.
    const parked = await checkOnA(app, provider);
    const parkedGoal = app.repo.chat(parked.chatId)!.goalId!;
    let parking: Promise<unknown> = Promise.resolve();
    provider.scripts.push(
      ...hangsAfterCard(app, parked.chatId, parked.a, parked.check, () => {
        parking = app.handle("goals.planAction", { goalId: parkedGoal, claimId: parked.a, action: "park" }).then(() => app.engine.cancel(parked.chatId));
      }),
    );
    const prompts = provider.prompts.length;
    app.engine.answerCard(parked.chatId, parked.check.id, answer(4));
    await idle(app, parked.chatId);
    await parking;
    await idle(app, parked.chatId);
    expect(outcome(app, parked.chatId).status.status).toBe("done");
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(app.engine.resumable(parked.chatId)).toMatchObject({ kind: "continue" });

    const two = await checkOnA(app, provider);
    provider.scripts.push(...hangsAfterCard(app, two.chatId, two.a, two.check, () => app.engine.wrapUp(two.goalId)));
    app.engine.answerCard(two.chatId, two.check.id, answer(4));
    await idle(app, two.chatId);
    expect(outcome(app, two.chatId).status).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.repo.findCard(two.chatId, two.check.id)?.card.verdict).toBeNull();
    expect(lastCard(app, two.chatId).id).toBe(two.check.id);
  });

  it("keeps a step whose card was shown when Lati quits during its ending", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    let quit: Promise<boolean> = Promise.resolve(true);
    provider.scripts.push(...hangsAfterCard(app, chatId, a, check, () => (quit = app.engine.shutdown())));
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(await quit).toBe(true);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(chatId)).toBeNull();
  });

  it("keeps a step whose session is reported lost after its card, rather than running the turn again", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
      throw new Error("No conversation found with session ID: s1");
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(chatId)).toBeNull();
  });

  it("never keeps a step that hit a bug in Lati after its card", async () => {
    const provider = new FakeProvider();
    let broken = false;
    // Lati's own code throwing while it handles a provider event: not a failure the provider reported.
    const app = openApp(provider, {
      emit: () => {
        if (!broken) return;
        broken = false;
        throw new Error("a bug in Lati");
      },
    });
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call, retry }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
      broken = true;
      await retry();
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status).toMatchObject({ status: "failed", error: "a bug in Lati" });
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(lastCard(app, chatId).id).toBe(check.id);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
  });

  it("still fails a step that goes quiet before its card, leaving the answer ungraded for Retry", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say, signal }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await aborted(signal);
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(outcome(app, chatId).notice).toMatchObject({ tone: "warning", text: expect.stringContaining("stopped responding") });
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
  });

  it("after a prediction, the job has to end on a check", async () => {
    const { app, provider } = setup();
    const { chatId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    const a = ids.A!;
    provider.scripts.push(async ({ call, say }) => {
      await say("A case to start from.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      await say("Your guess was close; here is what A says and why it has to be so.");
      await expect(call("ask", { kind: "predict", question: "Another guess?", claimIds: [a] })).rejects.toThrow(/then ask a check/);
      await call("ask", { kind: "check", question: "Check A", claimIds: [a] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(3), confidence: null });
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("check");
  });

  it("keeps queued messages across a restart and runs them in order", async () => {
    const { app, provider, dir } = setup();
    const chatId = app.engine.createFree();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.scripts.push(async () => {
      await gate;
      return "first answer";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "second");
    await until(() => provider.prompts.length > 0);
    expect(app.engine.queued(chatId)).toBe(1);
    const again = openApp(provider, { dir });
    provider.scripts.length = 0;
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain("second");
      return "second answer";
    });
    again.start();
    await idle(again, chatId);
    expect(again.repo.messages(chatId).flatMap((m) => m.parts).some((p) => p.type === "text" && p.text === "second answer")).toBe(true);
    // (The old instance's turn stays blocked; it stands in for the process that quit.)
    void release;
  });

  it("lets 'I know this' win over an answer that is being graded", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, a, t, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await app.handle("goals.planAction", { goalId, claimId: a, action: "know" });
      const res = await call("grade", { cardId: check.id, verdict: "wrong" });
      expect(res).toContain("isn't graded");
      expect(res).toContain(`Next claim:\n- [${t}]`);
      await say("Fine, moving on to T: whenever A holds, T follows from it directly.");
      return "";
    }, checkMilestone(() => t, "Check T"));
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(a).map((e) => e.type)).toEqual(["self_reported"]);
    expect(app.repo.knownSet([a]).has(a)).toBe(true);
    expect(lastCard(app, chatId).question).toBe("Check T");
  });

  it("never retries or recaps a message that Stop dropped", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.scripts.push(async () => {
      await gate;
      return "first answer";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "dropped question");
    await until(() => provider.prompts.length > 0);
    app.engine.cancel(chatId);
    release();
    await idle(app, chatId);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "message", text: "first" } });
    app.repo.setProviderSession(chatId, null);
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).not.toContain("dropped question");
      return "ok";
    });
    app.engine.send(chatId, "later");
    await idle(app, chatId);
  });

  it("an 'I know this' that lands after the grade call still wins at commit", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, a, t, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "correct" });
      await app.handle("goals.planAction", { goalId, claimId: a, action: "know" });
      await say("Held. On to T: whenever A holds, T follows from it directly.");
      return "";
    }, checkMilestone(() => t, "Check T"));
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(a).map((e) => e.type)).toEqual(["self_reported"]);
    expect(lastCard(app, chatId).question).toBe("Check T");
  });

  it("a late 'I know this' also undoes the premise the job proposed under that claim", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { X: ["T"] } });
    const [x, t] = [ids.X!, ids.T!];
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, x, "check", "wrong");
    provider.scripts.push(teachIdea(() => x, "Check X"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    let graded = "";
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: card.id, verdict: "wrong" })).toContain("propose_premise");
      await call("propose_premise", { claimId: x, name: "P", statement: "P holds underneath X." });
      await say("Underneath X there is P. Here is P, explained from the ground up.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check P", claimIds: [idsByName(app, chatId).P!] });
      await app.handle("goals.planAction", { goalId, claimId: x, action: "know" });
      return "";
    }, async ({ input, say }) => {
      graded = outcome(app, chatId).status.kind;
      expect(input.prompt).toContain(`Claim to teach now:\n- [${t}]`);
      await say("On to T, explained from what you already hold, step by step.");
      return "";
    }, checkMilestone(() => t, "Check T"));
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(graded).toBe("teach");
    expect(jobsOf(app, chatId).every((j) => j.status === "done")).toBe(true);
    // The job was kept, without the premise it proposed under X and without that premise's card.
    expect(Object.keys(idsByName(app, chatId)).toSorted()).toEqual(["T", "X"]);
    expect(app.repo.claimCount()).toBe(2);
    expect(partsOf(app, chatId).flatMap((p) => (p.type === "card" ? [p.card.question] : []))).toEqual(["Check X", "Check T"]);
    expect(app.repo.knownSet([x]).has(x)).toBe(true);
  });

  it("a set-aside the rules decide survives the commit, and teaching moves on", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach" });
    const t = ids.T!;
    // At the second background level, a third miss sets the premise aside instead of going deeper.
    const p1 = addIdea(app.repo, goalId, "P1", { under: [t], proposedFor: t });
    const p = addIdea(app.repo, goalId, "P", { under: [p1], proposedFor: p1 });
    for (let i = 0; i < 2; i++) addAnswer(app.repo, goalId, p, "check", "wrong");
    provider.scripts.push(teachIdea(() => p, "Check P"));
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: card.id, verdict: "wrong" });
      expect(res).toContain("parked");
      expect(res).toContain(`[${p1}]`);
      await say("We'll come back to P. Now P1, stated as an assumption on P for now, built step by step.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check P1", claimIds: [p1] });
      return "";
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.parkedSet(goalId, null).has(p)).toBe(true);
    expect(GoalSnapshot.load(app.repo, goalId)!.checkAttempts(p, { claimId: app.repo.goal(goalId)!.currentMilestoneId!, attemptFrom: null })).toBe(3);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBe("wrong");
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(p1);
    expect(lastCard(app, chatId).claimIds).toEqual([p1]);
  });

  it("setting a claim aside while its answer is graded moves on without a Continue click", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, a, b, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "wrong" });
        await say("A repair of the gap your reasoning shows, before the next check.");
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a] });
        await app.handle("goals.planAction", { goalId, claimId: a, action: "park" });
        return "";
      },
      teachIdea(() => b, "Check B"),
    );
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([b]);
  });

  it("shutdown stops the running turn as 'stopped' and keeps queued input for the next launch", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await aborted(signal);
      return "";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "second");
    await until(() => provider.prompts.length > 0);
    await app.engine.shutdown(1000);
    expect(jobsOf(app, chatId).map((j) => j.status)).toEqual(["cancelled", "queued"]);
    expect(outcome(app, chatId).notice).toMatchObject({ text: expect.stringContaining("when Lati quit") });
    provider.scripts.push(async () => "second answer");
    app.engine.resume();
    await idle(app, chatId);
    expect(jobsOf(app, chatId).map((j) => j.status)).toEqual(["cancelled", "done"]);
  });

  it("only a due review moves the practice interval up", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
    app.repo.setSchedule(a.id, 1, later);
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 5, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    expect(app.repo.schedule(a.id)).toEqual({ step: 1, dueAt: later });
  });

  it("catches exact duplicates by normalized statement, not search rank", async () => {
    const { app, provider } = setup();
    for (let i = 0; i < 12; i++) app.repo.insertClaim({ name: `Light ${i}`, statement: `Light ${i} light light travels light.`, jobId: null });
    app.repo.insertClaim({ name: "Speed", statement: "Light travels fast.", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "f", name: "Fast light", statement: "light   travels FAST" }], edges: [{ premise: "f", claim: "m" }] }),
      ).rejects.toThrow(/already exists/);
      return "Which part of light?";
    });
    const started = await treeGoal(app, provider, "Learn light");
    goalId = started.goalId;
    await idle(app, started.chatId);
  });

  it("makes each practice problem cover a due review while one is waiting", async () => {
    const { app, provider } = setup();
    const due = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(due.id, 1, new Date(Date.now() - 1000).toISOString());
    const fresh = app.repo.insertClaim({ name: "DNS", statement: "DNS maps names to addresses.", jobId: null });
    app.repo.insertEvidence({ claimId: fresh.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Due for review");
      expect(input.prompt).toContain("not practiced here yet");
      await expect(call("ask", { kind: "problem", question: "How does a name become an address?", claimIds: [fresh.id], modelSolution: "DNS." })).rejects.toThrow(/due for review/);
      await call("ask", { kind: "problem", question: "A file crosses the internet by name. How?", claimIds: [due.id, fresh.id], modelSolution: "DNS, then packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([due.id, fresh.id]);
  });

  it("practices ideas from the graph that no goal taught", async () => {
    const { app, provider } = setup();
    // Imported from LearnHarness: taught there, never scheduled here.
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.insertEvidence({ claimId: a.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    // Only missed while measuring a goal: not learned, so not practiced.
    const b = app.repo.insertClaim({ name: "Routing", statement: "Routers forward packets hop by hop.", jobId: null });
    app.repo.insertEvidence({ claimId: b.id, type: "checked_wrong", confidence: 5, chatId: null, goalId: null, note: null, jobId: null });
    // Imported, then missed while measuring a goal: not held, so not practiced either.
    const c = app.repo.insertClaim({ name: "Checksums", statement: "A checksum catches most corrupted packets.", jobId: null });
    app.repo.insertEvidence({ claimId: c.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    app.repo.insertEvidence({ claimId: c.id, type: "checked_wrong", confidence: 4, chatId: null, goalId: null, note: null, jobId: null });
    expect(app.repo.practiceSummary(new Date().toISOString())).toMatchObject({ due: 0, available: 1, fresh: 1 });

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Packets");
      expect(input.prompt).not.toContain("Routing");
      expect(input.prompt).not.toContain("Checksums");
      await expect(call("ask", { kind: "problem", question: "How do routers work?", claimIds: [b.id], modelSolution: "Hop by hop." })).rejects.toThrow(/aren't in this practice session/);
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 4, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.practiceSummary(new Date().toISOString())).toMatchObject({ available: 1, fresh: 0 });
  });

  it("brings a correct guess back for a retest", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 2, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 1, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.missedInChat(chatId)).toEqual([a.id]);
  });

  /** A goal asking where you are over a chain, the milestone first, each idea under the one before it. Nothing measured yet. */
  function measuringGoal(app: LatiApp, chain = ["T", "A", "B", "C"]) {
    const [root, ...rest] = chain;
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", milestones: [root!], ideas: Object.fromEntries(rest.map((name, i) => [name, [chain[i]!]])) });
    return { chatId, goalId, claims: chain.map((name) => ids[name]!) };
  }

  it("asks the first measure question in the drafting turn, without a second job", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await expect(call("ask", measureCard("x"))).rejects.toThrow(/Submit the draft tree first/);
      const res = await call("add_draft_tree", {
        targets: ["m"],
        claims: [
          { key: "m", existingId: current(app, goalId) },
          { key: "a", name: "Packets", statement: "All internet data travels in packets." },
        ],
        edges: [{ premise: "a", claim: "m" }],
      });
      expect(res).toContain("Ask the next \"Where you are\" question about this claim alone");
      await call("ask", measureCard(res.match(/\[([0-9A-Z]{26})\] Packets/)![1]!));
      return "";
    });
    const started = await treeGoal(app, provider, "Understand routing");
    goalId = started.goalId;
    const chatId = started.chatId;
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(2);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect(goal.stage).toBe("measure");
    expect(app.engine.openCardId(chatId)).toBe(lastCard(app, chatId).id);
  });

  it("records \"I don't know\" while measuring at once, and asks the next question", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    // The chain T ← A ← B ← C is bisected: B first.
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[2]!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("I don't know");
      expect(input.prompt).not.toContain("Grade it first");
      await call("ask", measureCard(claims[3]!));
      return "";
    });
    app.engine.answerCard(chatId, card.id, DONT_KNOW);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBe("wrong");
    expect(app.repo.evidence(claims[2]!).some((e) => e.goalId === goalId && e.cardKind === "measure")).toBe(true);
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([claims[3]]);
  });

  it("stops measuring after the question budget, and teaches the rest from the bottom", async () => {
    for (const asked of [11, 12]) {
      const { app, provider } = setup();
      const { chatId, goalId, claims } = measuringGoal(app, Array.from({ length: 15 }, (_, i) => `N${i}`));
      for (let i = 1; i <= asked; i++) {
        app.repo.insertMessage(chatId, "tutor", [{ type: "card", card: { ...seededCard(`Q${i}`, "measure", claims[i]!), answer: answer(5, ""), verdict: "wrong", targetId: claims[0]! } }]);
        addAnswer(app.repo, goalId, claims[i]!, "measure", "wrong");
      }
      provider.scripts.push(asked < 12 ? async ({ call, input }) => {
        await call("ask", measureCard(/claimIds \["(\w+)"\]/.exec(input.prompt)![1]!));
        return "";
      } : teachIdea(() => claims[14]!));
      app.engine.retry(chatId);
      await idle(app, chatId);
      expect(app.repo.goal(goalId)!.stage).toBe(asked < 12 ? "measure" : "teach");
      expect(provider.prompts).toHaveLength(1);
      expect(lastCard(app, chatId)).toMatchObject({ kind: asked < 12 ? "measure" : "check", verdict: null });
    }
  });

  it("skips the rest of measuring on request, closing the open question", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[2]!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    const question = lastCard(app, chatId);
    expect(app.engine.openCardId(chatId)).toBe(question.id);
    provider.scripts.push(teachIdea(() => claims[3]!));
    await app.handle("goals.skipMeasure", { goalId });
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(app.repo.findCard(chatId, question.id)).toBeNull();
    await expect(app.handle("goals.skipMeasure", { goalId })).rejects.toThrow(/isn't asking/);
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("check");
  });

  it("places an idea on a right click without making it known, and probes the milestone in writing once a direct part is placed", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    const [t, a, b] = claims as [string, string, string];
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(b));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    // Right on B covers C under it, so A is the one left open.
    provider.scripts.push(async ({ call }) => {
      expect(await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).toContain(`claimIds ["${a}"]`);
      await call("ask", measureCard(a));
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(4, ""), choice: "This" });
    await idle(app, chatId);
    expect(app.repo.knownSet([b]).has(b)).toBe(false);
    provider.scripts.push(async ({ call }) => {
      expect(await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).toContain('kind "probe"');
      await call("ask", { kind: "probe", question: "Put it together: why does T hold here?", claimIds: [t], modelSolution: "Because A.", rubric: rubric3("T") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5, ""), choice: "This" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("measure");
    provider.scripts.push(async ({ call }) => {
      const probe = lastCard(app, chatId);
      expect(await call("grade", { cardId: probe.id, rubric: allMet(probe) })).toContain("Measuring is complete");
      return "That's it.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5, "T holds because A does, and A because B."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("done");
    expect(noticesOf(app, chatId)).toContain("Goal reached.");
    expect([...app.repo.knownSet(claims)]).toEqual([t]);
  });

  it("comes back to an idea an unsure answer left open, with the earlier question to steer away from", async () => {
    const { app, provider } = setup();
    const { chatId, claims } = measuringGoal(app, ["T", "A"]);
    provider.scripts.push(async ({ call }) => {
      await call("ask", { ...measureCard(claims[1]!), question: "The first case?" });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain(`claimIds ["${claims[1]}"]`);
      expect(res).toContain("Ask about a different case");
      expect(res).toContain("- The first case?");
      await call("ask", { ...measureCard(claims[1]!), question: "Another case?" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(3, ""), choice: "This" });
    await idle(app, chatId);
    expect(lastCard(app, chatId)).toMatchObject({ kind: "measure", question: "Another case?", answer: null });
  });

  it("treats a right guess as a miss for the search", async () => {
    const { app, provider } = setup();
    const { chatId, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[2]!));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      await call("ask", measureCard(claims[3]!));
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(2, ""), choice: "This" });
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([claims[3]]);
  });

  it("skips silently while the tutor is mid-turn: no Stopped notice, no Retry", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    let release: () => void = () => {};
    let late: Promise<string> | null = null;
    provider.scripts.push(async ({ call }) => {
      await new Promise<void>((r) => (release = r));
      late = call("ask", measureCard(claims[2]!)).catch((e: Error) => e.message);
      await late;
      return "";
    }, teachIdea(() => claims[3]!));
    app.engine.retry(chatId);
    await until(() => provider.prompts.length === 1);
    await app.handle("goals.skipMeasure", { goalId });
    release();
    await idle(app, chatId);
    await late;
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(noticesOf(app, chatId).some((t) => t.startsWith("Stopped"))).toBe(false);
    expect(app.engine.resumable(chatId)).toBeNull();
    expect(app.repo.cards(chatId, "measure")).toEqual([]);
    expect(lastCard(app, chatId).kind).toBe("check");
  });

  it("still asks a milestone's written probe that the last click makes due, past the question budget", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    const [t, a, b, c] = claims as [string, string, string, string];
    for (const id of [b, c]) addAnswer(app.repo, goalId, id, "measure", "correct");
    for (let i = 0; i < 11; i++) {
      app.repo.insertMessage(chatId, "tutor", [{ type: "card", card: { ...seededCard(`Q${i}`, "measure", b), answer: answer(5, ""), verdict: "correct", targetId: t } }]);
    }
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(a));
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      expect(await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).toContain('kind "probe"');
      await call("ask", { kind: "probe", question: "Put it together: why does T hold?", claimIds: [t], modelSolution: "Because A.", rubric: rubric3("T") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5, ""), choice: "This" });
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("probe");
    provider.scripts.push(async ({ input, say }) => {
      expect(input.prompt).toContain(`Claim to teach now:\n- [${t}]`);
      await say("Here is T, explained from what you already hold, step by step.");
      return "";
    }, checkMilestone(() => t));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, DONT_KNOW);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(lastCard(app, chatId).kind).toBe("check");
  });

  it("doesn't let the tutor grade a hint request as the end of a problem", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 2, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      await expect(call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "wrong" }] })).rejects.toThrow(/asked for a hint/);
      await say("Where does a file go before it leaves your machine?");
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "it goes over wires", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await idle(app, chatId);
    expect(lastCard(app, chatId).verdict).toBeNull();
    expect(app.repo.schedule(a.id)!.step).toBe(2);
  });

  it("keeps a failed side question's Retry when the learner skips measuring", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    provider.scripts.push(async () => {
      throw new Error("network blip");
    });
    app.engine.send(chatId, "What's a half-life?");
    await idle(app, chatId);
    expect(app.engine.resumable(chatId)?.kind).toBe("retry");
    provider.scripts.push(teachIdea(() => claims[3]!));
    await app.handle("goals.skipMeasure", { goalId });
    await idle(app, chatId);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "message", text: "What's a half-life?" } });
  });

  it("lets a side question being answered finish when the learner skips measuring", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, claims } = measuringGoal(app);
    let release: () => void = () => {};
    provider.scripts.push(async ({ say }) => {
      await new Promise<void>((r) => (release = r));
      await say("A half-life is the time for half of it to clear.");
      return "";
    }, teachIdea(() => claims[3]!));
    app.engine.send(chatId, "What's a half-life?");
    await until(() => provider.prompts.length === 1);
    await app.handle("goals.skipMeasure", { goalId });
    release();
    await idle(app, chatId);
    expect(jobsOf(app, chatId)).toEqual([{ kind: "chat", status: "done", error: null }, { kind: "teach", status: "done", error: null }]);
    expect(textsOf(app, chatId)).toContain("A half-life is the time for half of it to clear.");
  });

  it("teaches a milestone in one step and asks its check in the next, on its own", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach" });
    const t = ids.T!;
    provider.scripts.push(async ({ call, say }) => {
      await say("A case to start from.");
      await call("ask", { kind: "predict", question: "What would happen?", claimIds: [t] });
      return "";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("skipped the prediction");
      expect(input.prompt).toContain("Lati asks its check next, in its own step");
      await say("Here is T, explained from what you already hold, step by step.");
      await expect(call("ask", { kind: "check", question: "Check T", claimIds: [t], rubric: rubric3("T") })).rejects.toThrow(/its own step/);
      return "";
    }, async ({ input, say, call }) => {
      expect(input.prompt).toContain("Ask its check now");
      await say("A short lead-in the learner shouldn't see.");
      await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [t] })).rejects.toThrow(/only asks the target's check/);
      await call("ask", { kind: "check", question: "A fresh case: what does T say here?", claimIds: [t], rubric: rubric3("T") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, DONT_KNOW);
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("check");
    expect(app.repo.goal(goalId)!.checkDue).toBeNull();
    const texts = textsOf(app, chatId);
    expect(texts.some((x) => x.includes("lead-in"))).toBe(false);
    expect(texts.some((x) => x.includes("Here is T"))).toBe(true);
  });

  it("grades \"Show solution\" on a practice problem as a miss", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 3, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: false, reveal: true });
    expect(lastCard(app, chatId).verdict).toBe("wrong");
    expect(app.engine.jobState(chatId)).toBeNull();
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.evidence(a.id).at(-1)!.type).toBe("missed");
  });

  it("limits a practice session to the ideas asked for, and carries on today's whole-graph session", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const b = app.repo.insertClaim({ name: "DNS", statement: "DNS maps names to addresses.", jobId: null });
    for (const c of [a, b]) app.repo.insertEvidence({ claimId: c.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported", jobId: null });
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("DNS");
      expect(input.prompt).not.toContain("Packets");
      await expect(call("ask", { kind: "problem", question: "How does data move?", claimIds: [a.id], modelSolution: "Packets." })).rejects.toThrow(/aren't in this practice session/);
      await call("ask", { kind: "problem", question: "How does a name become an address?", claimIds: [b.id], modelSolution: "DNS." });
      return "";
    });
    const focused = app.engine.createPractice({ claimIds: [b.id], title: "DNS" });
    await idle(app, focused);
    expect(app.repo.chat(focused)!.title).toBe("Practice · DNS");

    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "How does data move?", claimIds: [a.id], modelSolution: "Packets." });
      return "";
    });
    const whole = app.engine.createPractice();
    await idle(app, whole);
    expect(whole).not.toBe(focused);
    expect(app.engine.createPractice()).toBe(whole);
    expect(provider.scripts.length).toBe(0);
    expect(app.engine.createPractice({ claimIds: [b.id], title: "DNS" })).toBe(focused);
    const unlearned = app.repo.insertClaim({ name: "BGP", statement: "BGP routes between networks.", jobId: null });
    expect(() => app.engine.createPractice({ claimIds: [] })).toThrow(/Nothing here to practice/);
    expect(() => app.engine.createPractice({ claimIds: [unlearned.id] })).toThrow(/Nothing to practice here/);
  });

  it("rejects links that would create a loop", async () => {
    const { app } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds.", jobId: null });
    app.repo.insertEdge(a.id, b.id, null);
    expect(() => app.repo.insertEdge(b.id, a.id, null)).toThrow(/loop/);
  });

  it("tells the tutor which linked ideas are held when it looks one up", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { Under: ["Mid"], Mid: ["T"] } });
    addAnswer(app.repo, goalId, ids.Under!, "check", "correct");
    addAnswer(app.repo, null, ids.T!, "check", "correct");
    let looked = "";
    provider.scripts.push(async ({ call }) => {
      looked = await call("get_claim", { claimId: ids.Mid! });
      return "Here it is.";
    });
    app.engine.send(chatId, "What does Mid rest on?");
    await idle(app, chatId);
    expect(looked).toContain("Status: unknown");
    expect(looked).toMatch(/Rests on:\n- \[\w+\] Under \(known\)/);
    expect(looked).toMatch(/Supports:\n- \[\w+\] T \(unknown\)/);
  });
});
