import { describe, expect, it } from "vitest";
import { nowIso } from "./db.ts";
import { GoalSnapshot, milestoneProgress } from "./goal-snapshot.ts";
import type { Repo } from "./repo.ts";
import { isProbeStep, nextTeachStep } from "./teach-step.ts";
import { addAnswer, addIdea, endQuestions, openRepo, seedTree } from "./test-support.ts";
import { claimDetail } from "./views.ts";

const load = (repo: Repo, goalId: string) => GoalSnapshot.load(repo, goalId)!;

describe("milestone progress", () => {
  it("readies a milestone once everything kept before it is reached", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "teach", milestones: ["A", "B", "C", "D"] });
    const order: Record<string, string[]> = { A: [], B: ["A"], C: ["B"], D: ["A"] };
    const outline = { ...repo.goal(goalId)!.outline! };
    outline.milestones = outline.milestones.map((m) => ({ ...m, after: order[m.key]!, dropped: m.key === "B" }));
    const progress = () => milestoneProgress(outline, load(repo, goalId).rows);
    expect([...progress().ready]).toEqual(["A", "C"]);
    repo.setMilestone(goalId, ids.A!, { reachedAt: nowIso() });
    expect([...progress().reached]).toEqual(["A"]);
    expect([...progress().ready]).toEqual(["C", "D"]);
  });
});

describe("a snapshot in time", () => {
  it("leaves out what was added, answered, set aside or undone since", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    const tap = repo.insertEvidence({ claimId: ids.B!, type: "self_reported", confidence: null, chatId: null, goalId, note: null, jobId: null });
    const then = nowIso();
    repo.revokeEvidence(tap);
    addAnswer(repo, goalId, ids.A!, "check", "correct");
    repo.logGoalChange(goalId, ids.B!, "parked", null);
    const late = addIdea(repo, goalId, "Late", { under: [ids.T!] });
    const now = load(repo, goalId);
    const known = (s: GoalSnapshot) => s.whole().states.filter((x) => x.known).map((x) => x.claimId);
    expect(known(now)).toEqual([ids.A]);
    expect(known(now.at(then))).toEqual([ids.B]);
    expect(now.parked.has(ids.B!)).toBe(true);
    expect(now.at(then).parked.size).toBe(0);
    expect(now.at(then).rows.has(late)).toBe(false);
  });
});

describe("the next teaching step", () => {
  it("teaches premises first, and hands back to the idea a premise was proposed for", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"], B: ["T"] } });
    expect(nextTeachStep(load(repo, goalId))).toEqual({ kind: "teach", claimId: ids.A });
    const premise = addIdea(repo, goalId, "Under B", { under: [ids.B!], proposedFor: ids.B! });
    addAnswer(repo, goalId, premise, "check", "correct");
    expect(nextTeachStep(load(repo, goalId), { after: premise })).toEqual({ kind: "teach", claimId: ids.B });
  });

  it("probes an untested idea only when the milestone's own probe came before teaching", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "measure", ideas: { A: ["T"] } });
    addAnswer(repo, goalId, ids.T!, "probe", "wrong");
    endQuestions(repo, goalId);
    expect(nextTeachStep(load(repo, goalId))).toEqual({ kind: "probe", claimId: ids.A, reason: "measured" });
    const other = seedTree(repo, { at: "teach", milestones: ["U"], ideas: { C: ["U"] } });
    addAnswer(repo, other.goalId, other.ids.U!, "check", "wrong");
    expect(nextTeachStep(load(repo, other.goalId))).toEqual({ kind: "teach", claimId: other.ids.C });
  });

  it("stops relying on an idea, and what was assumed from it, once its \"I know this\" is undone", () => {
    const repo = openRepo();
    const { chatId, goalId, ids } = seedTree(repo, { at: "measure", ideas: { A: ["T"], B: ["A"] } });
    const tap = repo.insertEvidence({ claimId: ids.A!, type: "self_reported", confidence: null, chatId, goalId, note: null, jobId: null });
    endQuestions(repo, goalId);
    expect(nextTeachStep(load(repo, goalId))).toEqual({ kind: "teach", claimId: ids.T });
    repo.revokeEvidence(tap);
    expect(nextTeachStep(load(repo, goalId))).toEqual({ kind: "teach", claimId: ids.B });
  });

  it("after the last recheck, probes a part that was only clicked through", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "measure", ideas: { Part: ["A"], A: ["T"] } });
    addAnswer(repo, goalId, ids.Part!, "measure", "correct");
    endQuestions(repo, goalId);
    for (let i = 0; i < 2; i++) addAnswer(repo, goalId, ids.A!, "check", "wrong");
    expect(isProbeStep(load(repo, goalId), ids.Part!)).toBe(false);
    addAnswer(repo, goalId, ids.A!, "check", "wrong");
    expect(nextTeachStep(load(repo, goalId))).toEqual({ kind: "probe", claimId: ids.Part, reason: "ladder" });
  });
});

describe("the map while a step runs", () => {
  it("already shows an idea the running step set aside", () => {
    const repo = openRepo();
    const { chatId, goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"] } });
    const jobId = repo.insertJob(chatId, "teach", {}, {}, "running");
    repo.logGoalChange(goalId, ids.A!, "parked", jobId);
    expect(claimDetail(repo, ids.A!).status).toBe("parked");
    expect(load(repo, goalId).parked.size).toBe(0);
  });
});
