import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProviderService } from "@lati/providers";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { LatiApp } from "./app.ts";
import { listThreads, threadReport } from "./thread-report.ts";

const idle: ProviderService = {
  id: "claude",
  detect: () => Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, message: null }),
  runTurn: () => {
    throw new Error("no turns in these tests");
  },
};

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-thread-"));
  const app = new LatiApp(dir, idle, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
  return { app, dir };
}

/** A goal with one answered measure card, a failed job, and the evidence the answer left. */
function seed(app: LatiApp) {
  const repo = app.repo;
  const claim = repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
  const chat = repo.insertChat("goal", "Understand routing");
  const goal = repo.insertGoal(chat.id, "How does data find its way across the internet?");
  repo.setChatGoal(chat.id, goal.id);
  repo.addGoalClaim(goal.id, claim.id, "target", 0, null);
  const premise = repo.insertClaim({ name: "Addresses", statement: "Every host has an IP address.", jobId: null });
  repo.insertEdge(premise.id, claim.id, null);
  repo.addGoalClaim(goal.id, premise.id, "draft", 1, null);
  repo.logGoalChange(goal.id, premise.id, "parked", null);
  const job = repo.insertJob(chat.id, "measure", { measure: "abc123" }, { type: "continue" });
  repo.updateJob(job, { status: "failed", error: "stalled: no reply for 3 minutes" });
  repo.insertMessage(chat.id, "tutor", [
    {
      type: "card",
      card: {
        id: "01M8W4DTVQG1CQDVY36XMN9QDA",
        kind: "measure",
        claimIds: [claim.id],
        question: "How is an email sent?",
        choices: ["In packets", "As one stream"],
        answer: { text: "", choice: "As one stream", confidence: 4, reasoning: "it's one message", dontKnow: false },
        verdict: "wrong",
        feedback: "It's split into packets.",
        modelSolution: "In packets",
        material: "| Layer | Unit |\n|---|---|\n| IP | packet |",
      },
    },
  ]);
  repo.insertEvidence({ claimId: claim.id, type: "checked_wrong", confidence: 4, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
  repo.setProviderSession(chat.id, "sess-2");
  return { chat, goal, claim };
}

describe("thread report", () => {
  it("tells the whole thread: goal, plan, cards with answers, jobs, evidence and the tutor's transcript", () => {
    const { app, dir } = setup();
    const { chat } = seed(app);
    app.repo.saveSetting("claudeProxyToken", "sk-never-print-this");
    // Claude Code's transcript for the tutor's working folder.
    const claudeDir = path.join(dir, "claude");
    const project = path.join(claudeDir, "projects", path.join(dir, "sessions", chat.id).replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(project, { recursive: true });
    const lines = [
      { type: "user", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "Ask the next measure question." } },
      { type: "assistant", timestamp: "2026-12-01T10:00:04Z", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "thinking", thinking: "They may confuse packets with streams." }] } },
      { type: "assistant", timestamp: "2026-12-01T10:00:05Z", message: { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "mcp__lati__ask", input: { kind: "measure" } }] } },
      { type: "user", timestamp: "2026-12-01T10:00:06Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", is_error: true, content: [{ type: "text", text: "Choices must differ." }] }] } },
      // Claude Code keeps an API error's details in `error` and its retry counters beside it, not in `content`.
      { type: "system", subtype: "api_error", level: "error", timestamp: "2026-12-01T10:00:07Z", uuid: "u1", error: { message: "529 Overloaded" }, retryInMs: 2000, retryAttempt: 1, maxRetries: 10 },
      { type: "assistant", timestamp: "2026-12-01T10:00:08Z", error: "rate_limit", message: { role: "assistant", content: [] } },
      {
        type: "assistant",
        timestamp: "2026-12-01T10:00:09Z",
        message: {
          role: "assistant",
          content: [
            { type: "server_tool_use", id: "ws1", name: "web_search", input: { query: "packet switching" } },
            { type: "web_search_tool_result", tool_use_id: "ws1", content: { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" } },
            { type: "server_tool_use", id: "wf1", name: "web_fetch", input: { url: "https://example.com/packets" } },
            {
              type: "web_fetch_tool_result",
              tool_use_id: "wf1",
              content: { type: "web_fetch_result", url: "https://example.com/packets", content: { type: "document", source: { type: "text", data: "Packets carry headers." } } },
            },
          ],
        },
      },
      { type: "assistant", timestamp: "2026-12-01T10:00:09Z", message: { role: "assistant", content: [{ type: "text", text: "Let me fix that." }] } },
    ];
    writeFileSync(path.join(project, "sess-2.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

    const db = new DatabaseSync(path.join(dir, "lati.db"), { readOnly: true });
    // The job's span covers the transcript, so its lines are tagged with it.
    db.close();
    const rw = new DatabaseSync(path.join(dir, "lati.db"));
    rw.prepare("UPDATE jobs SET created_at = '2026-12-01T09:59:59.000Z', updated_at = '2026-12-01T10:01:00.000Z'").run();
    // A side question queued while the measure job ran: it waits, so the transcript stays the measure job's.
    rw.prepare(
      "INSERT INTO jobs (id, chat_id, kind, status, prompt_versions, input, created_at, updated_at) VALUES ('01M8W4DTVQG1CQDVY36XMN9QDB', ?, 'chat', 'done', '{}', '{}', '2026-12-01T10:00:03.000Z', '2026-12-01T10:02:00.000Z')",
    ).run(chat.id);
    rw.prepare("INSERT INTO prompts (id, body, base_hash, created_at, updated_at) VALUES ('grade', 'Grade gently.', 'x', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z')").run();
    rw.close();
    const ro = new DatabaseSync(path.join(dir, "lati.db"), { readOnly: true });
    const report = threadReport(ro, chat.id, { dataDir: dir, claudeDir, maxText: 3000, prompts: true });
    expect(report).toContain("How does data find its way across the internet?");
    expect(report).toMatch(/\[target d0\] Packets \([0-9A-Z]{26}\): All internet data travels in packets\.\n\s+last evidence: checked_wrong @4 \(measure\), [\d-]+ [\d:]+; 1 in all; rests on: Addresses/);
    expect(report).toMatch(/\[draft d1\] Addresses .*\n\s+set aside; no evidence/);
    expect(report).toContain("PLAN parked: Addresses");
    expect(report).toContain('prompts: {"measure":"abc123"}');
    expect(report).toContain("CARD measure 01M8W4DTVQG1CQDVY36XMN9QDA on: Packets (");
    expect(report).toContain("material: | Layer | Unit |");
    expect(report).toContain("JOB measure → failed");
    expect(report).toContain("error: stalled: no reply for 3 minutes");
    expect(report).toContain("Q: How is an email sent?");
    expect(report).toContain("B) As one stream");
    expect(report).toContain("picked: As one stream");
    expect(report).toContain("reasoning: it's one message");
    expect(report).toContain("confidence: 4/5");
    expect(report).toContain("verdict: wrong");
    expect(report).toContain("### Session sess-2 (current)");
    expect(report).toContain('TOOL CALL mcp__lati__ask: {"kind":"measure"}');
    expect(report).toContain("TOOL ERROR (mcp__lati__ask): Choices must differ.");
    expect(report).toContain("TUTOR THINKING:\n    They may confuse packets with streams.");
    expect(report).toContain("(model: claude-opus-5-5)");
    expect(report).toContain('SYSTEM api_error: {"error":{"message":"529 Overloaded"},"retryInMs":2000,"retryAttempt":1,"maxRetries":10}');
    expect(report).toContain("API ERROR: rate_limit");
    expect(report).toMatch(/── job measure [0-9A-Z]{26} \(failed\) ──\n\[2026-12-01 10:00:00\] LATI → TUTOR/);
    expect(report).not.toContain("── job chat");
    expect(report).toContain('WEB TOOL web_search: {"query":"packet switching"}');
    expect(report).toContain("WEB RESULT (web_search): ERROR max_uses_exceeded");
    expect(report).toContain("WEB RESULT (web_fetch): https://example.com/packets\n    Packets carry headers.");
    expect(report).toContain("any cards it asked were taken out of the chat when it stopped");
    expect(report).toContain("finished 2026-12-01 10:01:00 (1m 1s after it was queued)");
    expect(report).toContain("edited tutor prompts on this Mac: grade (2026-12-01 09:00:00) (text below)");
    expect(report).toContain("### Edited prompt: grade\n\nGrade gently.");
    expect(report).toContain("TUTOR:\n    Let me fix that.");
    expect(report).not.toContain("sk-never-print-this");
    expect(() => threadReport(ro, "01M8W4DTVQG1CQDVY36XMN9QDZ", { dataDir: dir, claudeDir: null, maxText: 0 })).toThrow(/No chat/);
  });

  it("lists recent threads with their failed jobs and misses", () => {
    const { app, dir } = setup();
    const { chat } = seed(app);
    app.repo.insertChat("free", "A side chat");
    // A job the app never finished (it stopped mid-run) isn't reported as ended.
    app.repo.insertJob(chat.id, "teach", {}, { type: "continue" });
    const db = new DatabaseSync(path.join(dir, "lati.db"), { readOnly: true });
    const list = listThreads(db);
    expect(list).toMatch(new RegExp(`${chat.id} .*goal:draft .*Understand routing {2}\\(1 failed jobs, 1 misses\\)`));
    expect(list).toContain("A side chat");
    expect(threadReport(db, chat.id, { dataDir: dir, claudeDir: null, maxText: 0 })).toMatch(/JOB teach → running, 0 turns, still running: last update/);
  });
});

describe("deleting chats", () => {
  it("deletes a goal whose first job hasn't started, and nothing brings its runtime back", async () => {
    const { app } = setup();
    const chatId = app.engine.createGoal("Understand routing");
    await app.handle("chats.delete", { chatIds: [chatId] });
    await new Promise((r) => setTimeout(r, 20));
    expect(app.repo.chat(chatId)).toBeNull();
    expect(app.engine["runtimes"].size).toBe(0);
  });

  it("deletes several chats at once, with their goals and tutor folders, and leaves the rest", async () => {
    const { app, dir } = setup();
    const { chat, goal, claim } = seed(app);
    const practice = app.repo.insertChat("practice", "Practice");
    const kept = app.repo.insertChat("free", "Keep me");
    for (const id of [chat.id, practice.id]) mkdirSync(path.join(dir, "sessions", id), { recursive: true });

    await app.handle("chats.delete", { chatIds: [chat.id, practice.id] });
    expect(app.repo.chat(chat.id)).toBeNull();
    expect(app.repo.chat(practice.id)).toBeNull();
    expect(app.repo.goal(goal.id)).toBeNull();
    expect(app.repo.chat(kept.id)).not.toBeNull();
    expect(existsSync(path.join(dir, "sessions", chat.id))).toBe(false);
    // Idle chats leave nothing behind in the engine.
    expect(app.engine["runtimes"].size).toBe(0);
    // What was learned stays in the graph.
    expect(app.repo.claims([claim.id])).toHaveLength(1);
    await expect(app.handle("chats.delete", { chatIds: [chat.id] })).rejects.toThrow(/not found/);
  });
});
