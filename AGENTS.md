# Notes for coding agents

## Effect

The server's async edges are written with Effect 4 (`effect@4.2.0`, pinned):
- the Claude provider (`packages/providers`);
- the job runner in `apps/desktop/src/server/engine.ts`: workers, turns, watchdogs, and the streaming-text ticker;
- RPC handling;
- shell and provider detection;
- the LearnHarness import: file reading, plus Schema-decoded ledgers in `learning-core`;
- the app's lifecycle: the `Lati` layer, run from a `ManagedRuntime` in `main.ts`.

The goal logic, SQLite access and the rest of `learning-core` stay plain synchronous TypeScript, because they run inside database transactions. The tutor's tool schemas and the RPC inputs stay zod, because the Claude Agent SDK takes zod shapes.

- **Use Effect 4 APIs, never v3.** Read `node_modules/effect/AGENTS.md` and the examples it links under `node_modules/effect/ai-docs/` before writing Effect code. Don't rely on memory or web pages: most of them describe v3.
- **Common v3 slips:**
  - services use `Context.Service<Self, Shape>()("id")`, not `Context.Tag`, `Effect.Service` or `ServiceMap`;
  - errors use `Schema.TaggedError`, raised with `return yield* new MyError(...)`;
  - renames: `catchAll` is `Effect.catch`, `fork` is `Effect.forkChild`, `forkDaemon` is `Effect.forkDetach`, `Stream.async` is `Stream.callback`, `Either` is `Result`.
- **Inside `Effect.gen`:**
  - no `try/catch`, no `throw` for expected errors, and no `Effect.runPromise` (yield the effect instead);
  - bind the class with `Effect.gen({ self: this }, function* () { … })`, not `const self = this` (lint forbids the alias).
- **Interruption replaces AbortControllers.** Stop, moving on and quitting interrupt a turn's fiber. The provider stream's scoped finalizer closes the Claude Code process.

## Git

- **Always commit and push verified changes to `main` on GitHub.** Do not leave completed work uncommitted on a machine; commit cleanly and push to `origin/main` so every machine stays in sync.
- **Never discard work that isn't on `origin/main`.** Before `git reset --hard`, `git clean` or switching a checkout to match GitHub, run `git status` and `git log origin/main..HEAD`. Commit and push whatever they show first, or ask.
