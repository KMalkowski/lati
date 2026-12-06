// Manual smoke test of a quick-question turn ("Ask" on a card): node --experimental-transform-types packages/providers/scripts/smoke-quick.ts
// The quick model at low reasoning, no tools and no web, as the engine runs it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Stream } from "effect";
import { ClaudeAdapter } from "../src/claude.ts";

const adapter = new ClaudeAdapter();
const started = Date.now();
let text = "";
const turn = adapter.runTurn({
  cwd: mkdtempSync(path.join(tmpdir(), "lati-quick-")),
  resumeSessionId: null,
  systemPrompt: "You answer a learner's quick question about one card in their lesson. Answer in a few plain sentences.",
  prompt: "The card (check): \"Which property stops someone swapping a downloaded file without the checksum changing?\"\nThe card is open: don't answer it.\n\nTheir question:\nWhat does 'checksum' mean here?",
  model: process.env.LATI_MODEL ?? "claude-haiku-5-5",
  effort: "low",
  noWeb: true,
  tools: [],
  env: { ...process.env },
});
await Effect.runPromise(
  turn.pipe(
    Stream.runForEach((event) => Effect.sync(() => {
      if (event.type === "text") text += event.text;
    })),
    Effect.catch((failure) => Effect.sync(() => console.log("failed:", failure))),
  ),
);
console.log(`answer (${((Date.now() - started) / 1000).toFixed(1)}s):\n${text}`);
