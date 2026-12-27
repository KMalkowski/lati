import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import type { RecallRound } from "@lati/contracts";
import { describe, expect, it } from "vitest";
import type { LatiApp } from "./app.ts";
import { openDb } from "./db.ts";
import { exportAll } from "./export.ts";
import type { FactItem } from "./fact-store.ts";
import { Repo } from "./repo.ts";
import { idle, openRepo, seedTree, tempDir, until } from "./test-support.ts";
import { aborted, answer, idsByName, lastCard, milestone, outlineScript, partsOf, setup, teachIdea, type FakeProvider, type MilestoneSpec, type Script } from "./test-tutor.ts";

const CAPITALS = [
  { cue: "Latvia", answer: "Riga" },
  { cue: "Estonia", answer: "Tallinn" },
  { cue: "Lithuania", answer: "Vilnius" },
];
const ASK = "What is the capital?";
const factsOnly = (key: string, name: string): MilestoneSpec => ({ ...milestone(key, name), facts: { name, only: true } }) as MilestoneSpec;
const saveFacts = (facts: object[] = CAPITALS, more: object = {}): Script => async ({ call }) => {
  await call("add_facts", { name: "Baltic capitals", ask: ASK, facts, ...more });
  return "These are the three capitals.";
};

/** Lets days pass: every answer and review moves back by that much. */
function sleepDays(repo: Repo, days: number): void {
  const back = (table: string, column: string) => repo.db.exec(`UPDATE ${table} SET ${column} = strftime('%Y-%m-%dT%H:%M:%fZ', ${column}, '-${days} days')`);
  back("fact_attempts", "created_at");
  back("fact_schedule", "due_at");
}

const rounds = (app: LatiApp, chatId: string): RecallRound[] => partsOf(app, chatId).flatMap((p) => (p.type === "recall" ? [p.round] : []));
const openRound = (app: LatiApp, chatId: string) => rounds(app, chatId).findLast((r) => !r.closed);

/** Answers the question on screen. `reply` gets its cue; null means "I don't know". */
async function answerNow(app: LatiApp, chatId: string, reply: (cue: string, choices: string[] | undefined) => string | null) {
  const view = await app.handle("chats.get", { chatId });
  const round = view.messages.flatMap((m) => m.parts.flatMap((p) => (p.type === "recall" ? [p.round] : []))).findLast((r) => !r.closed)!;
  const q = round.queue[0]!;
  const item = round.items.find((i) => i.id === q.itemId)!;
  const result = await app.handle("recall.answer", { chatId, roundId: round.id, ...q, text: reply(item.cue, item.choices) });
  await idle(app, chatId);
  return { item, result, retry: q.retry };
}

async function finishRound(app: LatiApp, chatId: string, reply: (cue: string, choices: string[] | undefined) => string | null) {
  const id = openRound(app, chatId)!.id;
  while (openRound(app, chatId)?.id === id) await answerNow(app, chatId, reply);
}

const capitalOf = (cue: string) => CAPITALS.find((c) => c.cue === cue)!.answer;

async function startGoal(app: LatiApp, provider: FakeProvider, ms: MilestoneSpec[], opts: { choices?: boolean } = {}) {
  provider.scripts.unshift(ms.every((m) => (m as { facts?: { only: boolean } }).facts?.only) ? factsOutline(ms) : outlineScript(ms));
  const chatId = app.engine.createGoal("Learn it");
  await idle(app, chatId);
  const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
  await app.handle("goals.startOutline", { goalId: goal.id, revision: goal.outlineRevision, keep: ms.map((m) => m.key), quickStart: true, questionFormat: opts.choices ? "choices" : "mixed" });
  await idle(app, chatId);
  return { chatId, goalId: goal.id };
}

const factsOutline = (ms: MilestoneSpec[]): Script => async ({ call }) => {
  await call("set_outline", { subject: "Capitals", capstone: null, milestones: ms, reading: "You want these from memory.", question: "Which do you know?" });
  return "";
};

describe("a goal made only of facts", () => {
  it("asks them itself, brings misses back on another day, and closes only once every one was recalled", async () => {
    const { app, provider } = setup();
    provider.scripts.push(saveFacts());
    const { chatId, goalId } = await startGoal(app, provider, [factsOnly("baltic", "Baltic capitals")]);
    const turns = provider.prompts.length;

    await finishRound(app, chatId, (cue) => (cue === "Latvia" ? null : cue === "Estonia" ? "Riga" : capitalOf(cue)));
    const first = rounds(app, chatId)[0]!;
    expect(first.items.map((i) => i.result!.outcome)).toEqual(["shown", "missed", "recalled"]);
    expect(first.items[1]!.result!.confusedWith).toBe("Latvia");
    expect(first.items.map((i) => i.retry?.kind)).toEqual(["again", "again", undefined]);

    const goal = (await app.handle("chats.get", { chatId })).goal!;
    expect(goal.goal.stage).toBe("paused");
    expect(goal.tree!.milestones[0]).toMatchObject({ state: "covered", facts: { total: 3, tried: 3, held: 1, due: 0 } });
    await expect(app.handle("goals.milestone", { goalId, key: "baltic", action: "start" })).rejects.toThrow("Nothing here is due yet");

    sleepDays(app.repo, 1);
    expect((await app.handle("study.summary", { chatId })).next).toBe("Recall 3 facts");
    const review = await app.handle("study.review", {});
    await finishRound(app, review.chatId, capitalOf);
    const done = (await app.handle("chats.get", { chatId })).goal!;
    expect(done.goal).toMatchObject({ stage: "done", closedReason: "reached" });
    expect(done.outcome!.milestones[0]).toMatchObject({ factsOnly: true, facts: { held: 3, recognizedOnly: 0 } });
    expect(provider.prompts).toHaveLength(turns);
  });

  it("gets there on multiple choice alone, and says it was recognition", async () => {
    const { app, provider } = setup();
    provider.scripts.push(saveFacts());
    const { chatId, goalId } = await startGoal(app, provider, [factsOnly("baltic", "Baltic capitals")], { choices: true });
    const seen: number[] = [];
    await finishRound(app, chatId, (cue, choices) => {
      seen.push(choices!.length);
      return capitalOf(cue);
    });
    expect(seen).toEqual([3, 3, 3]);
    const { goal } = (await app.handle("chats.get", { chatId })).goal!;
    expect(goal).toMatchObject({ id: goalId, stage: "done" });
    const view = await app.handle("graph.get", { goalId });
    expect(view.facts.map((f) => f.score)).toEqual(CAPITALS.map(() => ({ recalled: 0, attempts: 0, recognized: 1, choiceAttempts: 1 })));
    expect((await app.handle("chats.get", { chatId })).goal!.outcome!.milestones[0]!.facts).toMatchObject({ held: 3, recognizedOnly: 3 });
  });

  it("lets the next milestone start while shaky facts wait for their day", async () => {
    const { app, provider } = setup();
    provider.scripts.push(saveFacts());
    const second = { ...factsOnly("coins", "Currencies"), after: ["baltic"] };
    const { chatId } = await startGoal(app, provider, [factsOnly("baltic", "Baltic capitals"), second]);
    await finishRound(app, chatId, () => null);
    const { tree } = (await app.handle("chats.get", { chatId })).goal!;
    expect(tree!.milestones.map((m) => m.state)).toEqual(["covered", "ready"]);
    expect(tree!.reached).toBe(0);
  });

  it("can be put off, and picks up at the facts not asked yet", async () => {
    const { app, provider } = setup();
    provider.scripts.push(saveFacts());
    const { chatId, goalId } = await startGoal(app, provider, [factsOnly("baltic", "Baltic capitals")]);
    await answerNow(app, chatId, capitalOf);
    await app.handle("recall.later", { chatId, roundId: openRound(app, chatId)!.id });
    expect((await app.handle("chats.get", { chatId })).goal!.goal.stage).toBe("paused");
    await app.handle("goals.milestone", { goalId, key: "baltic", action: "start" });
    await idle(app, chatId);
    expect(openRound(app, chatId)!.items.map((i) => i.cue)).toEqual(["Estonia", "Lithuania"]);
  });
});

describe("facts beside ideas", () => {
  const SYMBOLS = [
    { cue: "Iron", answer: "Fe", usedIn: ["charges"] },
    { cue: "Copper", answer: "Cu", usedIn: ["charges"] },
    { cue: "Chlorine", answer: "Cl", usedIn: [] },
  ];
  const mixed: MilestoneSpec = { ...milestone("ionic", "Ionic formulas"), facts: { name: "Element symbols", only: false } } as MilestoneSpec;

  async function mixedGoal(more: Script[] = []) {
    const s = setup();
    let milestoneId = "";
    s.provider.scripts.push(async ({ call, say, input }) => {
      milestoneId = /existingId: "(\w+)"/.exec(input.prompt)![1]!;
      expect(input.prompt).toContain("save them with add_facts");
      const reply = await call("add_draft_tree", {
        targets: ["milestone"],
        claims: [{ key: "milestone", existingId: milestoneId }, { key: "charges", name: "Charges cancel", statement: "The charges in a compound add up to zero." }],
        edges: [{ premise: "charges", claim: "milestone" }],
      });
      expect(reply).toContain("add_facts");
      await call("add_facts", { name: "Element symbols", ask: "What is the symbol?", exact: true, facts: SYMBOLS });
      const claim = /\[(\w+)\] Charges cancel/.exec(reply)![1]!;
      await say("A few questions first.");
      await call("ask", { kind: "measure", question: "What do they add up to?", choices: ["Zero", "One", "Two"], claimIds: [claim], modelSolution: "Zero" });
      return "";
    }, ...more);
    const { chatId, goalId } = await startGoal(s.app, s.provider, [mixed]);
    return { ...s, chatId, goalId, milestoneId, claim: idsByName(s.app, chatId)["Charges cancel"]! };
  }

  it("asks an idea's facts before its lesson, and a miss neither stops it nor touches what's understood", async () => {
    const g = await mixedGoal();
    const { app, provider, chatId, claim, milestoneId } = g;
    let taught = "";
    provider.scripts.push(async (turn) => {
      taught = turn.input.prompt;
      return teachIdea(() => claim)(turn);
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await until(() => !!openRound(app, chatId));
    expect(openRound(app, chatId)!.items.map((i) => i.cue)).toEqual(["Iron", "Copper"]);
    expect(app.repo.facts.ideasOf(app.repo.facts.allIds()).get(app.repo.facts.allIds()[2]!)).toEqual([milestoneId]);
    const before = app.repo.evidence(claim);

    await finishRound(app, chatId, (cue) => (cue === "Iron" ? "FE" : "Cu"));
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("check");
    expect(taught).toMatch(/Iron → Fe .*needs another go/);
    expect(app.repo.evidence(claim)).toEqual(before);
    expect(app.repo.schedule(claim)).toBeNull();
    const [iron, copper] = app.repo.facts.lines(app.repo.facts.allIds());
    expect(iron).toMatchObject({ state: "learning", score: { recalled: 0, attempts: 1 } });
    expect(copper).toMatchObject({ state: "held", score: { recalled: 1, attempts: 1 } });
  });

  it("lets the tutor grade sound reasoning right while the forgotten fact comes back alone", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    const iron = addFact(app.repo, goalId, ids.T!, "Iron", "Fe", [ids.A!]);
    app.repo.facts.record({ factId: iron, direction: "forward" }, { kind: "first", outcome: "recalled", form: "typed", response: "Fe", chatId, goalId });
    sleepDays(app.repo, 0.5);
    provider.scripts.push(teachIdea(() => ids.A!));
    app.engine.retry(chatId);
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct", missedFacts: [iron] });
      return "Right: the charges cancel. Iron is written Fe, so here is how the milestone builds on that.";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Now T", claimIds: [ids.T!], modelSolution: "x", rubric: ["a", "b", "c"] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4));
    await idle(app, chatId);
    expect(app.repo.knownSet([ids.A!]).has(ids.A!)).toBe(true);
    const detail = await app.handle("facts.get", { factId: iron });
    expect(detail.history.map((h) => h.kind)).toEqual(["used", "first"]);
    expect(detail.directions[0]!.score).toMatchObject({ recalled: 1, attempts: 1 });
    expect(app.repo.facts.schedule({ factId: iron, direction: "forward" })!.step).toBe(0);
  });

  it("saves nothing, and changes no saved fact, when the step that added them is stopped", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    const old = CAPITALS.map((c) => addFact(app.repo, goalId, ids.T!, c.cue, c.answer, []));
    let saved = false;
    app.repo.db.exec(`UPDATE goals SET current_claim_id = '${ids.A!}'`);
    provider.scripts.push(async ({ call, signal }) => {
      await call("add_facts", { name: "Both ways", ask: ASK, askBack: "Which country is it the capital of?", facts: [...old.map((existingId) => ({ existingId })), { cue: "Finland", answer: "Helsinki" }] });
      saved = true;
      await aborted(signal);
      return "";
    });
    // Nothing new to ask first, so the lesson starts at once.
    for (const factId of old) app.repo.facts.record({ factId, direction: "forward" }, { kind: "first", outcome: "recalled", form: "typed", response: "x", chatId, goalId });
    app.engine.retry(chatId);
    await until(() => saved);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.facts.allIds()).toEqual(old);
    expect(app.repo.facts.facts(old).map((f) => f.askBack)).toEqual([null, null, null]);
    expect(app.repo.facts.sets(goalId)).toHaveLength(1);
  });

  it("refuses a set that would leave a multiple choice learner with nothing to pick from", async () => {
    const { app, provider } = setup();
    const errors: string[] = [];
    provider.scripts.push(async ({ call }) => {
      const attempt = (facts: object[], more: object = {}) => call("add_facts", { name: "Baltic capitals", ask: ASK, facts, ...more }).catch((e: Error) => errors.push(e.message));
      await attempt(CAPITALS.slice(0, 2));
      // Aliases that swallow the other answers leave too few wrong ones.
      await attempt([{ ...CAPITALS[0], accept: ["Tallinn", "Vilnius"] }, CAPITALS[1]!, CAPITALS[2]!]);
      await attempt([...CAPITALS, { cue: "Old Livonia", answer: "Riga" }], { askBack: "Which country?" });
      await attempt([{ cue: "Latvia", answer: "Riga", lookalikes: ["Vilnius", "Tallinn"] }]);
      return "One capital.";
    });
    await startGoal(app, provider, [factsOnly("baltic", "Baltic capitals")]);
    expect(errors.map((e) => /lookalikes|fits both/.exec(e)?.[0])).toEqual(["lookalikes", "lookalikes", "fits both"]);
  });
});

function addFact(repo: Repo, goalId: string, milestoneId: string, cue: string, answerText: string, usedIn: string[], over: { both?: boolean } = {}): string {
  const id = repo.facts.insert({ ask: ASK, askBack: over.both ? "Which one is it?" : null, cue, answer: answerText, accept: [], cueAccept: [], lookalikes: [], cueLookalikes: [], note: null, exact: false }, null);
  const set = repo.facts.sets(goalId, milestoneId)[0] ?? repo.facts.insertSet({ goalId, claimId: milestoneId, name: "Set", source: null, both: over.both ?? false }, null);
  repo.facts.addToSet(set.id, id, set.factIds.length, null);
  for (const claimId of usedIn.length > 0 ? usedIn : [milestoneId]) repo.facts.link(id, claimId, null);
  return id;
}

/** A practice chat over a few capitals, seeded straight into the database. */
function practiceApp(opts: { both?: boolean; choices?: boolean } = {}) {
  const s = setup();
  const { goalId, ids } = seedTree(s.app.repo, { at: "done", milestones: ["T"] });
  const factIds = CAPITALS.map((c) => addFact(s.app.repo, goalId, ids.T!, c.cue, c.answer, [], { both: opts.both }));
  if (opts.choices) s.app.repo.saveSetting("defaultQuestionFormat", "choices");
  return { ...s, goalId, milestoneId: ids.T!, factIds, practice: async () => (await s.app.handle("chats.createPractice", { factIds })).chatId };
}

describe("two-way facts", () => {
  it("takes turns over the days, so neither way waits behind the other", () => {
    const { app, factIds } = practiceApp({ both: true });
    const store = app.repo.facts;
    const [factId] = factIds;
    const asked: string[] = [];
    for (let day = 0; day < 8; day++) {
      const now = store.askable(store.itemsFor([factId!]));
      expect(now.length).toBeLessThanOrEqual(1);
      for (const i of now) {
        asked.push(i.direction);
        // Missed every time, so both are due again every day.
        store.record(i, { kind: "first", outcome: "missed", form: "typed", response: "x", chatId: null, goalId: null });
        expect(store.askable(store.itemsFor([factId!]))).toEqual([]);
      }
      sleepDays(app.repo, 1);
    }
    expect(asked).toEqual(["forward", "back", "forward", "back", "forward", "back", "forward", "back"]);
  });

  it("still reaches the reverse when the front keeps going well", () => {
    const { app, factIds } = practiceApp({ both: true });
    const store = app.repo.facts;
    const items = store.itemsFor(factIds);
    for (let day = 0; day < 4; day++) {
      for (const i of store.askable(items)) store.record(i, { kind: "first", outcome: "recalled", form: "typed", response: "x", chatId: null, goalId: null });
      sleepDays(app.repo, 1);
    }
    expect(store.statuses(items).every((s) => s.state === "held")).toBe(true);
  });
});

describe("a recall round", () => {
  it("never sends the answer, or the cues still to come, before they're due", async () => {
    const { app, practice } = practiceApp();
    const chatId = await practice();
    const sent = JSON.stringify(await app.handle("chats.get", { chatId }));
    for (const c of CAPITALS) expect(sent).not.toContain(c.answer);
    expect(sent).toContain("Latvia");
    expect(sent).not.toContain("Lithuania");
    await answerNow(app, chatId, () => "wrong");
    await answerNow(app, chatId, capitalOf);
    await answerNow(app, chatId, capitalOf);
    const again = (await app.handle("chats.get", { chatId })).messages.flatMap((m) => m.parts).find((p) => p.type === "recall")!.round;
    expect(again.queue).toEqual([{ itemId: again.items[0]!.id, retry: true }]);
    expect(again.items[0]!.result!.answer).toBe("");
  });

  it("refuses a second answer to a question already answered", async () => {
    const { app, practice } = practiceApp();
    const chatId = await practice();
    const round = openRound(app, chatId)!;
    const at = { chatId, roundId: round.id, itemId: round.items[0]!.id, retry: false };
    await app.handle("recall.answer", { ...at, text: "Oslo" });
    await expect(app.handle("recall.answer", { ...at, text: "Riga" })).rejects.toThrow("no longer open");
    expect(app.repo.facts.attempts([round.items[0]!.factId]).get(`${round.items[0]!.factId}:forward`)).toHaveLength(1);
  });

  it("counts no success once the tutor has written since the question came up", async () => {
    const { app, provider, practice } = practiceApp();
    const chatId = await practice();
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain("without giving that answer");
      return "It starts with an R.";
    });
    app.engine.send(chatId, "Any clue?");
    await idle(app, chatId);
    const { result, item } = await answerNow(app, chatId, capitalOf);
    expect(result.outcome).toBe("aided");
    expect(app.repo.facts.lines([item.factId])[0]).toMatchObject({ state: "learning", score: { recalled: 0, attempts: 1 } });
  });

  it("reopens a finished set on request without counting immediate repeats", async () => {
    const { app, practice, factIds } = practiceApp();
    const chatId = await practice();
    await finishRound(app, chatId, capitalOf);
    await app.handle("chats.nextProblem", { chatId });
    expect(openRound(app, chatId)).toBeUndefined();
    expect(await practice()).toBe(chatId);
    await finishRound(app, chatId, capitalOf);
    expect(rounds(app, chatId)).toHaveLength(2);
    expect(app.repo.facts.lines(factIds).every((f) => f.score.attempts === 1)).toBe(true);
  });

  it("doesn't count a right answer given soon after seeing it", async () => {
    const { app, practice, factIds } = practiceApp();
    await finishRound(app, await practice(), () => null);
    app.repo.db.exec("UPDATE chats SET created_at = '2020-01-01'");
    const again = await practice();
    await finishRound(app, again, capitalOf);
    expect(rounds(app, again)[0]!.items.every((i) => i.result!.kind === "again")).toBe(true);
    expect(app.repo.facts.lines(factIds).every((f) => f.state === "learning" && f.score.attempts === 0)).toBe(true);
  });

  it("switches the open question to options, and back, with the thread's format", async () => {
    const { app, practice } = practiceApp();
    const chatId = await practice();
    await app.handle("study.preferences", { chatId, questionFormat: "choices" });
    expect(openRound(app, chatId)!.items[0]!.choices).toHaveLength(3);
    await app.handle("study.preferences", { chatId, questionFormat: "mixed" });
    expect(openRound(app, chatId)!.items[0]!.choices).toBeUndefined();
  });

  it("still offers options after the neighbours are deleted, and never asks for typing instead", async () => {
    const { app, practice, factIds } = practiceApp({ choices: true });
    const chatId = await practice();
    const current = openRound(app, chatId)!.items[0]!.factId;
    for (const factId of factIds.filter((id) => id !== current)) await app.handle("facts.delete", { factId });
    const left = openRound(app, chatId)!;
    expect(left).toMatchObject({ total: 1 });
    expect(left.items[0]!.choices!.toSorted()).toEqual(["Riga", "Tallinn", "Vilnius"]);
    app.repo.db.exec("UPDATE facts SET lookalikes = '[]'");
    app.repo.db.exec("UPDATE chats SET created_at = '2020-01-01'");
    const bare = await practice();
    expect(rounds(app, bare)).toHaveLength(0);
  });

  it("sets a disputed miss aside until the tutor decides, then counts it and its review", async () => {
    const { app, provider, practice } = practiceApp();
    const chatId = await practice();
    const { item, result } = await answerNow(app, chatId, () => "Rīga city");
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Rīga city");
      expect(app.repo.facts.lines([item.factId])[0]!.score.attempts).toBe(0);
      await call("settle_recall", { attemptId: result.attemptId, counts: true, accept: true });
      return "That counts.";
    });
    await app.handle("recall.dispute", { chatId, roundId: openRound(app, chatId)!.id, itemId: item.id });
    await idle(app, chatId);
    expect(app.repo.facts.lines([item.factId])[0]).toMatchObject({ state: "held", score: { recalled: 1, attempts: 1 } });
    expect(app.repo.facts.fact(item.factId)!.accept).toEqual(["Rīga city"]);
  });
});

describe("reviews", () => {
  it("lengthens one fact's gap without moving the others", () => {
    const { app, factIds } = practiceApp();
    const store = app.repo.facts;
    const forward = (factId: string): FactItem => ({ factId, direction: "forward" });
    const say = (factId: string, outcome: "recalled" | "missed") => store.record(forward(factId), { kind: "first", outcome, form: "typed", response: "x", chatId: null, goalId: null });
    for (const [i, id] of factIds.entries()) say(id, i === 0 ? "missed" : "recalled");
    sleepDays(app.repo, 1);
    say(factIds[1]!, "recalled");
    expect(factIds.map((id) => store.schedule(forward(id))!.step)).toEqual([0, 1, 0]);
    expect(store.due(new Date().toISOString()).map((i) => i.factId)).toEqual([factIds[0], factIds[2]]);
    expect(app.repo.practiceSummary(new Date().toISOString())).toMatchObject({ due: 0, facts: { due: 2, total: 3 } });
  });
});

describe("what's next", () => {
  it("doesn't ask for facts a paused lesson hasn't brought up yet", async () => {
    const { app } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"] } });
    addFact(app.repo, goalId, ids.T!, "Iron", "Fe", [ids.A!]);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    expect((await app.handle("study.summary", { chatId })).next).toBe("Choose your next milestone");
  });
});

describe("the map and deleting", () => {
  it("links facts to the ideas that use them, apart from what ideas rest on", async () => {
    const { app } = setup();
    const { goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    const iron = addFact(app.repo, goalId, ids.T!, "Iron", "Fe", [ids.A!, ids.B!]);
    const view = await app.handle("graph.get", { goalId });
    expect(view.edges).toHaveLength(2);
    expect(view.facts).toMatchObject([{ id: iron, claimIds: [ids.A, ids.B] }]);
    expect(view.collections).toMatchObject([{ name: "Set", topicId: view.nodes[0]!.topicId }]);
    expect((await app.handle("graph.claim", { claimId: ids.A! })).facts.map((f) => f.cue)).toEqual(["Iron"]);
    expect(app.repo.premisesOf(ids.A!)).toEqual([]);
  });

  it("keeps a fact another idea or set still uses, and deletes one nothing does", async () => {
    const { app } = setup();
    const { goalId, ids } = seedTree(app.repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    const shared = addFact(app.repo, goalId, ids.T!, "Iron", "Fe", [ids.A!, ids.B!]);
    const own = addFact(app.repo, goalId, ids.T!, "Copper", "Cu", [ids.A!]);
    const loose = addFact(app.repo, goalId, ids.T!, "Tin", "Sn", [ids.A!]);
    app.repo.db.prepare("DELETE FROM fact_set_items WHERE fact_id = ?").run(loose);
    const plan = await app.handle("graph.planDelete", { claimId: ids.A! });
    expect(plan.facts).toBe(1);
    await app.handle("graph.delete", { claimId: ids.A!, token: plan.token });
    expect(app.repo.facts.allIds()).toEqual([shared, own]);
    expect([...app.repo.facts.ideasOf([shared, own]).values()]).toEqual([[ids.B], [ids.T]]);
  });

  it("keeps facts and their history when the goal's chat is deleted", async () => {
    const { app, factIds, goalId, practice } = practiceApp();
    await finishRound(app, await practice(), capitalOf);
    await app.handle("chats.delete", { chatIds: [app.repo.goal(goalId)!.chatId] });
    expect(app.repo.facts.lines(factIds).map((f) => f.state)).toEqual(["held", "held", "held"]);
  });
});

describe("saved data", () => {
  it("upgrades version 20 in place, keeping goals, evidence and study preferences", () => {
    const file = path.join(tempDir(), "v20.db");
    const seeded = new Repo(openDb(file));
    const { chatId, goalId, ids } = seedTree(seeded, { at: "teach", ideas: { A: ["T"] } });
    seeded.insertEvidence({ claimId: ids.A!, type: "recalled", confidence: 5, chatId, goalId, note: null, jobId: null });
    seeded.saveStudyPreferences(chatId, { questionFormat: "choices", target: 5 });
    seeded.db.close();
    const old = new DatabaseSync(file);
    old.exec(`
      DROP TABLE fact_schedule; DROP TABLE fact_attempts; DROP TABLE fact_links; DROP TABLE fact_set_items; DROP TABLE fact_sets; DROP TABLE facts;
      ALTER TABLE goal_claims DROP COLUMN covered_at;
      ALTER TABLE chats DROP COLUMN fact_focus;
      PRAGMA user_version = 20;
    `);
    old.close();
    const repo = new Repo(openDb(file));
    expect(repo.knownSet([ids.A!]).has(ids.A!)).toBe(true);
    expect(repo.studyPreferences(chatId)).toMatchObject({ questionFormat: "choices", target: 5 });
    expect(repo.goal(goalId)!.stage).toBe("teach");
    const id = addFact(repo, goalId, ids.T!, "Iron", "Fe", [ids.A!]);
    expect(repo.db.prepare("SELECT count(*) AS n FROM change_log WHERE table_name = 'facts' AND row_id = ?").get(id)).toEqual({ n: 1 });
    repo.db.close();
  });

  it("exports facts with their history, but nothing from an unfinished step", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "teach" });
    const id = addFact(repo, goalId, ids.T!, "Iron", "Fe", []);
    repo.facts.record({ factId: id, direction: "forward" }, { kind: "first", outcome: "recalled", form: "typed", response: "Fe", chatId: null, goalId });
    repo.facts.insert({ ask: "a?", askBack: null, cue: "b", answer: "c", accept: [], cueAccept: [], lookalikes: [], cueLookalikes: [], note: null, exact: false }, "unfinished");
    const out = exportAll(repo.db) as Record<string, unknown[]>;
    expect(["facts", "fact_sets", "fact_set_items", "fact_links", "fact_attempts", "fact_schedule"].map((t) => out[t]!.length)).toEqual([1, 1, 1, 1, 1, 1]);
  });
});
