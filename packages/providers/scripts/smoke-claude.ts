// Manual smoke test: node --experimental-transform-types packages/providers/scripts/smoke-claude.ts
// Runs one real turn through the user's Claude Code with one Lati tool.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Stream } from "effect";
import { z } from "zod";
import { ClaudeAdapter } from "../src/claude.ts";

const adapter = new ClaudeAdapter();
const env = { ...process.env };
console.log(await Effect.runPromise(adapter.detect(env)));
let called = false;
const cwd = mkdtempSync(path.join(tmpdir(), "lati-smoke-"));
const turn = adapter.runTurn({
  cwd,
  resumeSessionId: null,
  systemPrompt: "You are a test agent. Follow instructions exactly.",
  prompt: "Call the record_number tool with n=42, then reply with the single word: done.",
  model: process.env.LATI_MODEL ?? "claude-haiku-5-5",
  tools: [
    {
      name: "record_number",
      description: "Record a number.",
      shape: { n: z.number() },
      handler: async (input) => {
        called = (input as { n: number }).n === 42;
        return { text: "recorded" };
      },
    },
  ],
  env,
});
await Effect.runPromise(
  turn.pipe(
    Stream.runForEach((event) => Effect.sync(() => event.type !== "text-delta" && console.log(event))),
    Effect.catch((failure) => Effect.sync(() => console.log("failed:", failure))),
  ),
);
console.log("tool called with 42:", called);
