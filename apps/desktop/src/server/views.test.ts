import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db.ts";
import { Repo } from "./repo.ts";
import { graphView } from "./views.ts";

function freshRepo(): Repo {
  return new Repo(openDb(path.join(mkdtempSync(path.join(tmpdir(), "lati-views-")), "lati.db")));
}

function claim(repo: Repo, name: string, session?: string) {
  const c = repo.insertClaim({ name, statement: `${name} statement`, jobId: null });
  if (session) repo.addSource(c.id, "lh_session", `chat-${session}`, session, null);
  return c.id;
}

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
