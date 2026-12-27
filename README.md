<img src="assets/icon.svg" width="64" height="64" alt="">

# Lati

A macOS and web learning app. Tell it what you want to understand. It finds the ideas your goal rests on, measures which ones you already hold, and teaches the rest one reasoning step at a time. Then it brings them back in spaced practice.

Lati runs on your installed Claude Code or Antigravity. Choose the tutor in Settings. See the [learning design](docs/mvp-spec.md) and [Pine design system](docs/design-system.md).

## Run it

Requires macOS (or Linux for `pnpm web`), Node 24+, and a signed-in Claude Code or Antigravity installation. Packaging for macOS also needs Xcode Command Line Tools (including Swift).

```bash
corepack enable pnpm
pnpm install
pnpm dev         # Vite + Electron with reload
pnpm check       # typecheck, lint, tests
pnpm package:mac # locally signed Lati.app under apps/desktop/release/
```

`pnpm build && pnpm start` runs the production bundle. Data lives in `~/Library/Application Support/Lati/data` (override with `LATI_DATA_DIR`).

### Learn from a phone or another computer (Tailscale pairing)

1. Keep Lati open on an awake Mac with the tutor signed in. Connect the Mac and the other device to the same Tailscale network.
2. On the Mac, open **Settings → Phone & other devices → Turn on device access**. Select **Pair a device**.
3. Scan the QR code or open the displayed HTTPS address and enter the one-time code. Name the browser and tap **Pair this browser**. Each code works once for five minutes.
4. Repeat for other browsers. To use a home-screen web app, add the page to the home screen before pairing, then enter the code in the installed app.

Each paired browser profile has its own threads, notes, practice schedule, graph and tutor sessions under `data/clients/<id>`. The desktop export covers only the desktop workspace. Device access is off by default and uses Tailscale Serve on private HTTPS port 8443. In development run `pnpm build` first and rebuild after web changes.

### Standalone web server (Linux or macOS)

`pnpm web` runs Lati without Electron and serves the UI at `http://127.0.0.1:5740`. Data lives in `~/.local/share/lati/data` (override with `LATI_DATA_DIR`; port with `LATI_WEB_PORT`). Only one Lati can use a data folder at a time.

```bash
LATI_WEB_LAN=1 pnpm web
pnpm web:code                  # one-time sign-in code (10 min)
pnpm web:code --reusable       # reusable code (30 days)
pnpm web:code --sign-out-all   # signs every device out and cancels every code
```

You can also expose it with [Tailscale Serve](https://tailscale.com/kb/1312/serve) (private tailnet) or [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) on port 5741 (never 5740, which trusts localhost):

```bash
sudo tailscale funnel --bg --https=443 http://127.0.0.1:5741
LATI_WEB_PUBLIC_ORIGIN=https://<computer>.<tailnet>.ts.net pnpm web
```

### Learning in short sessions

Today reopens the most recently viewed active goal. Choose another goal or start a review of up to three due ideas. A session defaults to three graded questions (adjustable to one, three, five or ten). Finish at any time to see what went well and what is worth revisiting.

On a new outline, short placement starts checked (at most two multiple-choice questions per milestone, deferring written tests to teaching). Uncheck it for full placement. A first response can appear while the tutor prepares a follow-up; it becomes part of the record only when the step succeeds.

Attach a PDF, picture, Markdown or text file when creating a goal. Text extraction runs locally (including OCR on scans on macOS). Only the reviewed excerpt, up to 16,000 characters from at most 40 PDF pages, is saved with the goal and shared with the tutor.

Library collects earlier lessons, mistakes and worked answers. Save a tutor message or write a personal note under it. Lessons and free chats also support interactive step diagrams, comparisons and numerical plots from structured data.

### Facts to remember

Some things can't be worked out: a symbol, a capital, a date, a word. When a goal needs them from memory, the tutor saves them as facts, each linked to the ideas that use it. A milestone can mix facts with ideas or be facts only.

- Lati asks up to six at a time in the lesson, Practice or Today, and grades them itself. Case, Latin accents and closing punctuation are forgiven unless the set is marked exact.
- A miss shows the answer and comes back once in the same round, then the next day. Each fact has its own review dates (1, 3, 7, 21 and 60 days), and each direction of a two-way fact has its own too.
- Only an unaided first answer counts. Being shown a new fact, a retry, or an answer within four hours of seeing it doesn't. An answer given after the tutor has written since the question came up counts as an attempt, never as a success.
- With multiple choice only, facts are asked with options and counted as recognized, apart from recalled.
- Forgetting a fact never changes what Lati knows about your understanding of an idea.
- A facts-only milestone is reached once the latest counted answer to every fact is right. Until then it doesn't hold up later milestones. A facts-only goal has no final task.
- Think a miss was right? **My answer should count** sets it aside until the tutor has decided.

### Missing background

Lessons open in a single reading column. Use the sidebar button to switch goals, **Plan** to see milestones, and **Question ↓** to jump to the answer. **Ask** opens a quick question without losing your draft.

Choose **Need help? → I'm missing some background** on a question, or **Work on this in the lesson** from Ask. During lessons the tutor can check a suspected prerequisite with an ungraded question and add a foundation (up to two additions per attempt, two layers deep), returning to the original lesson once it holds.

In **Plan**, **Focus** shows the current idea, its prerequisites and what it leads to; **List** groups ideas by status; **Full map** shows how milestones connect.

### Looking into a thread

Every chat's "···" menu has **Copy chat ID**. With that ID:

```bash
pnpm thread list            # recent chats: id, stage, messages, failed jobs, misses
pnpm thread <chatId>        # goal, plan, messages, cards, jobs, evidence, and tutor transcript
pnpm thread <chatId> --full # nothing cut short; --prompts adds edited tutor prompts
```

It opens the database read-only, so it's safe while Lati runs, and never reads Lati's settings.

## How it fits together

```
apps/desktop      Electron main process + the local server
  src/server/
    app, handlers       opens the data folder; typed RPC handler map
    engine              learner actions and tutor tools: outlines, milestones, teaching, grading
    goal-snapshot,      a goal read once: progress, each milestone's ideas, how things stood at a moment,
      teach-step          and the next teaching step, as pure functions
    runner, transcript  runs each chat's jobs one at a time: queue, turns, limits, stop, commit or discard
    asides              quick questions about a card
    recall, fact-store  rounds of facts asked and graded without the tutor; their sets, links, answers and reviews
    tutor, connection   the agent behind the tutor: which one, model, sign-in, account or proxy
    study, devices,     Today sessions, Library notes, and Tailscale pairing
      remote
    repo, db            SQLite (node:sqlite)
apps/web          Renderer: Vite + React + TanStack Router + Tailwind (Pine design system)
packages/contracts      Shared types and the IPC surface (zod-validated in main)
packages/learning-core  Pure learning rules: known/plan/outline, measure search, recheck ladder,
                        scheduler, tutor prompts, tool schemas, job texts, LearnHarness parser
packages/providers      Provider interface, with two adapters: Claude Code (Agent SDK) and Antigravity (ACP)
```

**Code steers, the agent fills in.** The engine holds each goal's stage (shaping its outline, then for each milestone draft, measure and teach, until done; Practice is its own session) and gives the tutor one job at a time. The tutor writes only through Lati's MCP tools: `search_claims`, `get_claim`, `set_outline`, `add_draft_tree`, `add_facts`, `ask`, `grade`, `settle_recall`, `propose_premise`, `change_plan` and `set_study_preferences`. Every call is schema-checked. A job's graph writes stay pending until it finishes, then commit in one transaction. If the job fails or is cancelled, they are discarded.

**Claude Code integration.** This follows T3 Code's approach: the Agent SDK drives the user's installed `claude` binary.
- Lati's prompt replaces the system prompt.
- Each chat runs in its own empty folder.
- Desktop tutor chats use Claude Code's full toolset and normal settings, hooks and MCP servers. Claude can read, change or delete files and run commands without asking. Only use trusted material.
- Paired browsers get web and Lati tools only. Quick answers have no tools. Neither loads personal Claude settings or external MCP servers.
- Stalls (3 minutes without events) and long retry loops (10 minutes) are stopped.
- A lost session is resumed in a fresh one with a recap.

**Connection.** Settings → Tutor provider → Connection offers three modes: *Claude account*, *Proxy* (for example CLIProxyAPI) and *Automatic* (the account if it's signed in, otherwise the proxy).
- Lati strips any key or endpoint inherited from the shell, and refuses key-based turns unless the user chose a proxy.
- Electron `safeStorage` uses the macOS Keychain to encrypt the token in SQLite (on Linux, a local key file in `~/.config/lati/secret.key`). Saved tokens stay out of the renderer and exports, and only ever go to the address they were saved with.
- **Save and check** tests the replacement before writing it. **Test connection** checks the saved proxy even in Automatic mode.
- On macOS, `pnpm package:mac` requires a consistent Apple Development or Developer ID Application identity (override with `LATI_SIGN_IDENTITY`).

**Prompts.** These are Lati's own words, built on the teaching method of [LearnHarness](https://github.com/amosblomqvist/learnharness) (AGPL; ideas only, no copied text). They are reviewed by a council of models and editable in Settings → Prompts.

**Goals.** Every goal starts with an outline of milestones in order and a final task that needs them together. Shape the outline in chat, untick what you don't want, and start. Milestones are learned one at a time, idea by idea, premises first. You can add, drop or switch milestones in the Plan tab or by asking in chat.

**Practice** needs a knowledge graph, not a goal: a round of due facts, then due reviews, then this session's retests, then ideas from the graph not practiced yet. Problems offer a hint ladder ("Hint") and a way out ("Show solution", which counts as a miss).

**Knowledge map.** Each learning path is an island. Inside an island, claims grow outward as a radial skill tree, with foundations by the core and claims built on them on rings further out. The layout (`apps/web/src/lib/islands.ts`) is pure and deterministic, and is tested. Solid lines are reasoning. Dashed lines lead to square nodes: the facts an idea uses. A set of more than four facts is one node that opens to a searchable list.
