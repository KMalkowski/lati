// Manual end-to-end run against the real Claude Code, without Electron:
//   node apps/desktop/scripts/live-run.ts <dataDir> "<goal>" [answers…]
// Starts a goal, then answers each open card in turn with the given answers
// ("text|confidence|reasoning"). Prints the transcript as it goes.
import { claudeProvider } from "@lati/providers";
import { Effect } from "effect";
import { LatiApp } from "../src/server/app.ts";
import { loadShellEnv } from "../src/server/shell-env.ts";

const [dataDir, goal, ...answers] = process.argv.slice(2);
if (!dataDir || !goal) throw new Error("usage: live-run.ts <dataDir> <goal> [answers…]");
const env = await Effect.runPromise(loadShellEnv(process.env));
const app = new LatiApp(dataDir, claudeProvider(), Promise.resolve(env), { homeDir: env.HOME ?? "", pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
app.start();

const idle = async (chatId: string) => {
  while (app.engine.jobState(chatId) || app.engine.queued(chatId) > 0) await new Promise((r) => setTimeout(r, 250));
};
const print = (chatId: string, from: number) => {
  const msgs = app.repo.messages(chatId);
  for (const m of msgs.slice(from)) {
    for (const p of m.parts) {
      if (p.type === "text") console.log(`\n[${m.role}] ${p.text}`);
      if (p.type === "notice") console.log(`\n[notice:${p.tone}] ${p.text}`);
      if (p.type === "card") console.log(`\n[card:${p.card.kind}] ${p.card.question}${p.card.choices ? `\n  choices: ${p.card.choices.join(" | ")}` : ""}${p.card.verdict ? `\n  verdict: ${p.card.verdict}` : ""}`);
    }
  }
  return msgs.length;
};

// Pass "chat:<id>" instead of a goal to continue an existing chat.
const chatId = goal.startsWith("chat:") ? goal.slice(5) : app.engine.createGoal(goal);
await idle(chatId);
let seen = goal.startsWith("chat:") ? app.repo.messages(chatId).length : print(chatId, 0);
for (const a of answers) {
  if (a === "start") {
    const goalId = app.repo.chat(chatId)!.goalId!;
    console.log("\n>>> start teaching");
    app.engine.startTeaching(goalId, null);
    await idle(chatId);
    seen = print(chatId, seen);
    continue;
  }
  const open = app.repo.openCard(chatId);
  if (!open) break;
  const [text = "", confidence = "3", reasoning = ""] = a.split("|");
  const choice = open.choices ? (open.choices.find((c) => c.toLowerCase().includes(text.toLowerCase())) ?? open.choices[0]!) : null;
  console.log(`\n>>> answering ${open.kind}: ${choice ?? text} (${confidence})`);
  app.engine.answerCard(chatId, open.id, { text: open.choices ? "" : text, choice, confidence: Number(confidence), reasoning, dontKnow: false });
  await idle(chatId);
  seen = print(chatId, seen);
}
const g = app.goal(app.repo.chat(chatId)!.goalId!)!;
console.log(`\nstage: ${g.goal.stage}; plan:`, g.plan.map((p) => `${p.claim.name}=${p.status}${p.needed ? "" : "(skip)"}`).join(", "));
