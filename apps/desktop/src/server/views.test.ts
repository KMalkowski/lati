import { transaction } from "./db.ts";
import { describe, expect, it } from "vitest";
import { nowIso } from "./db.ts";
import type { Repo } from "./repo.ts";
import { addAnswer, openRepo, seedTree, sleep, statementOf } from "./test-support.ts";
import { goalView, graphView } from "./views.ts";

function claim(repo: Repo, name: string, session?: string) {
  const c = repo.insertClaim({ name, statement: statementOf(name), jobId: null });
  if (session) repo.addSource(c.id, "lh_session", `chat-${session}`, session, null);
  return c.id;
}

const ideaState = (repo: Repo, goalId: string, milestone: string, claimId: string) => goalView(repo, goalId)!.tree!.branches[milestone]!.find((i) => i.id === claimId)!.state;

describe("goalView", () => {
  it("shows a check as soon as the tutor's turn commits it", () => {
    const repo = openRepo();
    const { chatId, goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"] } });
    const jobId = repo.insertJob(chatId, "teach", {}, {});
    repo.insertEvidence({ claimId: ids.A!, type: "checked_correct", confidence: 5, chatId, goalId, cardKind: "check", targetId: ids.T!, note: null, jobId });
    expect(ideaState(repo, goalId, "T", ids.A!)).toBe("ready");
    expect(goalView(repo, goalId)!.tree!.milestones[0]!.known).toBe(0);
    repo.commitJob(jobId);
    expect(ideaState(repo, goalId, "T", ids.A!)).toBe("known");
    expect(goalView(repo, goalId)!.tree!.milestones[0]!.known).toBe(1);
  });

  it("shows an idea set aside here but checked elsewhere as known", () => {
    const repo = openRepo();
    const { goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"] } });
    repo.logGoalChange(goalId, ids.A!, "parked", null);
    expect(ideaState(repo, goalId, "T", ids.A!)).toBe("aside");
    addAnswer(repo, null, ids.A!, "check", "correct");
    expect(ideaState(repo, goalId, "T", ids.A!)).toBe("known");
  });
});

describe("evidence", () => {
  it("is stamped with when its job commits, so a goal's past never gains rows", async () => {
    const repo = openRepo();
    const chat = repo.insertChat("free", "C");
    const a = claim(repo, "A");
    const jobId = repo.insertJob(chat.id, "chat", {}, {});
    repo.insertEvidence({ claimId: a, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: null, note: null, jobId });
    const written = repo.evidence(a)[0]!.createdAt;
    await sleep(5);
    const before = nowIso();
    repo.commitJob(jobId);
    expect(written < before).toBe(true);
    expect(repo.evidence(a)[0]!.createdAt > before).toBe(true);
  });

  it("undoes an 'I know this' made in another goal", () => {
    const repo = openRepo();
    const { chatId, goalId, ids } = seedTree(repo, { at: "teach", ideas: { A: ["T"] } });
    const a = ids.A!;
    repo.insertEvidence({ claimId: a, type: "self_reported", confidence: null, chatId, goalId, note: null, jobId: null });
    expect(repo.knownSet([a]).has(a)).toBe(true);
    repo.revokeSelfReports(a);
    expect(repo.knownSet([a]).has(a)).toBe(false);
  });
});

describe("graphView topics", () => {
  it("groups imported claims into one island per session title", () => {
    const repo = openRepo();
    const a = claim(repo, "Same-origin policy", "Cybersecurity");
    const b = claim(repo, "CSRF tokens", "Cybersecurity");
    claim(repo, "ISR", "Next.js caching");
    repo.insertEdge(a, b, null);
    const view = graphView(repo, null);
    expect(view.topics.map((t) => t.name).toSorted()).toEqual(["Cybersecurity", "Next.js caching"]);
    expect(view.nodes.find((n) => n.id === a)!.topicId).toBe("s:Cybersecurity");
  });

  it("keeps untitled sessions apart", () => {
    const repo = openRepo();
    const a = repo.insertClaim({ name: "A", statement: "A s", jobId: null }).id;
    const b = repo.insertClaim({ name: "B", statement: "B s", jobId: null }).id;
    repo.addSource(a, "lh_session", "chat-1", "LearnHarness session", null);
    repo.addSource(b, "lh_session", "chat-2", "LearnHarness session", null);
    expect(graphView(repo, null).topics).toHaveLength(2);
  });

  it("opens the island holding a goal built only from earlier claims", () => {
    const repo = openRepo();
    claim(repo, "HTTP freshness", "Next.js caching");
    const { goalId } = seedTree(repo, { at: "teach", milestones: ["HTTP freshness"] });
    expect(graphView(repo, goalId).focusTopicId).toBe("s:Next.js caching");
  });

  it("marks due claims by Practice's rule, known or not", () => {
    const repo = openRepo();
    const a = claim(repo, "Cache stampede", "Next.js caching");
    repo.setSchedule(a, 1, new Date(Date.now() - 60_000).toISOString());
    const node = graphView(repo, null).nodes.find((n) => n.id === a)!;
    expect(node.status).toBe("unknown");
    expect(node.due).toBe(true);
  });

  it("keeps the requested goal's claims and counts every link past the size cap", () => {
    const repo = openRepo();
    const hub = claim(repo, "Hub", "Big");
    transaction(repo.db, () => {
      for (let i = 0; i < 620; i++) repo.insertEdge(hub, claim(repo, `Leaf ${i}`, "Big"), null);
    });
    const { goalId, ids } = seedTree(repo, { at: "teach", milestones: ["Lone"] });
    const view = graphView(repo, goalId);
    expect(view.truncated).toBe(true);
    expect(view.nodes.some((n) => n.id === ids.Lone)).toBe(true);
    expect(view.nodes.find((n) => n.id === hub)!.links).toBe(620);
  });

  it("opens a goal on the island holding its claims, even if it joined another topic", () => {
    const repo = openRepo();
    const a1 = claim(repo, "A one", "A");
    const a2 = claim(repo, "A two", "A");
    const b1 = claim(repo, "B one", "B");
    const b2 = claim(repo, "B two", "B");
    repo.insertEdge(a1, b1, null);
    repo.insertEdge(a2, b2, null);
    const { goalId } = seedTree(repo, { at: "teach", milestones: ["B one"], ideas: { "B two": ["B one"] } });
    expect(graphView(repo, goalId).focusTopicId).toBe("s:B");
  });
});

describe("unread chats", () => {
  it("marks a chat unread when the tutor replies, and read once it's opened", async () => {
    const repo = openRepo();
    const chat = repo.insertChat("free", "Ask anything");
    repo.markChatRead(chat.id);
    await sleep(5);
    repo.insertMessage(chat.id, "tutor", [{ type: "text", text: "Here's the idea." }]);
    expect(repo.listChats().find((c) => c.id === chat.id)!.unread).toBe(true);
    await sleep(5);
    repo.markChatRead(chat.id);
    expect(repo.listChats().find((c) => c.id === chat.id)!.unread).toBe(false);
  });
});
