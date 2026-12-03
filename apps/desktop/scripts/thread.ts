// What happened in a chat ("thread"), to work out what went wrong in its learning:
//   pnpm thread list [count]
//       recent chats with their ids, failed jobs and misses
//   pnpm thread <chatId> [--full] [--no-transcript] [--prompts]
//       the goal, plan, every message and card, tutor jobs, plan changes, evidence, and the tutor's Claude Code
//       transcript; --full cuts nothing short, --prompts adds the text of tutor prompts edited in Settings
// Read-only, so it's safe while Lati runs. Data folder: LATI_DATA_DIR, else Lati's usual one on macOS.
// It never reads Lati's settings (where the proxy token lives) or any login files.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultClaudeDir, listThreads, threadReport } from "../src/server/thread-report.ts";

const usage = "usage: pnpm thread list [count]\n       pnpm thread <chatId> [--full] [--no-transcript] [--prompts]";
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const args = process.argv.slice(2);
if (args.includes("-h") || args.includes("--help")) {
  console.log(usage);
  process.exit(0);
}
const flags = args.filter((a) => a.startsWith("-"));
const words = args.filter((a) => !a.startsWith("-"));
const what = words[0];
if (!what) fail(usage);
let limit = 50;
if (what === "list") {
  if (words.length > 2 || flags.length > 0) fail(`"list" takes only a count.\n${usage}`);
  if (words[1] !== undefined) {
    limit = Number(words[1]);
    if (!Number.isInteger(limit) || limit < 1) fail(`The count must be a whole number above 0, not "${words[1]}".`);
  }
} else {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(what!)) fail(`"${what}" isn't a chat ID (26 characters, from "Copy chat ID").\n${usage}`);
  if (words.length > 1) fail(`Unexpected "${words[1]}".\n${usage}`);
  const unknown = flags.filter((f) => !["--full", "--no-transcript", "--prompts"].includes(f));
  if (unknown.length > 0) fail(`Unknown option ${unknown.join(", ")}.\n${usage}`);
}

// As given (resolved, not canonical): the transcript lookup tries this spelling and the real path.
const dataDir = path.resolve(process.env.LATI_DATA_DIR ?? path.join(homedir(), "Library", "Application Support", "Lati", "data"));
const file = path.join(dataDir, "lati.db");
if (!existsSync(file)) fail(`No Lati database at ${file}. Set LATI_DATA_DIR to Lati's data folder.`);

let db: DatabaseSync | null = null;
try {
  db = new DatabaseSync(file, { readOnly: true });
  // Lati may be writing: wait for it rather than fail.
  db.exec("PRAGMA busy_timeout = 5000");
  if (what === "list") console.log(listThreads(db, limit));
  else {
    process.stdout.write(
      threadReport(db, what!, {
        dataDir,
        claudeDir: flags.includes("--no-transcript") ? null : defaultClaudeDir(),
        maxText: flags.includes("--full") ? 0 : 3_000,
        prompts: flags.includes("--prompts"),
      }),
    );
  }
} catch (error) {
  fail(`${error instanceof Error ? error.message : String(error)} (database: ${file})`);
} finally {
  db?.close();
}
