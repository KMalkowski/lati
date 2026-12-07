// Manual trial of the outline turn against the real Claude Code, without Electron:
//   node apps/desktop/scripts/outline-try.ts <dataDir> "<goal>" [replies…]
// Writes the goal's first outline, then sends each reply as a chat message while shaping. Prints each outline and the
// tutor's words with it.
import { claudeProvider } from "@lati/providers";
import { Effect } from "effect";
import { LatiApp } from "../src/server/app.ts";
import { loadShellEnv } from "../src/server/shell-env.ts";

const [dataDir, goal, ...replies] = process.argv.slice(2);
if (!dataDir || !goal) throw new Error("usage: outline-try.ts <dataDir> <goal> [replies…]");
const env = await Effect.runPromise(loadShellEnv(process.env));
const app = new LatiApp(dataDir, claudeProvider(), Promise.resolve(env), { homeDir: env.HOME ?? "", pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
app.start();

const idle = async (chatId: string) => {
  while (app.engine.jobState(chatId) || app.engine.queued(chatId) > 0) await new Promise((r) => setTimeout(r, 250));
};
let seen = 0;
const print = (chatId: string) => {
  const msgs = app.repo.messages(chatId);
  for (const m of msgs.slice(seen)) {
    for (const p of m.parts) {
      if (p.type === "text") console.log(`\n[${m.role}] ${p.text}`);
      if (p.type === "notice") console.log(`\n[notice:${p.tone}] ${p.text}`);
      if (p.type === "outline") {
        const o = p.outline;
        console.log(`\n[outline r${p.revision}] ${o.subject}${o.capstone ? `\n  in the end: ${o.capstone.canDo}` : ""}`);
        for (const m2 of o.milestones) console.log(`  - ${m2.name}${m2.after.length ? `  (after ${m2.after.join(", ")})` : ""}`);
        console.log(`  reading: ${o.reading ?? "(none)"}\n  question: ${o.question ?? "(none)"}\n  replies: ${(o.replies ?? []).join(" | ") || "(none)"}`);
      }
    }
  }
  seen = msgs.length;
};

const started = Date.now();
const chatId = app.engine.createGoal(goal);
await idle(chatId);
print(chatId);
console.log(`\n(${Math.round((Date.now() - started) / 1000)} s)`);
for (const raw of replies) {
  const t = Date.now();
  // "reply:2" taps the second answer the current outline offers.
  const tap = /^reply:(\d)$/.exec(raw);
  const offered = app.goal(app.repo.chat(chatId)!.goalId!)?.goal.outline?.replies ?? [];
  const r = tap ? (offered[Number(tap[1]) - 1] ?? offered[0] ?? "Something else") : raw;
  console.log(`\n>>> ${r}${tap ? " (tapped)" : ""}`);
  app.engine.send(chatId, r);
  await idle(chatId);
  print(chatId);
  console.log(`\n(${Math.round((Date.now() - t) / 1000)} s)`);
}
process.exit(0);
