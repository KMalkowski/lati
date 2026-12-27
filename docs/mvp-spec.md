# Lati: MVP spec (desktop)

**Name:** Lati, said "LAH-tee". It stands for "Learn A Thing, Idiot", a hidden joke for the About screen that is never shown up front, since the target users already feel bad about learning.
- Checked 2026-11-28: no learning app or AI tutor is called Lati.
- Taken: lati.com, lati.app, lati.ai.
- Free: getlati.app, heylati.com, trylati.com, latiapp.com, learnwithlati.com.
- There's a small pickup-sports app called "Lati" in Melbourne (getlati.com).
- Not yet done: trademark check and domain purchase.

**History:**

- 2026-11-27: grilling session, then 7 council review rounds.
- Same day: pivoted to a macOS desktop MVP in the style of T3 Code. The learning design from those reviews is kept. Cloud, credits and App Store parts move to "Later".
- 2026-11-28: named Lati. The old working name "Learning Harness" clashed with LearnHarness and with "The Learning Harness" (learningharness.org), an existing macOS AI tutor. Added the goal burndown chart.

## Product

A learning app that takes the learning loop of [LearnHarness](https://github.com/amosblomqvist/learnharness) and rebuilds it with the engineering style of [T3 Code](https://github.com/pingdotgg/t3code).

- **LearnHarness is AGPL.** We take ideas only and copy no code or prompts. Agents may read its source to see how it implements something, then write our own version.
- **T3 Code is MIT.** Its code can be reused with the notice kept, but none of its branding. Its provider adapters are the main thing to learn from.

**MVP:** a macOS desktop app (Electron) that uses the AI subscriptions people already pay for. There are no API keys and no billing on our side.

**Next:** an iOS app for learning on the go. Every MVP decision must keep that path open (see "Bridges to mobile").

**License:** open source under MIT, in a public GitHub repo (decided 2026-11-28).
- LearnHarness is AGPL. We take only its ideas, not its code, so its license doesn't bind us.

## Who it's for

**First user: self-directed adults** who learn for work or curiosity, with no teacher or syllabus.

- They get stuck on a topic because they skipped or half-learned something earlier.
- Passive learning (reading books, watching courses) doesn't work for them. Often this is because of focus (e.g. ADHD) or because it isn't hands-on enough.

**The job:** find the missing pieces under the thing they want to understand, fill them in, then climb back up.

Students stuck on a course come next.

**First testers:** the developer, their partner and a few friends. All are active LearnHarness users on Mac.

**Test target:**

- At least 4 of 6 testers come back for day-3 practice.
- Each tester finishes at least one goal they had been stuck on.

## AI providers

The user installs each official CLI and signs in to it themselves. We never handle their login or tokens. That's what keeps us within each provider's terms, as with T3 Code.

| Provider | How we connect (like T3 Code) | Terms status |
|---|---|---|
| **Codex** (ChatGPT plan) | `codex app-server` | OK. OpenAI requires plan calls to run on the user's own machine, and they do. |
| **Claude Code** (Claude plan) | Claude Agent SDK, which runs the user's installed `claude` | Allowed, and it uses the normal plan limits. A separate Agent SDK credit was announced for 2026-06-15, but Anthropic paused it that day: "third-party app usage still draw from your subscription limits". Anthropic says it will give notice before any change. |
| **Antigravity** (Gemini API key) | The official `agy acp` over ACP, using API key auth | OK. A Gemini API key is Google's supported path for third-party agents. See below. |

### Antigravity uses an API key, not the Google AI plan

Google forbids using a consumer Google AI plan through a harness that injects instructions, tools or automated loops, and that's what we do. For third-party agents, Google's supported path is a Gemini API key.

- **How it runs:** we run the official `agy acp` (CLI 1.5.0+) with ACP auth method `gemini-api-key`, and pass `GEMINI_API_KEY` in the agent's environment. We never use `oauth-personal`.
- **Getting the key:** the user creates it in Google AI Studio and pastes it into Settings. We store it in the macOS Keychain (Electron `safeStorage`) and only pass it to the `agy` process.
- **Cost:** pay per token through the user's AI Studio billing. Onboarding says so.
- **Running it:** `agy acp` stays running as a long-lived process. We never spawn one-shot `agy -p`.
- **Tools:** our tools still go through ACP `mcpServers`, as T3 Code does.

### Sandboxing the agents

These are coding agents with file and shell access, so each one is boxed in:

- **Working folder:** each session runs in its own empty folder in the app's data directory.
- **Read-only:** Codex uses sandbox `read-only` with approvals `never`. Claude Code runs with Bash, Edit and Write disallowed. Antigravity gets the same through its permission settings.
- **Allowed tools:** only our MCP tools, plus each agent's own web search and web fetch.
- **Our local MCP server** serves the graph tools, PDF page reading and visuals, using the same pattern as T3 Code's orchestrator MCP server.

## Words we use

- **Goal:** what the user wants to understand, in their own words. It points at one or more **target claims**.
- **Claim:** one node in the graph, a single idea in plain words.
- **Known:** a claim's latest evidence is `checked_correct`, `explained_back` or `recalled` with confidence of at least 3 on the 1–5 scale (1 unsure … 5 sure; 1 and 2 are guesses), or it is `self_reported` (the user tapped "I know this"). Every other claim is **unknown**.
  - A Measure click never counts: it only **places** the claim in its goal (see Measure).
  - A goal's **target** counts as known (the goal **reached**) only through a written answer or "I know this", never a pick from choices.
- **Parked:** set **per goal**. It covers a claim the user is still stuck on after remediation, or chose to skip for this goal.
  - It doesn't block the goal, stays visible, and can be retried.
  - In another goal, the same claim starts out as plain unknown.
- **Placed:** a Measure click got it right (not a guess) in this goal: the learner's floor sits here. The plan stops below it as it does at a known claim, but it isn't known anywhere, isn't taught, and isn't practiced.
- **Plan:** the unknown claims needed for a goal, in an order that teaches premises first.
- **Step:** one learning unit the user works through (a Measure question, a Teach item, a Practice problem).
- **Job:** one agent task inside a step, such as "write the check question" or "grade this answer". One job is one agent turn, plus follow-up turns if needed.
- **Session:** one run of Measure/Teach for a goal, or one Practice session.
- **Burndown:** a goal's chart of unknown, unparked plan claims over time, with a target line falling to zero on the goal's end date.

## Learning loop

A goal is one ambitious subject, learned one milestone at a time (design: `docs/proposals/goal-tree.md`). Steps 2–4 run once per milestone; goals from before milestones keep running steps 1–4 once for the whole goal.

1. **Outline**, then a **branch** per milestone.
   - **Outline:** the Tutor writes the subject as milestones in order (at most 10 at first; each a claim with a skill, `canDo`, and two or three preview lines; "comes after" is order only, never a link in the graph) and, with two or more, a capstone: the final task's claim (`set_outline`). The learner shapes it in chat (each change is a new outline card) and starts it with the ticked milestones. More can be added after Start, and dropped ones brought back.
   - **Branch:** when a milestone starts, the Tutor drafts the tree of claims it rests on, at most 25 new ones, at most 4 levels deep, in **one** batched call (`add_draft_tree`). It may reuse ideas (from the graph, or other branches) only as premises; a reused idea never gains premises from this goal, and a branch never rests on another milestone. Its notes before the tree never show.
   - Duplicate candidates are decided in **one** batch.
2. **Measure ("Where you are"):** a binary search for the learner's edge (the floor they reason from, the ceiling where their reasoning runs out). Code picks every question; the Tutor writes it.
   - A target is never asked by click. Each click is about one claim: the one Lati is least sure about, given every answer so far and which ideas rest on which.
   - One answer shifts the odds; it doesn't settle them. A right pick at confidence 3 counts for less than one at 4–5, a wrong pick can be a slip, and "I don't know" is taken at its word. An answer that leaves a claim open brings it back once, as a different case.
   - A claim is **placed** when it and everything under it is likely enough to be held (80% if asked, 90% if only inferred). A miss that settles marks what rests on it as past the edge. Placement is read as of the end of Measure; a written miss on a placed claim reopens what was only inferred from it.
   - Once at least half of a target's direct parts are held (and none missed), it gets one **written probe**: a fresh case answered in the learner's own words. A pass reaches the target and settles its branch; a miss lets the search carry on. Probes don't count towards the question budget.
   - Measure ends when nothing is open and no probe is due, or after twelve clicks (what's still open is **untested**, and is taught). If every target was reached in writing, the goal is done right there.
   - Skip ("New to this") starts the measuring over: earlier clicks stop counting. A milestone's clicks count only for it, and its probe and checks are graded against criteria: its skill and one per preview line, written for the case and hidden until graded. Its statements are hidden in the Plan while it measures.
   - An old goal's change of scope redoes it as an outline of milestones.
3. **Plan** (goals from before milestones): code sorts the unknown claims so premises come first and shows the path. The plan card leads with the skills ("You'll be able to") and where teaching starts from what Measure placed.
   - **Reorder:** only claims that don't depend on each other can swap places.
   - **"I know this":** records `self_reported` evidence. The claim still enters Practice, which tests it later.
   - **Remove:** parks the claim for this goal.
   - Plan ends when the user clicks Start.
4. **Teach:** one Teach item per claim, in plan order, one target's branch at a time, from just above the floor: predict → explanation → check. The Check card asks for confidence. Any check on a target is answered in writing, and comes in its own step after the lesson (a fresh, realistic task, never a variant of the lesson's example).
   - An untested claim opens with a written probe instead (a pass makes it known), but only when its target's probe in Measure showed competence: beginners and anyone who skipped are always taught.
   - **Right, and not a guess (confidence 3+):** the claim becomes known.
   - **Wrong, or right but a guess (confidence 1–2):** the Tutor addresses the misconception and asks a new check. This happens at most twice.
   - **Still not right:** first, placed claims directly under it get a written probe (the learner only clicked through them); a miss opens what's under that one. Then the Tutor proposes a missing premise. Code adds it, measures it, teaches it if it's unknown, then checks the original claim again.
     - At most 2 proposals per claim. A proposal that turns out to be already known still counts.
     - Proposed premises can't propose their own, and they stay within the depth limit.
     - If the claim is already at the depth limit, or the cap is reached, it is parked.
   - **A milestone is reached** only in writing in this goal (its probe or check meeting every criterion), and stays reached. The goal then pauses: nothing starts on its own. A milestone that runs out of rechecks, ladder probes and premises (or can't hold an idea it borrows from another branch) is **stuck**: try it again (a fresh budget) or drop it. Nothing it borrowed is set aside.
   - **The final task** opens once every kept milestone is reached: one realistic piece of work, graded per criterion (each milestone's skill, grouped past six, plus one tradeoff). Met criteria stay met; a repair turn covers what's missing, then a fresh task tests only that and the tradeoff. Passing it reaches the goal. **Wrap up** closes a goal early; **Keep going** reopens it.
   - **An old goal is done** when every target claim is known or parked. Parked claims are listed as "still to crack".
   - **The done card** says what was reached: each milestone's skill and when, and the final task (old goals: each skill and how it was shown as of the close).
5. **Practice:** fresh problems that mix due claims from all goals, topped up with ideas from the knowledge graph not practiced yet (taught somewhere, such as an imported LearnHarness graph, or known). Practice needs a graph, not a goal.
   - Each problem names the claims it tests.
   - Grading records a result and the user's confidence for each claim.

### Who controls the session

Code steers and the agent fills in.

- Code holds the stage and step, and gives the agent one job at a time.
- Each job's instructions are sent as a user turn, together with the MCP tools that job needs.

**Free chat:** the user can always type freely.

- It never blocks, even while a card waits for an answer. The Tutor answers, then code brings the session back to the current step.
- A message sent while a job is running waits until the job finishes.

## Knowledge graph

- One graph per user, shared across goals.
- **Node:** a claim.
- **Edge:** "rests on" (premise → claim).
- **Evidence log per node.** Each entry has a type (`taught`, `explained_back`, `checked_correct`, `checked_wrong`, `recalled`, `missed`, `self_reported`), a confidence and its source session.
  - User edits to a claim's text go in a separate edit history.

### Writing to the graph

The agent writes only through our MCP tools: `find_similar_claims`, `add_claim`, `add_draft_tree`, `link_claims`, `record_evidence`.

- Code checks every call against a schema. Bad calls return a clear error, so the agent can fix and retry within the same turn.
- **Writes are held until the job finishes.** During the job, they show in the graph as faded "pending" items. If the job is rerun or fails, they are discarded.
- **Commit:** one SQLite transaction applies the writes and marks the job done.
- **The duplicate and loop checks run again inside the commit.** Everything is local, so there's no race between devices.
- **No loops.** Both `link_claims` and merge reject any change that would make a loop.

### Duplicate claims

**What this is:** before the agent adds a claim, we check whether the user already has the same idea in other words. For example, "a JOIN matches rows by a key" and "joins combine tables on a shared column" are the same idea.

- **Embeddings run locally.** A small embedding model runs on the Mac (e.g. a MiniLM/BGE-small class model via ONNX). It is free, works offline, and needs no API key.
- **Storage:** vectors live in SQLite through `sqlite-vec`.
- **The check:** matches above a similarity threshold (start at 0.85, tune with the test suite) go to the Graph keeper, which decides "same or new".
- **Within a job:** new claims in the same job are also compared with each other.
- **Merging:** the user or the Graph keeper can merge two claims.
  - Edges and evidence move to the surviving claim, after the loop check.
  - The schedule follows the merged evidence log.

### View

A full zoomable, interactive graph.

- Default view is the current goal's part of the graph, with zoom out to everything.
- Clicking a node opens its claim page: premises, dependents, evidence, visuals and sessions.
- Right-clicking an idea or a topic opens or deletes it. The dialog says what goes with it (links, progress, goal chats, ideas only that topic uses) and refuses an open goal's own target; nothing is deleted while the tutor works.
- Built with touch in mind, so it carries over to iOS later.

## Practice scheduling (simple)

- **A claim enters the schedule** when it first becomes known.
- **Good recall** (correct and not a guess): the next review is 1, 3, 7, 21, then 60 days later, and stays at 60 after that.
- **A miss, or a correct guess,** sends it back to 1 day.
- **No daily cap.** Due claims come oldest first, and the user can keep going as long as they like.
- **One macOS notification a day** when something is due, at a time the user picks.
- Swap in FSRS later.

## Burndown chart

Each goal gets a chart of what's left to understand, falling toward zero by an end date. The game is to **stay below the line.** Every claim you really understand pushes your line further down.

- **End date:** the user picks one when they press Start on the Plan. It's optional, and it can be changed at any time with one click.
  - The app suggests a date from the plan's size, but never forces one.
- **What counts as "left":** claims in the goal's plan that are unknown and not parked. It uses the same "known" rule as everywhere else, so verified understanding is the only thing that moves the line.
  - All claims count the same in the MVP.
- **The target line:** a straight line from the starting count on the start date to zero on the end date.
- **Your line:** how many are left each day.
- **Found gaps are fair:** when remediation adds a missing premise, the target line steps up by the same amount, so finding a gap never puts you "behind".
  - The chart marks it as a small "found a missing piece" dot, framed as progress, not failure.
- **Forgetting is honest:** a Practice miss makes a claim unknown again, so your line goes back up until it's relearned. This is a reason to keep practicing.
- **Parked claims** leave the pile, but show as a separate "still to crack" band, so parking never looks like a win.
- **No end date:** the chart shows only your line, with no target line.
- **Tone:** no guilt.
  - Ahead: "3 ahead of the line."
  - Behind: a calm note plus a one-click "move my date".
  - No red alarms and no streak-loss shame. The target users quit things that make them feel bad.
- **Where it shows:**
  - On the goal page.
  - At the end of each session: "You pushed the line down by 4."
  - In the daily notification, kept light: "2 below the line, 3 reviews due."
- **Data:** nothing is stored twice.
  - The chart is computed from the evidence log plus a per-goal log of plan changes (claims added by remediation, parked or un-parked).
  - Each goal stores its start date and end date.
  - The chart component lives in the shared web renderer, so iOS reuses it.

## Models

Settings has one row per role. Each row shows our recommended provider and model, and the user can pick any connected provider and model.

| Role | Used for | Recommended |
|---|---|---|
| Tutor | Draft, Measure, Teach, Practice, grading | Codex, GPT 5.2, medium effort |
| Visuals | Diagrams, interactive demos | Claude Code, Sonnet 5.5 |
| Graph keeper | Duplicate decisions, titles, shrinking long sessions | Fastest cheap model on a connected provider |

- **Onboarding** detects which CLIs are installed and signed in. It explains what each one costs the user (plan limits for Codex and Claude, pay per token for the Gemini API key).
- **If a role's provider isn't connected,** it falls back to any connected provider, and shows a note saying so.

### Test suite (MVP)

- **What it is:** 10–15 scripted learner sessions. Each one is a fake learner with a planted gap or misconception.
- **Which providers:** Codex, Claude Code and Antigravity.
- **When it runs:** by hand before changing a recommendation or a default prompt.
- **Pass rules:**
  - At least 90% of sessions finish with no stall and no ask-the-user fallback.
  - The planted gap is found in at least 80% of sessions.
  - Grading matches the script's truth at least 90% of the time.
  - Zero duplicate claims left after a session.

### Errors, stalls, nudges

Like T3 Code, the agents do their own retries for network and rate-limit errors. We show their retry status.

- **Failure classes:** errors are sorted into T3 Code's classes: usage limit, provider error, transport error, permission error, validation error, unknown.
- **Retry budget:** a turn that keeps retrying for more than 10 minutes is stopped and marked failed (T3's `PROVIDER_RETRY_BUDGET_MS`).
- **Stall watchdog:** a turn with no events for 3 minutes is interrupted, and the user gets "Retry or switch provider".
- **Usage limit hit:** we show the provider's message and offer to switch the role to another connected provider for now.
- **Agent ends a turn without a required tool call** (your Gemini case):
  1. Send one follow-up turn naming the missing tool.
  2. Then ask the user: "Retry, or use another provider for this step?"
  - We can't force tool calls through these CLIs, so the step "done" rules in code are what keep the flow safe.
- **App or agent crash mid-job:** pending graph writes are discarded. On restart, the job reruns once, using T3 Code's restart-continuation pattern (at most 3 in 5 minutes).
- **Each job has a cap of 3 turns** (the first turn plus follow-ups). After that, we ask the user.

## Prompts

- Every job has its own prompt. All are editable by every user, and editing is encouraged.
- Each prompt has "reset to default". If we change a default the user has edited, they get a note.
- Each session records which prompt versions it used.
- Tool schemas, required-tool rules and done rules stay in code.

## Inputs

- **Text.**
- **Photos and images:** pasted or dropped in, and passed to the agent as image input.
- **PDFs and notes:**
  - There's no hard size limit. The file is copied into the app's data folder.
  - We extract text and page images locally with pdf.js. The agent reads pages on demand through an MCP tool (`read_pdf_pages(range)`), so a 500-page textbook works the same on every provider.
- **Web search:** each agent's own web search and web fetch tools.
- **No dictation of our own.** We recommend Hex.

## Session UI

A chat in which some tutor messages become interactive cards:

- **Measure question:** multiple choice with three or four options, so it's answered with a click; confidence on a five-step scale from unsure to sure; an optional reason. A right pick places the claim (unless the reason shows luck); it never makes it known.
- **Probe ("In your own words"):** one written answer, no choices, nothing taught first. It settles a target in Measure, and an untested or placed claim in Teach.
- Other cards take one answer box that holds the answer and the thinking behind it.
- **Predict.**
- **Check.**
- **Inline visual.**

A plain click (a pick with no reason) is graded correct or wrong, never partial: the pick decides.

**Pace** (design: `docs/proposals/flow.md`): a scale icon with the word "Pace" in the open card's header.
- **Too easy / Too hard:** a mark that rides with the answer and never changes the grade.
  - Too hard makes the tutor's next step smaller, and the next card says so ("Smaller steps for this one.").
  - Too easy keeps the next explanation short. In a tree goal, the next untested idea then opens with a written test-out probe instead of a lesson (a pass makes it known; a miss is taught). It's spent on that one step.
- **I know this already:** marks the card's idea known with no proof asked, closes the card and moves on, in Measure and Teach.
  - Practice checks the idea soon, and Undo on the closed card takes it back.
  - It's not offered on a milestone or the final task: those are reached in writing. A card tap never reaches any goal's target.

Lati logs, for analysis only, when cards are seen, started and answered, and when its own steps produce feedback. Nothing reads these logs to decide a step, except the resume cue. That cue is "Picking up where you left off" on a check left open for 30+ minutes, shown on every other such return.

Free chat is always available.

### Visuals

Self-contained HTML/JS from the Visuals agent, delivered through an MCP tool (`show_visual`).

- **Libraries:** a fixed set we bundle (a chart library and a math renderer), inlined into the page.
- **Where they run:** a sandboxed iframe in the renderer, served from its own custom protocol (`visual://`).
  - The protocol handler sets this CSP: `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:`.
  - The iframe has `sandbox="allow-scripts"` only.
  - The renderer's `frame-src` allows `visual:` only.
- **Electron blocks every network request and navigation from visual frames** (`session.webRequest` plus `will-frame-navigate`). This is stronger than on the web, and it also covers WebRTC.
- **The only link back to the app:** a one-way message carrying `{ height: number }`. Theme colors are passed in.
- **Linking:** the tool call names the claims the visual explains.
- **An automated test** loads a page that tries fetch, beacons, WebRTC and navigation. All of them must fail.

## Storage

- **Local SQLite,** like T3 Code: the graph, sessions, evidence, schedule, prompts and settings.
- **No account and no sign-in.** Data stays on the Mac.
- **Export and backup:** one-click export of the whole graph and history to a file. This also guards against data loss before sync exists.

## Bridges to mobile

Decisions that keep the iOS app cheap later:

- **The data model is ready for sync:** every row has a ULID and `updatedAt`, plus an append-only change log. Moving it to a cloud store (e.g. Convex) or syncing it with a phone is a migration, not a rewrite.
- **The renderer is a plain Vite + TanStack Router web app,** like T3 Code's `apps/web`. It can run outside Electron later.
- **Shared packages:**
  - `contracts`: Effect schemas.
  - `learning-core`: the session engine, graph rules, scheduler and job runner, written against a provider interface.
  - `providers`: the Codex, Claude and ACP adapters.
  - The future iOS app reuses the first two.
- **Two possible ways the iOS app reaches its AI:**
  - Connect to the user's Mac, the way T3 Code's mobile app connects to its desktop server.
  - Or use cloud providers (OpenRouter, credits) through a hosted backend.
  - We pick one when we start iOS. The earlier spec work on credits, App Store rules and visuals still applies.

## Tech

Mirrors T3 Code.

- **Monorepo:** pnpm + Vite+ (`vp`) + oxlint, with strict TypeScript and Effect everywhere.
- **`apps/desktop`:** Electron. The main process starts a local Effect server, like T3 Code's `apps/server`. That server holds the provider sessions, the MCP server, the job runner and SQLite.
- **`apps/web`:** the renderer. Vite SPA + TanStack Router + Tailwind + Base UI, with state in `@effect/atom-react`.
- **Provider adapters:**
  - Codex: `codex app-server`.
  - Claude: `@anthropic-ai/claude-agent-sdk`.
  - Antigravity: an ACP client (T3's `effect-acp` is a model).
  - All of them sit behind one provider interface, shaped like T3's `ProviderAdapterV2`.
- **Distribution:** signed and notarized DMG with auto-update, outside the Mac App Store. The App Store sandbox would block running the CLIs.

## Open questions

- **Claude:** watch for Anthropic bringing back the paused Agent SDK credit, and update onboarding if it does.
- **Antigravity on a Google AI plan:** only if Google publishes a supported path for third-party harnesses.

## Not in the MVP

- iOS app (it comes next).
- Web app as a hosted product.
- Cloud sync and accounts.
- OpenRouter and API keys.
- Credits and billing.
- Windows and Linux.
- FSRS scheduling.
- Weighting burndown claims by size or difficulty.
- Our own dictation.
