import { describe, expect, it } from "vitest";
import type { LatiApp } from "./app.ts";
import { nowIso } from "./db.ts";
import { planDelete } from "./graph-delete.ts";
import { addAnswer, addIdea, idle, seedTree, sleep } from "./test-support.ts";
import { answer, lastCard, partsOf, seededCard, setup } from "./test-tutor.ts";

describe("deleting from the knowledge map", () => {
  /**
   * Two goals, each its own island: G1 (T1 ← A, S and eight more) and, later, G2 (T2 ← S and eight more), sharing S.
   * G1 is being taught, with an open check on A. G2 is done.
   */
  function twoGoals(app: LatiApp) {
    const more = (prefix: string, under: string) => Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${prefix}${i}`, [under]]));
    const one = seedTree(app.repo, { at: "teach", milestones: ["T1"], ideas: { A: ["T1"], S: ["T1"], ...more("F", "T1") } });
    const two = seedTree(app.repo, { at: "done", milestones: ["T2"], ideas: { S: ["T2"], ...more("H", "T2") } });
    const a = one.ids.A!;
    addAnswer(app.repo, one.goalId, a, "check", "wrong");
    app.repo.updateGoal(one.goalId, { currentClaimId: a });
    const open = seededCard("OPENA", "check", a);
    app.repo.insertMessage(one.chatId, "tutor", [{ type: "card", card: open }]);
    return { t1: one.ids.T1!, a, s: one.ids.S!, t2: two.ids.T2!, f: one.ids.F0!, g1: { chatId: one.chatId, goalId: one.goalId }, g2: { chatId: two.chatId, goalId: two.goalId }, open: open.id };
  }

  it("deletes an idea with its links and progress, closes the card on it, and teaching moves on", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    expect(plan).toMatchObject({ claimIds: [w.a], goals: [{ id: w.g1.goalId, title: "Learn T1" }], blocked: null });
    provider.scripts.push(async () => "");
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    await idle(app, w.g1.chatId);
    expect(app.repo.claim(w.a)).toBeNull();
    expect(app.repo.evidenceFor([w.a]).get(w.a) ?? []).toEqual([]);
    expect(app.repo.allEdges().some((e) => e.premiseId === w.a)).toBe(false);
    expect(app.repo.goalClaims(w.g1.goalId).map((r) => r.claimId)).not.toContain(w.a);
    expect(app.repo.goal(w.g1.goalId)!.currentClaimId).not.toBe(w.a);
    expect(app.repo.findCard(w.g1.chatId, w.open)).toBeNull();
    expect(provider.prompts[0]).toContain("Claim to teach now");
    expect(provider.prompts[0]).not.toContain(`[${w.a}]`);
  });

  it("won't delete an open goal's own target, or anything while the tutor works", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    expect((await app.handle("graph.planDelete", { claimId: w.t1 })).blocked).toMatch(/what the goal “Learn T1” is for/);
    await expect(app.handle("graph.delete", { claimId: w.t1, token: "" })).rejects.toThrow(/Delete that goal instead/);
    expect((await app.handle("graph.planDelete", { claimId: w.t2 })).blocked).toBeNull();
    expect(planDelete(app.repo, { claimId: w.s }, (id) => id === w.g2.chatId).plan.blocked).toMatch(/The tutor is working in “Learn T2”/);
  });

  it("deletes a topic: its goal chat and the ideas only it uses, keeping shared ones", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goalId}` });
    // T1 and A are G1's alone; S is shared with G2 (drawn on G1's island, which brought it in first).
    expect(plan.claimIds).toHaveLength(10);
    expect(plan.claimIds).not.toContain(w.s);
    expect(plan.kept).toBe(1);
    expect(plan.chats).toEqual([{ id: w.g1.chatId, title: "Learn T1", open: true }]);
    await app.handle("graph.delete", { topicId: `g:${w.g1.goalId}`, token: plan.token });
    expect(app.repo.chat(w.g1.chatId)).toBeNull();
    expect([w.t1, w.a].map((id) => app.repo.claim(id))).toEqual([null, null]);
    expect(app.repo.claim(w.s)).not.toBeNull();
    expect(app.repo.goalClaims(w.g2.goalId)).toHaveLength(10);
  });

  it("lists an island's subtopic goals as in progress, and refuses a delete the dialog didn't show", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    // Built mostly on G1's ideas, so it joins G1's island as a subtopic.
    const sub = seedTree(app.repo, { at: "teach", title: "Polish T1", milestones: ["P"], ideas: { A: ["P"] } });
    const before = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goalId}` });
    expect(before.chats.map((c) => [c.title, c.open])).toEqual([["Learn T1", true], ["Polish T1", true]]);
    addIdea(app.repo, sub.goalId, "Q", { under: [sub.ids.P!] });
    await expect(app.handle("graph.delete", { topicId: `g:${w.g1.goalId}`, token: before.token })).rejects.toThrow(/changed since you looked/);
    expect(app.repo.chat(w.g1.chatId)).not.toBeNull();
  });

  it("moves a shared idea to its other imported topic, so a deleted one leaves the map", async () => {
    const { app } = setup();
    const x = app.repo.insertClaim({ name: "X", statement: "X holds here.", jobId: null });
    const y = app.repo.insertClaim({ name: "Y", statement: "Y holds here.", jobId: null });
    app.repo.addSource(x.id, "lh_session", "s1", "First session", null);
    app.repo.addSource(y.id, "lh_session", "s1", "First session", null);
    await sleep(5);
    app.repo.addSource(x.id, "lh_session", "s2", "Second session", null);
    const plan = await app.handle("graph.planDelete", { topicId: "s:First session" });
    expect([plan.claimIds, plan.kept]).toEqual([[y.id], 1]);
    await app.handle("graph.delete", { topicId: "s:First session", token: plan.token });
    const view = await app.handle("graph.get", { goalId: null });
    expect(view.topics.map((t) => t.id)).toEqual(["s:Second session"]);
    expect(view.nodes.find((n) => n.id === x.id)!.topicId).toBe("s:Second session");
    // Ideas no topic brought in sit on "Other ideas", which can go too.
    const loose = app.repo.insertClaim({ name: "Loose", statement: "Loose holds here.", jobId: null });
    const other = await app.handle("graph.planDelete", { topicId: "other" });
    expect(other.claimIds).toEqual([loose.id]);
  });

  it("moves teaching on when a deleted idea cuts the one being taught off its milestone", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    const p = addIdea(app.repo, w.g1.goalId, "P", { under: [w.a], depth: 2 });
    app.repo.removeCard(w.g1.chatId, w.open);
    app.repo.updateGoal(w.g1.goalId, { currentClaimId: p });
    const open = seededCard("OPENP", "check", p);
    app.repo.insertMessage(w.g1.chatId, "tutor", [{ type: "card", card: open }]);
    // Already off every path, so this delete isn't what cuts it off.
    const stray = addIdea(app.repo, w.g1.goalId, "Stray", { under: [] });
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    expect([plan.dependents, plan.orphans]).toEqual([2, 1]);
    provider.scripts.push(async () => "");
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    await idle(app, w.g1.chatId);
    expect(app.repo.findCard(w.g1.chatId, open.id)).toBeNull();
    const left = app.repo.goalClaims(w.g1.goalId).map((r) => r.claimId);
    expect(left).not.toContain(p);
    expect(left).toContain(stray);
    expect(app.repo.claim(p)).not.toBeNull();
    expect(provider.prompts[0]).toContain("Claim to teach now");
    expect(provider.prompts[0]).not.toContain(`[${p}]`);
  });

  it("drops an answer whose grading failed on a deleted idea, so Retry doesn't run it", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    app.repo.updateCard(w.g1.chatId, w.open, (c) => ({ ...c, answer: { text: "Because of B.", choice: null, confidence: 3, reasoning: "", dontKnow: false } }));
    const job = app.repo.insertJob(w.g1.chatId, "teach", {}, { type: "answer", cardId: w.open });
    app.repo.updateJob(job, { status: "failed", error: "boom" });
    expect(app.engine.resumable(w.g1.chatId)?.kind).toBe("retry");
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    expect(app.repo.findCard(w.g1.chatId, w.open)).toBeNull();
    expect(app.engine.resumable(w.g1.chatId)?.kind).not.toBe("retry");
  });

  it("gives a practice session the next problem when its open one's idea is deleted", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    for (const id of [w.s, w.t2]) {
      addAnswer(app.repo, w.g2.goalId, id, "check", "correct");
      app.repo.setSchedule(id, 0, nowIso());
    }
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s, w.t2] });
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([w.s]);
    provider.scripts.push(async () => "");
    const plan = await app.handle("graph.planDelete", { claimId: w.s });
    await app.handle("graph.delete", { claimId: w.s, token: plan.token });
    await idle(app, chatId);
    // The next problem was asked for (the scripted turn then skips it, so a follow-up may come too).
    expect(provider.prompts.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps past cards about a deleted idea as history, and leaves another step's Retry alone", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    app.repo.removeCard(w.g1.chatId, w.open);
    const given = { ...answer(3, "A guess."), reasoning: "" };
    const predicted = { ...seededCard("PRED", "predict", w.a), answer: given };
    const checked = { ...seededCard("CHK", "check", w.a), answer: given, verdict: "correct" as const };
    const ungraded = { ...seededCard("OPENS", "check", w.s), answer: given };
    for (const card of [predicted, checked, ungraded]) app.repo.insertMessage(w.g1.chatId, "tutor", [{ type: "card", card }]);
    const job = app.repo.insertJob(w.g1.chatId, "teach", {}, { type: "answer", cardId: ungraded.id });
    app.repo.updateJob(job, { status: "failed", error: "boom" });
    app.repo.updateGoal(w.g1.goalId, { currentClaimId: w.s });
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    expect(app.repo.findCard(w.g1.chatId, predicted.id)).not.toBeNull();
    expect(app.repo.findCard(w.g1.chatId, checked.id)).not.toBeNull();
    expect(app.engine.resumable(w.g1.chatId)?.kind).toBe("retry");
  });

  it("refuses a delete whose links changed since the dialog, even with the same idea", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { claimId: w.f });
    expect(plan.dependents).toBe(1);
    const extra = app.repo.insertClaim({ name: "Z", statement: "Z holds here.", jobId: null });
    app.repo.insertEdge(w.f, extra.id, null);
    await expect(app.handle("graph.delete", { claimId: w.f, token: plan.token })).rejects.toThrow(/changed since you looked/);
    const again = await app.handle("graph.planDelete", { claimId: w.f });
    const under = app.repo.insertClaim({ name: "U", statement: "U holds here.", jobId: null });
    app.repo.insertEdge(under.id, w.f, null);
    await expect(app.handle("graph.delete", { claimId: w.f, token: again.token })).rejects.toThrow(/changed since you looked/);
  });

  it("ends a practice session whose only idea was deleted, instead of asking for a problem", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    addAnswer(app.repo, w.g2.goalId, w.s, "check", "correct");
    app.repo.setSchedule(w.s, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s] });
    await idle(app, chatId);
    const plan = await app.handle("graph.planDelete", { claimId: w.s });
    await app.handle("graph.delete", { claimId: w.s, token: plan.token });
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    expect((await app.handle("chats.get", { chatId })).ended).toBe(true);
  });

  it("says a practice session is over when its last idea goes after the problem was graded", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    addAnswer(app.repo, w.g2.goalId, w.s, "check", "correct");
    app.repo.setSchedule(w.s, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s] });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    app.repo.updateCard(chatId, card.id, (c) => ({ ...c, answer: { text: "S, because.", choice: null, confidence: 4, reasoning: "", dontKnow: false }, verdict: "correct" }));
    const plan = await app.handle("graph.planDelete", { claimId: w.s });
    await app.handle("graph.delete", { claimId: w.s, token: plan.token });
    const before = app.repo.messages(chatId).length;
    const view = await app.handle("chats.get", { chatId });
    expect([view.ended, view.resume]).toEqual([true, null]);
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    expect(app.repo.messages(chatId)).toHaveLength(before);
  });

  it("leaves older practice sessions alone: no notice, no tutor turn, same place in the sidebar", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    addAnswer(app.repo, w.g2.goalId, w.s, "check", "correct");
    app.repo.setSchedule(w.s, 0, nowIso());
    // Last week's session on S, with a problem still open.
    const old = app.repo.insertChat("practice", "Practice · S");
    app.repo.db.prepare("UPDATE chats SET focus = ?, created_at = ?, updated_at = ? WHERE id = ?").run(JSON.stringify([w.s]), "2026-11-20T10:00:00.000Z", "2026-11-20T10:00:00.000Z", old.id);
    app.repo.insertMessage(old.id, "tutor", [{ type: "card", card: { id: "OLDP".padEnd(26, "0"), kind: "problem", claimIds: [w.s], question: "Use S.", choices: null, answer: null, verdict: null, feedback: null, modelSolution: "S." } }]);
    app.repo.db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run("2026-11-20T10:00:00.000Z", old.id);
    const plan = await app.handle("graph.planDelete", { claimId: w.s });
    await app.handle("graph.delete", { claimId: w.s, token: plan.token });
    await idle(app, old.id);
    expect(app.repo.findCard(old.id, "OLDP".padEnd(26, "0"))).toBeNull();
    expect(provider.prompts).toHaveLength(0);
    expect(app.repo.messages(old.id).flatMap((m) => m.parts).some((p) => p.type === "notice")).toBe(false);
    expect(app.repo.chat(old.id)!.updatedAt).toBe("2026-11-20T10:00:00.000Z");
    expect((await app.handle("chats.get", { chatId: old.id })).ended).toBe(true);
  });

  it("doesn't call a session over when its idea is only not practicable right now", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    // "I know this" on S, practice it, then undo the tap: S isn't practicable, but it wasn't deleted.
    app.repo.insertEvidence({ claimId: w.s, type: "self_reported", confidence: null, chatId: w.g1.chatId, goalId: w.g1.goalId, note: "I know this", jobId: null });
    app.repo.setSchedule(w.s, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s] });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    app.repo.updateCard(chatId, card.id, (c) => ({ ...c, answer: { text: "S.", choice: null, confidence: 4, reasoning: "", dontKnow: false }, verdict: "correct" }));
    await app.handle("goals.planAction", { goalId: w.g1.goalId, claimId: w.s, action: "unknow" });
    expect((await app.handle("chats.get", { chatId })).ended).toBe(false);
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    const texts = partsOf(app, chatId).flatMap((p) => (p.type === "notice" ? [p.text] : []));
    expect(texts.some((t) => t.startsWith("Nothing here to practice right now"))).toBe(true);
    expect(texts.some((t) => t.includes("deleted"))).toBe(false);
  });

  it("names a renamed goal's island by its new name", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    await app.handle("chats.rename", { chatId: w.g1.chatId, title: "My T1 goal" });
    const view = await app.handle("graph.get", { goalId: w.g1.goalId });
    expect(view.topics.find((t) => t.id === `g:${w.g1.goalId}`)!.name).toBe("My T1 goal");
    expect(view.goal!.title).toBe("My T1 goal");
    expect(app.repo.goal(w.g1.goalId)!.title).toBe("Learn T1");
  });

  it("stops showing an idea as still to crack once a delete cuts it out of the goal that set it aside", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const p = addIdea(app.repo, w.g1.goalId, "P", { under: [w.a], depth: 2 });
    app.repo.logGoalChange(w.g1.goalId, p, "parked", null);
    const status = async () => (await app.handle("graph.claim", { claimId: p })).status;
    expect(await status()).toBe("parked");
    app.repo.removeCard(w.g1.chatId, w.open);
    app.repo.updateGoal(w.g1.goalId, { currentClaimId: null });
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    expect(plan.orphanGoals).toEqual(["Learn T1"]);
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    expect(await status()).toBe("unknown");
  });

  it("refuses a topic delete after a chat it names was renamed", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goalId}` });
    await app.handle("chats.rename", { chatId: w.g1.chatId, title: "Something else" });
    await expect(app.handle("graph.delete", { topicId: `g:${w.g1.goalId}`, token: plan.token })).rejects.toThrow(/changed since you looked/);
  });

  it("deletes imported topics in either order without bringing one back", async () => {
    for (const first of ["s:Older", "s:Newer"]) {
      const { app } = setup();
      const [a, x, y] = ["A", "X", "Y"].map((name) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null }));
      app.repo.addSource(a!.id, "lh_session", "o", "Older", null);
      app.repo.addSource(x!.id, "lh_session", "o", "Older", null);
      await sleep(5);
      app.repo.addSource(x!.id, "lh_session", "n", "Newer", null);
      app.repo.addSource(y!.id, "lh_session", "n", "Newer", null);
      const del = async (topicId: string) => {
        const plan = await app.handle("graph.planDelete", { topicId });
        await app.handle("graph.delete", { topicId, token: plan.token });
      };
      await del(first);
      expect((await app.handle("graph.get", { goalId: null })).topics.map((t) => t.id)).not.toContain(first);
      await del(first === "s:Older" ? "s:Newer" : "s:Older");
      expect((await app.handle("graph.get", { goalId: null })).topics.map((t) => t.id)).toEqual([]);
    }
  });

  it("moves teaching on when the idea being taught is deleted with no card waiting", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.removeCard(w.g1.chatId, w.open);
    provider.scripts.push(async () => "");
    const plan = await app.handle("graph.planDelete", { claimId: w.a });
    await app.handle("graph.delete", { claimId: w.a, token: plan.token });
    await idle(app, w.g1.chatId);
    expect(provider.prompts[0]).toContain("Claim to teach now");
  });
});
