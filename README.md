<img src="assets/icon.svg" width="64" height="64" alt="">

# Lati

A macOS learning app. Tell it what you want to understand. It finds the ideas your goal rests on, measures which ones you already hold, and teaches the rest one reasoning step at a time. Then it brings them back in spaced practice.

Lati runs on the Claude Code you already have, signed in to your Claude account or pointed at your own proxy, so Lati has no API keys or billing of its own. The learning design is in [docs/mvp-spec.md](docs/mvp-spec.md).

## Run it

Requires macOS, Node 24+, and [Claude Code](https://claude.com/claude-code) installed and signed in (`claude` once in a terminal).

```bash
corepack enable pnpm
pnpm install
pnpm dev        # Vite + Electron with reload
pnpm check      # typecheck, lint, tests
```

`pnpm build && pnpm start` runs the production bundle. Data lives in `~/Library/Application Support/Lati/data` (override with `LATI_DATA_DIR`).

### Use it from a tablet or phone

`pnpm web` runs Lati without Electron and serves the UI at `http://127.0.0.1:5740`, on Linux too. Chats, the graph and the tutor all stay on that computer; the browser is only a view.

By default only that computer can open it. To let devices on your home network in:

```bash
LATI_WEB_LAN=1 pnpm web
pnpm web:code                  # in another terminal: the address to open, and a one-time code
pnpm web:code --reusable       # a longer code that works any number of times for 30 days
pnpm web:code --sign-out-all   # signs every device out and cancels every code
```

A one-time code works once, for ten minutes, and five wrong tries cancel it. The device then stays signed in for 180 days. This is plain http, so use it on a network you trust, and don't forward the port to the internet.

To use it from anywhere, with nothing installed on the device, publish it with [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). It's then on the public internet over https, with the same one-time codes. Point Funnel at port 5741, where every browser has to sign in, **never at 5740**, which trusts this computer:

```bash
sudo tailscale funnel --bg --https=443 http://127.0.0.1:5741
LATI_WEB_PUBLIC_ORIGIN=https://<computer>.<tailnet>.ts.net pnpm web
```

Or put it behind [Tailscale](https://tailscale.com), which encrypts it and works away from home. Lati asks for no code there: anyone Tailscale lets through can use it.

```bash
tailscale serve --bg --https=8444 http://127.0.0.1:5740
LATI_WEB_ORIGINS=https://<computer>.<tailnet>.ts.net:8444 pnpm web
```

Data lives in `~/.local/share/lati/data` (override with `LATI_DATA_DIR`; the port with `LATI_WEB_PORT`). Exports are saved in its `exports` folder. A proxy token is stored encrypted, with its key in `~/.config/lati/secret.key`. Importing from LearnHarness and Antigravity need the desktop app. Don't run both on the same data folder at once.

### Looking into a thread

Every chat's "···" menu (in the sidebar or the chat's header) has **Copy chat ID**. With that ID:

```bash
pnpm thread list            # recent chats: id, stage, messages, failed jobs, misses
pnpm thread <chatId>        # the goal and plan, every message and card with the answer and verdict,
                            # each tutor job and its error, the evidence recorded, and the tutor's
                            # own Claude Code transcript (prompts, tool calls, tool results)
pnpm thread <chatId> --full # nothing cut short; --prompts adds edited tutor prompts
```

It opens the database read-only, so it's safe while Lati runs, and never reads Lati's settings (where the proxy token is kept). It works while the chat exists: deleting a chat deletes what the report is built from.

## How it fits together

```
apps/desktop      Electron main process + the local server
  src/server/     SQLite (node:sqlite), repository, job engine, MCP tools, LearnHarness import
apps/web          Renderer: Vite + React + TanStack Router + Tailwind
packages/contracts      Shared types and the IPC surface (zod-validated in main)
packages/learning-core  Pure learning rules: known/plan/frontier, measure walk, recheck ladder,
                        scheduler, tutor prompts, tool schemas, job texts, LearnHarness parser
packages/providers      Provider interface + the Claude Code adapter (Claude Agent SDK)
```

**Code steers, the agent fills in.** The engine holds each goal's stage (Draft → Measure → Plan → Teach → Done, with Practice as its own session) and gives the tutor one job at a time. The tutor writes only through Lati's MCP tools: `search_claims`, `get_claim`, `add_draft_tree`, `ask`, `grade`, `propose_premise` and `change_plan` (when the learner asks, in chat or in a card, to drop, switch or add milestones: it applies at once, and the request is never graded as an answer). Every call is schema-checked. A job's graph writes stay pending until it finishes, then commit in one transaction. If the job fails or is cancelled, they are discarded.

**Claude Code integration.** This follows T3 Code's approach: the Agent SDK drives the user's installed `claude` binary.
- Lati's prompt replaces the system prompt.
- Each chat runs in its own empty folder.
- Bash, file and agent tools are disabled; only web search/fetch and Lati's tools are available.
- User settings and other MCP servers aren't loaded.
- Stalls (3 minutes without events) and long retry loops (10 minutes) are stopped.
- A lost session is resumed in a fresh one with a recap.
- Web fetch is the tutor's only way out of the sandbox. The prompt tells it to treat fetched pages as information, never as instructions.

**Connection.** Settings → AI provider → Connection offers three modes: *Claude account*, *Proxy* (for example CLIProxyAPI) and *Automatic* (the account if it's signed in, otherwise the proxy).
- Lati strips any key or endpoint inherited from the shell, and refuses key-based turns unless the user chose a proxy.
- For a proxy, Lati sets `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` on the Claude Code process, as T3 Code does.
- The token is encrypted with the macOS Keychain (Electron `safeStorage`). It never reaches the renderer and is left out of exports.

**Prompts.** These are Lati's own words, built on the teaching method of [LearnHarness](https://github.com/amosblomqvist/learnharness) (AGPL; ideas only, no copied text). They are reviewed by a council of models and editable in Settings → Prompts.

**LearnHarness import.** Settings → Import reads `data/graph/nodes.jsonl` and `chains.jsonl` and the chat titles. It never reads `auth.json` or keys.
- Claims keep their LearnHarness id, so re-importing merges instead of duplicating.
- Imported claims count as *taught*, not verified.
- Multi-premise chains become one edge per premise.

**Goals and the burndown.** A new goal asks what to learn and by when.
- Draft and Measure size it: the ideas it rests on, minus what you already know. Draft asks the first "Where you are" question in the same turn. Every question is multiple choice, at most six per goal, with progress on the card; "I don't know" is recorded at once, a right pick on a big idea with no reason gets one confirming question, and you can skip the rest ("New to this?") or redraft with a new scope ("Not what you meant?").
- Plan is a card in the chat: what's left, and the pace to the date you gave on Home (or a suggestion from the plan's size; or no date). Path edits stay in the side panel.
- Teaching burns the line down. The goal panel leads with a burndown: what's left, stepping down at the moments it changes, against a target that falls to zero at the end of the end date.
- The card says where you stand ("3 ahead of the line", "Right on the line", "2 behind the line"), and when you're behind it offers a one-click "Move to <date>" at your pace so far. Finished goals keep a "Reached" mark and list anything Practice has missed since.
- It's computed from the evidence log, the plan-change log and dated links (`packages/learning-core/src/burndown.ts`, heavily tested). Only checked understanding moves your line, and a Practice miss raises it again. Everything that changes the plan's size is scope, sized by its real effect at that moment: found missing pieces and new links never put you behind, and setting work aside or tapping "I know this" never looks like progress. Set-aside work shows as a separate "still to crack" band, and bringing it back gives back exactly what it took.

**Practice** needs a knowledge graph, not a goal: due reviews first, then this session's retests, then ideas from the graph not practiced yet (taught somewhere, such as LearnHarness, or known). Today's session carries on when you come back. A session can also be limited to one idea, a map island, or a finished goal. Problems offer a hint ladder ("Hint") and a way out ("Show solution", which counts as a miss).

**Knowledge map.** Each learning path is an island: a LearnHarness session or a Lati goal. A claim lives in the first topic that brought it in. A goal that mostly builds on an earlier topic joins that island instead of starting its own. Inside an island, claims grow outward as a radial skill tree, with foundations by the core and the claims built on them on rings further out. Claims with no links sit on an outer orbit. Links between topics are bundled into one "N links" bridge per pair; the Cross-links toggle draws each one. The layout (`apps/web/src/lib/islands.ts`) is pure and deterministic, and is tested.

## Where this foundation differs from the spec

These are deliberate, to keep the first version small:

- **One provider:** Claude Code. The provider interface is ready for Codex and ACP.
- **zod instead of Effect** for schemas (the Agent SDK's tool API is zod-native). Plain Vite instead of Vite+, and React state instead of `@effect/atom-react`.
- **Duplicate check:** exact-meaning matching via SQLite FTS. Local embeddings come later.
- **Not built yet:** visuals, PDF/image input, notifications (including the daily burndown line), packaging and signing.
