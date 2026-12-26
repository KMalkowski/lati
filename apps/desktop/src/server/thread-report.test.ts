import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProviderService } from "@lati/providers";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { listThreads, threadReport } from "./thread-report.ts";
import { LIMITS, addAnswer, openApp, seedTree, tempDir } from "./test-support.ts";

const noTurns: ProviderService = {
  limits: LIMITS,
  detect: () => Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, ready: true, message: null }),
  runTurn: () => {
    throw new Error("no turns in these tests");
  },
};

/** A goal with one answered measure card, a failed job, an idea set aside, and the evidence the answer left. */
function setup() {
  const dir = tempDir();
  const app = openApp(noTurns, { dir });
  const { repo } = app;
  const { chatId, goalId, ids } = seedTree(repo, {
    at: "measure",
    title: "How does data find its way across the internet?",
    milestones: ["Routing"],
    ideas: { Packets: ["Routing"], Addresses: ["Packets"] },
  });
  repo.renameChat(chatId, "Understand routing");
  repo.logGoalChange(goalId, ids.Addresses!, "parked", null);
  const job = repo.insertJob(chatId, "measure", { measure: "abc123" }, { type: "continue" });
  repo.updateJob(job, { status: "failed", error: "stalled: no reply for 3 minutes" });
  repo.insertMessage(chatId, "tutor", [
    {
      type: "card",
      card: {
        id: "01M8W4DTVQG1CQDVY36XMN9QDA",
        kind: "measure",
        claimIds: [ids.Packets!],
        question: "How is an email sent?",
        choices: ["In packets", "As one stream"],
        answer: { text: "", choice: "As one stream", confidence: 4, reasoning: "it's one message", dontKnow: false },
        verdict: "wrong",
        feedback: "It's split into packets.",
        modelSolution: "In packets",
        material: "| Layer | Unit |\n|---|---|\n| IP | packet |",
        targetId: ids.Routing!,
      },
    },
  ]);
  addAnswer(repo, goalId, ids.Packets!, "measure", "wrong");
  repo.setProviderSession(chatId, "sess-2");
  return { app, dir, chatId };
}

describe("thread report", () => {
  it("tells the whole thread: goal, plan, cards with answers, jobs, evidence and the tutor's transcript", () => {
    const { app, dir, chatId } = setup();
    app.repo.insertMessage(chatId, "tutor", [{ type: "outline", revision: 1, outline: { ...app.repo.goal(app.repo.chat(chatId)!.goalId!)!.outline!, reading: "You want the basics." } }, { type: "milestone", event: "stuck", key: "Routing" }]);
    app.repo.saveSetting("claudeProxyToken", "sk-never-print-this");
    const claudeDir = path.join(dir, "claude");
    const project = path.join(claudeDir, "projects", path.join(dir, "sessions", chatId).replace(/[^a-zA-Z0-9]/g, "-"));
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

    const rw = new DatabaseSync(path.join(dir, "lati.db"));
    // The job's span covers the transcript, so the transcript is tagged with it.
    rw.prepare("UPDATE jobs SET created_at = '2026-12-01T09:59:59.000Z', updated_at = '2026-12-01T10:01:00.000Z'").run();
    // A side question queued while the measure job ran: it waits, so the transcript stays the measure job's.
    rw.prepare(
      "INSERT INTO jobs (id, chat_id, kind, status, prompt_versions, input, created_at, updated_at) VALUES ('01M8W4DTVQG1CQDVY36XMN9QDB', ?, 'chat', 'done', '{}', '{}', '2026-12-01T10:00:03.000Z', '2026-12-01T10:02:00.000Z')",
    ).run(chatId);
    rw.prepare("INSERT INTO prompts (id, body, base_hash, created_at, updated_at) VALUES ('grade', 'Grade gently.', 'x', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z')").run();
    rw.close();
    const ro = new DatabaseSync(path.join(dir, "lati.db"), { readOnly: true });
    const report = threadReport(ro, chatId, { dataDir: dir, claudeDir, maxText: 3000, prompts: true });
    expect(report).toContain("  - Routing: Routing: asking where they are");
    expect(report).toContain("(outline) How does data find its way across the internet?: Routing\n    You want the basics.");
    expect(report).toContain("(milestone Routing stuck)");
    expect(report).toContain("How does data find its way across the internet?");
    expect(report).toMatch(/\[draft d1\] Packets \([0-9A-Z]{26}\): Packets holds here\.\n\s+last evidence: checked_wrong @5 \(measure\), [\d-]+ [\d:]+; 1 in all; rests on: Addresses/);
    expect(report).toMatch(/\[draft d2\] Addresses .*\n\s+set aside; no evidence/);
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
    ro.close();
  });

  it("lists recent threads with their failed jobs and misses", () => {
    const { app, dir, chatId } = setup();
    app.repo.insertChat("free", "A side chat");
    app.repo.insertJob(chatId, "teach", {}, { type: "continue" });
    const db = new DatabaseSync(path.join(dir, "lati.db"), { readOnly: true });
    const list = listThreads(db);
    expect(list).toMatch(new RegExp(`${chatId} .*goal:teach .*Understand routing {2}\\(1 failed jobs, 1 misses\\)`));
    expect(list).toContain("A side chat");
    expect(threadReport(db, chatId, { dataDir: dir, claudeDir: null, maxText: 0 })).toMatch(/JOB teach → running, 0 turns, still running: last update/);
    db.close();
  });
});
