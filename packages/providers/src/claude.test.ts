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
});
