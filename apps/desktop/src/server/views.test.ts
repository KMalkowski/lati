import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db.ts";
import { Repo } from "./repo.ts";
import { goalView, graphView } from "./views.ts";

function freshRepo(): Repo {
  return new Repo(openDb(path.join(mkdtempSync(path.join(tmpdir(), "lati-views-")), "lati.db")));
}

function claim(repo: Repo, name: string, session?: string) {
  const c = repo.insertClaim({ name, statement: `${name} statement`, jobId: null });
  if (session) repo.addSource(c.id, "lh_session", `chat-${session}`, session, null);
  return c.id;
}

describe("migrations", () => {
  it("moves old confidence words onto the 1–5 scale, in evidence and in answered cards", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "lati-migrate-")), "lati.db");
    const repo = new Repo(openDb(file));
    const c = claim(repo, "A");
    const chat = repo.insertChat("free", "C");
    for (const word of ["guessing", "unsure", "sure"]) {
      repo.db.prepare("INSERT INTO evidence (id, claim_id, type, confidence, created_at, updated_at) VALUES (?, ?, 'checked_correct', ?, ?, ?)").run(word, c, word, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z");
    }
    const card = { id: "k", kind: "check", claimIds: [c], question: "Q", choices: null, verdict: null, feedback: null, modelSolution: null, answer: { text: "x", choice: null, confidence: "unsure", reasoning: "", dontKnow: false } };
    const msg = repo.insertMessage(chat.id, "tutor", [{ type: "text", text: "said \"confidence\":\"sure\" in passing" }, { type: "card", card } as never]);
    repo.db.exec("PRAGMA user_version = 8");
    repo.db.close();

    const after = new Repo(openDb(file));
    const rows = after.db.prepare("SELECT id, confidence FROM evidence ORDER BY id").all() as { id: string; confidence: unknown }[];
    expect(Object.fromEntries(rows.map((r) => [r.id, Number(r.confidence)]))).toEqual({ guessing: 1, sure: 5, unsure: 3 });
    expect(after.evidence(c).map((e) => e.confidence).toSorted()).toEqual([1, 3, 5]);
    const parts = after.messages(chat.id).find((m) => m.id === msg.id)!.parts;
    expect(parts[0]).toEqual({ type: "text", text: 'said "confidence":"sure" in passing' });
    expect((parts[1] as { card: { answer: { confidence: unknown } } }).card.answer.confidence).toBe(3);
  });
});

describe("goalView burndown", () => {
  it("shows a check as soon as the tutor's turn commits it", () => {
    const repo = freshRepo();
    const chat = repo.insertChat("goal", "G");
    const goal = repo.insertGoal(chat.id, "G");
    const a = claim(repo, "A");
    const t = claim(repo, "T");
    repo.insertEdge(a, t, null);
    repo.addGoalClaim(goal.id, a, "draft", 1, null);
    repo.addGoalClaim(goal.id, t, "target", 0, null);
    repo.updateGoal(goal.id, { stage: "teach", startDate: new Date(Date.now() - 60_000).toISOString(), endDate: null });
    expect(goalView(repo, goal.id)!.burndown!.left).toBe(2);
    // A turn grades A correct: pending until it commits, and a view fetched meanwhile doesn't count it yet.
    const jobId = repo.insertJob(chat.id, "teach" as never, {}, {});
    repo.insertEvidence({ claimId: a, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: goal.id, note: null, jobId });
    expect(goalView(repo, goal.id)!.burndown!.left).toBe(2);
    repo.commitJob(jobId);
    expect(goalView(repo, goal.id)!.burndown!.left).toBe(1);
  });

  it("stamps a job's history rows with when they commit, so a goal's past never gains rows", () => {
    const repo = freshRepo();
    const chat = repo.insertChat("goal", "G");
    const a = claim(repo, "A");
    const jobId = repo.insertJob(chat.id, "teach" as never, {}, {});
    repo.insertEvidence({ claimId: a, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: null, note: null, jobId });
    repo.db.prepare("UPDATE evidence SET created_at = '2020-01-01T00:00:00.000Z' WHERE job_id = ?").run(jobId);
    const before = new Date().toISOString();
    repo.commitJob(jobId);
    expect(repo.evidence(a)[0]!.createdAt >= before).toBe(true);
  });
});

describe("goalView statuses", () => {
  it("shows an idea parked here but checked elsewhere as known, not still to crack", () => {
    const repo = freshRepo();
    const chat = repo.insertChat("goal", "G");
    const goal = repo.insertGoal(chat.id, "G");
    const p = claim(repo, "P");
    const t = claim(repo, "T");
    repo.insertEdge(p, t, null);
    repo.addGoalClaim(goal.id, p, "draft", 1, null);
    repo.addGoalClaim(goal.id, t, "target", 0, null);
    repo.logGoalChange(goal.id, p, "parked", null);
    repo.insertEvidence({ claimId: p, type: "checked_correct", confidence: 5, chatId: null, goalId: null, note: null, jobId: null });
    const view = goalView(repo, goal.id)!;
    const item = view.plan.find((i) => i.claim.id === p)!;
    expect(item.status).toBe("known");
    expect(item.setAside).toBe(false);
    expect(view.counts.parked).toBe(0);
  });

  it("undoes an 'I know this' made in another goal", () => {
    const repo = freshRepo();
    const a = claim(repo, "A");
    const chatA = repo.insertChat("goal", "GA");
    const goalA = repo.insertGoal(chatA.id, "GA");
    repo.insertEvidence({ claimId: a, type: "self_reported", confidence: null, chatId: chatA.id, goalId: goalA.id, note: null, jobId: null });
    expect(repo.knownSet([a]).has(a)).toBe(true);
    repo.revokeSelfReports(a);
    expect(repo.knownSet([a]).has(a)).toBe(false);
  });
});

describe("graphView topics", () => {
  it("groups imported claims into one island per session title", () => {
    const repo = freshRepo();
    const a = claim(repo, "Same-origin policy", "Cybersecurity");
    const b = claim(repo, "CSRF tokens", "Cybersecurity");
    claim(repo, "ISR", "Next.js caching");
    repo.insertEdge(a, b, null);
    const view = graphView(repo, null);
    expect(view.topics.map((t) => t.name).toSorted()).toEqual(["Cybersecurity", "Next.js caching"]);
    expect(view.nodes.find((n) => n.id === a)!.topicId).toBe("s:Cybersecurity");
  });

  it("keeps untitled sessions apart", () => {
    const repo = freshRepo();
    const a = repo.insertClaim({ name: "A", statement: "A s", jobId: null }).id;
    const b = repo.insertClaim({ name: "B", statement: "B s", jobId: null }).id;
    repo.addSource(a, "lh_session", "chat-1", "LearnHarness session", null);
    repo.addSource(b, "lh_session", "chat-2", "LearnHarness session", null);
    expect(graphView(repo, null).topics).toHaveLength(2);
  });

  it("opens the island holding a goal built only from earlier claims", () => {
    const repo = freshRepo();
    const a = claim(repo, "HTTP freshness", "Next.js caching");
    const chat = repo.insertChat("goal", "Revalidate pages");
    const goal = repo.insertGoal(chat.id, "Revalidate pages");
    repo.addGoalClaim(goal.id, a, "target", 0, null);
    expect(graphView(repo, goal.id).focusTopicId).toBe("s:Next.js caching");
  });

  it("marks due claims by Practice's rule, known or not", () => {
    const repo = freshRepo();
    const a = claim(repo, "Cache stampede", "Next.js caching");
    repo.setSchedule(a, 1, new Date(Date.now() - 60_000).toISOString());
    const node = graphView(repo, null).nodes.find((n) => n.id === a)!;
    expect(node.status).toBe("unknown");
    expect(node.due).toBe(true);
  });

  it("keeps the requested goal's claims and counts every link past the size cap", () => {
    const repo = freshRepo();
    const hub = claim(repo, "Hub", "Big");
    for (let i = 0; i < 620; i++) repo.insertEdge(hub, claim(repo, `Leaf ${i}`, "Big"), null);
    const lone = claim(repo, "Lone goal claim");
    const chat = repo.insertChat("goal", "Small goal");
    const goal = repo.insertGoal(chat.id, "Small goal");
    repo.addGoalClaim(goal.id, lone, "target", 0, null);
    const view = graphView(repo, goal.id);
    expect(view.truncated).toBe(true);
    expect(view.nodes.some((n) => n.id === lone)).toBe(true);
    expect(view.nodes.find((n) => n.id === hub)!.links).toBe(620);
  });

  it("opens a goal on the island holding its claims, even if it joined another topic", () => {
    const repo = freshRepo();
    const a1 = claim(repo, "A one", "A");
    const a2 = claim(repo, "A two", "A");
    const b1 = claim(repo, "B one", "B");
    const b2 = claim(repo, "B two", "B");
    repo.insertEdge(a1, b1, null);
    repo.insertEdge(a2, b2, null);
    const chat = repo.insertChat("goal", "Reuse B");
    const goal = repo.insertGoal(chat.id, "Reuse B");
    repo.addGoalClaim(goal.id, b1, "target", 0, null);
    repo.addGoalClaim(goal.id, b2, "draft", 0, null);
    expect(graphView(repo, goal.id).focusTopicId).toBe("s:B");
  });
});

describe("unread chats", () => {
  it("marks a chat unread when the tutor replies, and read once it's opened", async () => {
    const repo = freshRepo();
    const chat = repo.insertChat("free", "Ask anything");
    repo.markChatRead(chat.id);
    await new Promise((r) => setTimeout(r, 5));
    repo.insertMessage(chat.id, "tutor", [{ type: "text", text: "Here's the idea." }]);
    expect(repo.listChats().find((c) => c.id === chat.id)!.unread).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    repo.markChatRead(chat.id);
    expect(repo.listChats().find((c) => c.id === chat.id)!.unread).toBe(false);
  });
});
