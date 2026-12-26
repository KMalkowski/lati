import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Exit, Stream } from "effect";
import { describe, expect, it, onTestFinished } from "vitest";
import { ClaudeAdapter, claudePermissions } from "./claude.ts";

describe("Claude adapter", () => {
  it("uses the full Claude Code toolset only for host tutor turns", () => {
    expect(claudePermissions({ desktopAccess: true })).toEqual({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    });
    expect(claudePermissions({})).toMatchObject({ permissionMode: "dontAsk", tools: ["WebSearch", "WebFetch"] });
    expect(claudePermissions({ desktopAccess: true, noWeb: true })).toMatchObject({ permissionMode: "dontAsk", tools: [] });
  });

  it("launches nothing for a step stopped while Claude Code was being looked up", async () => {
    // Written with a shell builtin, since PATH holds only this folder.
    const dir = mkdtempSync(path.join(tmpdir(), "lati-claude-"));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const marker = path.join(dir, "ran");
    writeFileSync(path.join(dir, "claude"), `#!/bin/sh\necho ran > "${marker}"\n`);
    chmodSync(path.join(dir, "claude"), 0o755);
    const turn = new ClaudeAdapter().runTurn({
      cwd: dir,
      resumeSessionId: null,
      systemPrompt: "",
      prompt: "",
      model: "",
      tools: [],
      env: { PATH: dir },
      shouldStart: () => false,
    });
    const exit = await Effect.runPromiseExit(Stream.runDrain(turn));
    expect(Exit.hasInterrupts(exit)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(existsSync(marker)).toBe(false);
  });

  it("says Claude is thinking again once a tool's result goes back, not still on the tool", () => {
    const translate = (message: unknown) => (new ClaudeAdapter() as unknown as { translate: (m: unknown, viaProxy: boolean) => unknown[] }).translate(message, false);
    const toolResult = { type: "tool_result", tool_use_id: "t1", content: "Card shown. End your turn now; write nothing more." };
    expect(translate({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [toolResult] } })).toEqual([{ type: "activity", label: "Thinking" }]);
    expect(translate({ type: "user", parent_tool_use_id: "t0", message: { role: "user", content: [toolResult] } })).toEqual([]);
    expect(translate({ type: "user", parent_tool_use_id: null, message: { role: "user", content: "Hello" } })).toEqual([]);
  });
});
