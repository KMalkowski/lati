import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Exit, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { ClaudeAdapter } from "./claude.ts";

describe("Claude adapter", () => {
  it("launches nothing for a step stopped while Claude Code was being looked up", async () => {
    // A stand-in `claude` on PATH: found, but never run (if it ran, it would leave a marker, written with a shell builtin
    // since PATH holds only this folder).
    const dir = mkdtempSync(path.join(tmpdir(), "lati-claude-"));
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
    // translate is private: this checks the SDK message shapes it reads.
    const translate = (message: unknown) => (new ClaudeAdapter() as unknown as { translate: (m: unknown, viaProxy: boolean) => unknown[] }).translate(message, false);
    const toolResult = { type: "tool_result", tool_use_id: "t1", content: "Card shown. End your turn now; write nothing more." };
    expect(translate({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [toolResult] } })).toEqual([{ type: "activity", label: "Thinking" }]);
    // A subagent's results, and plain user text, change nothing.
    expect(translate({ type: "user", parent_tool_use_id: "t0", message: { role: "user", content: [toolResult] } })).toEqual([]);
    expect(translate({ type: "user", parent_tool_use_id: null, message: { role: "user", content: "Hello" } })).toEqual([]);
  });
});
