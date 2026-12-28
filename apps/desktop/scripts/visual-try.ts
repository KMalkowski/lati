// Manual trial of the visual check and repair loop against the real Claude Code. It runs in Electron, so the visuals
// are tried in the same hidden window the app uses. Build first (pnpm build), then bundle and run:
//   pnpm --filter @lati/desktop exec esbuild scripts/visual-try.ts --bundle --platform=node --format=esm \
//     --external:electron --external:@anthropic-ai/claude-agent-sdk --outfile=dist/visual-try.mjs \
//     --banner:js="import { createRequire as r } from 'node:module'; const require = r(import.meta.url);"
//   pnpm --filter @lati/desktop exec electron dist/visual-try.mjs check <reply.md…>
//   pnpm --filter @lati/desktop exec electron dist/visual-try.mjs make <outDir> <ideas.tsv> <tutor|quick>
//   pnpm --filter @lati/desktop exec electron dist/visual-try.mjs repair <outDir> <ideas.tsv> <reply.md…>
// check: lists what the check finds in saved replies, with no model call.
// make: writes a visual for each line of ideas.tsv (id, tab, idea) and repairs it once if the check finds anything.
// repair: the same, with a saved reply as the first draft. A file named id.haiku.md goes to the quick model.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { visualFaults, visualFrom } from "@lati/learning-core";
import { type ProviderEvent, claudeProvider } from "@lati/providers";
import { Effect, Stream } from "effect";
import { app } from "electron";
import { loadShellEnv } from "../src/server/shell-env.ts";
import type { Role, TurnRunner } from "../src/server/tutor.ts";
import { type MadeVisual, makeVisual } from "../src/server/visuals.ts";
import { visualChecker } from "../src/visual-check.ts";

const MODELS = { tutor: "claude-sonnet-5-5", quick: "claude-haiku-5-5" } as const;
const [mode, ...args] = process.argv.slice(2);
const webDist = path.join(import.meta.dirname, "..", "..", "web", "dist");

app.setPath("userData", mkdtempSync(path.join(tmpdir(), "lati-visual-try-")));
// Each check opens and closes a window, and Electron quits when the last one closes unless something listens here.
app.on("window-all-closed", () => {});
// Not awaited at the top level: Electron holds "ready" back until this file has finished loading.
void app.whenReady().then(run).catch((error: unknown) => {
  console.error(error);
  app.exit(1);
});

async function run(): Promise<void> {
  app.dock?.hide();
  const check = visualChecker(webDist, path.join(import.meta.dirname, "preload.cjs"));

  const list = (problems: { text: string; fatal: boolean }[]) => problems.map((p) => `    ${p.fatal ? "FATAL" : "untidy"}  ${p.text}`).join("\n");
  const nameOf = (file: string) => path.basename(file, ".md");

  if (mode === "check") {
    for (const file of args) {
      const html = visualFrom(readFileSync(file, "utf8"));
      const started = Date.now();
      const faults = html === null ? [{ text: "no visual in the reply", fatal: true }] : visualFaults(html);
      const problems = html === null || faults.some((p) => p.fatal) ? faults : [...faults, ...(await check(html))];
      console.log(`${nameOf(file)}  ${problems.length ? "" : "clean"}  (${Date.now() - started} ms)${problems.length ? "\n" + list(problems) : ""}`);
    }
    return app.exit(0);
  }

  const [outDir, ideasFile, ...rest] = args;
  if ((mode !== "make" && mode !== "repair") || !outDir || !ideasFile) throw new Error("usage: see the top of visual-try.ts");
  mkdirSync(outDir, { recursive: true });
  const ideas = new Map(readFileSync(ideasFile, "utf8").split("\n").filter((line) => line.includes("\t")).map((line) => line.split("\t") as [string, string]));
  const env = await Effect.runPromise(loadShellEnv(process.env));
  const service = claudeProvider();
  const status = await Effect.runPromise(service.detect(env));
  if (!status.ready) throw new Error(status.message ?? "Claude Code isn't ready.");
  const live: TurnRunner = {
    limits: () => service.limits,
    run: (role, turn) => service.runTurn({ ...turn, model: MODELS[role], env, ...(role === "quick" ? { effort: "low" as const } : {}) }),
  };
  /** Answers the first turn with a saved reply, then hands over to the real model. */
  const after = (saved: string): TurnRunner => {
    let used = false;
    return {
      limits: live.limits,
      run: (role, turn) => {
        if (used) return live.run(role, turn);
        used = true;
        return Stream.fromIterable<ProviderEvent>([{ type: "text", text: saved }, { type: "done" }]);
      },
    };
  };

  const jobs =
    mode === "make"
      ? [...ideas].map(([id, idea]) => ({ name: `${id}.${rest[0] === "quick" ? "haiku" : "sonnet"}`, idea, role: (rest[0] === "quick" ? "quick" : "tutor") as Role, tutor: live }))
      : rest.map((file) => {
          const name = nameOf(file), idea = ideas.get(name.split(".")[0]!);
          if (!idea) throw new Error(`no idea for ${name} in ${ideasFile}`);
          return { name, idea, role: (name.endsWith(".haiku") ? "quick" : "tutor") as Role, tutor: after(readFileSync(file, "utf8")) };
        });

  const outcome = (made: MadeVisual) => {
    const [first, second] = made.drafts;
    if (!second) return "clean first time";
    if (made.html === null) return "DROPPED";
    const kept = made.html === second.html ? second : first!;
    return `${kept === second ? "repaired" : "kept the first draft"}${kept.problems.length ? `, ${kept.problems.length} untidy left` : ""}`;
  };

  const results = await Effect.runPromise(
    Effect.forEach(
      jobs,
      (job) =>
        Effect.gen(function* () {
          const started = Date.now();
          const made = yield* makeVisual({ tutor: job.tutor, cwd: path.join(outDir, "sessions"), check }, { idea: job.idea, role: job.role }).pipe(
            Effect.catch((error) => Effect.succeed({ html: null, drafts: [{ reply: "", html: null, problems: [{ text: `model call failed: ${error.message}`, fatal: true }] }] } satisfies MadeVisual)),
          );
          made.drafts.forEach((draft, i) => writeFileSync(path.join(outDir, `${job.name}.draft${i + 1}.txt`), draft.reply));
          if (made.html !== null) writeFileSync(path.join(outDir, `${job.name}.md`), "```lati-html\n" + made.html + "\n```\n");
          const lines = [`${job.name}: ${outcome(made)}  (${Math.round((Date.now() - started) / 1000)} s)`, ...made.drafts.flatMap((draft, i) => (draft.problems.length ? [`  draft ${i + 1}:`, list(draft.problems)] : []))];
          console.log(lines.join("\n"));
          return { name: job.name, outcome: outcome(made), drafts: made.drafts.map((draft) => draft.problems) };
        }),
      { concurrency: 4 },
    ),
  );
  writeFileSync(path.join(outDir, "report.json"), JSON.stringify(results, null, 2));
  const count = (prefix: string) => results.filter((r) => r.outcome.startsWith(prefix)).length;
  console.log(`\n${results.length} visuals: ${count("clean")} clean first time, ${count("repaired")} repaired, ${count("kept")} kept the first draft, ${count("DROPPED")} dropped`);
  app.exit(0);
}
