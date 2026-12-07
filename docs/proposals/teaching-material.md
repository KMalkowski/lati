# Proposal: room for teaching material (rev 5)

Status: built on 2026-12-07. Code council: Opus 8.5 → 9.2, Gemini 8.5 → 9.5, GPT no score (429). Not yet measured: the live check below.

Replaces `unseen-reference.md`, which the owner rejected as a patch on a bad design:

> The tutor should be able to show more content if it makes sense for a teaching stage. A nicely formatted table with more content is much easier to read than a block of text of the same length.

**Scores so far** (GPT 6.2 Sol returned 429 in every round, so it has no score):

| Round | Reviewed | Opus | Gemini |
| --- | --- | --- | --- |
| 1 | current design | 4 | 4 |
| 2 | rev 1 | 6.5 | 5 |
| 3 | rev 2 | 7 | 7.5 |
| 4 | rev 3 | 8 | 8.5 |
| 5 | rev 4 | 9 | 9 |

Rev 5 folds in round 5's wording and implementation points, unreviewed (the council was capped at 5 rounds). Both reviewers said "build this".

## What changed from rev 4 (round 5, folded in unreviewed)

- **The turn-2 prediction refusal is gated and its wording is always true.** It fires only while Lati is asking for the check, under the card-hint gate, tracked as a per-turn `ctx.askingCheck`. That flag clears whenever `textSinceGrade` resets: in `grade`, in `propose_premise`, and when a claim is retired. So a new claim can still open with a prediction. The wording: "After a grade, a prediction can only open the step. Ask the check, and explain it in your reply first if you haven't."
- **Every turn-2 follow-up carries the current claim's line**, not only the hint, so a fresh session knows the claim. The hint adds "If Lati moves you to a new claim, teach it first."
- **The "Writing a question" label is cut.** Claude's first thinking block would overwrite it at once (`claude.ts:285`). Making it stick isn't worth the extra code.
- **Two premise fixes:**
  - `toolPropose` resets the counter before its known/new split.
  - Its "already known" reply keeps the target wording on a target.
  - `targetLessonDone` reads `!ctx.requirePropose || ctx.called.has("propose_premise")`. This fixes an existing loop on a target whose proposed premise was already known.
- **Prompt:**
  - Voice keeps "Lead with the idea, then one worked example. Short paragraphs. … at most two bold lead-ins." That line fixed the walls of bold text in 01M90S44.
  - The 60-word card rule says "not counting `material` or choices".
  - The `ask` schema describes `material`.
- **The material toggle:**
  - The collapse follows `open` through a separate show-when-closed state, so it collapses on submit.
  - The label is unescaped and stripped of Markdown and fences.

## What changed from rev 3 (round 4, both reviewers)

- **Lati gives the turn order where it already knows the next step: in the reply to `grade`, not the job text.** The job text is read before `grade` runs, so it can't know whether the step will become a probe, a premise, a wrap-up or a prediction. Three existing replies also contradicted the rule, telling the tutor to ask the check now: the recheck reply, the repair-predict refusal, and both `propose_premise` replies. On turn 1, each now says "teach, then end your turn: Lati asks you for the check next" (§1).
- **The card hint and the "Writing a question" label are gated.** `ask` is missing in states where nothing has been explained: a grade or premise still owed, a probe, measure or practice step, a check step, or a turn 1 that wrote under 40 characters. These keep the plain follow-up.
- **`toolPropose` now resets `textSinceGrade`.** Without the reset, prose written before the call let a check on the new premise through untaught. This bug predates the proposal; the two-turn flow would hit it more often.
- **Turn 2 stays short and in order (Opus).** Its hint allows at most one line above the card, and a prediction is refused on turn 2 or later of a post-grade job, which would reverse the predict, explain, check cycle.
- **Smaller fixes:**
  - the refusal sits after the existing step checks in `toolAsk` and names `ctx.kind === "teach"`;
  - a test covers Stop between the two turns;
  - on turn 2 the recap keeps this job's message whole and the follow-up names the claim;
  - material collapses when the card closes, not on the first answer, so a practice problem keeps it open;
  - `pnpm thread` shows material.

## What changed from rev 2 (round 3)

- **Each turn offers the same tools.** Changing the tool set per turn breaks the prompt cache (`claude.ts:166-200`, `alwaysLoad`). The order is enforced in `toolAsk`.
- **Only a check is held back, and only after a grade.** Predictions and probes can still come first. All 12 post-grade jobs in both chats skipped the lesson; all 9 fresh-start and post-prediction jobs wrote 123–392 words first.
- **`missingTools` decides after turn 1 whether a turn 2 runs.** Turn 2 is the plain follow-up: its text is visible and no tools change.
- **No guard is deleted.** The 40-character floor and the empty-predict guard stay.
- **`MAX_TURNS_PER_JOB` rises to 4.**
- **Material:** escapes are fixed, it goes into `AnsweredCard`, it uses the surface tokens, it has no height cap and no sticky column.

## The flaw

The tutor shows what it writes as free text. The rules for that text fight how the model writes, and they treat structured content as long prose.

**After a grade, the tutor goes straight to the next card.**
- In all three post-grade teach steps of 01M95QPR, it drafted the lesson in its thinking and called `ask` at once.
- "Teach before you check" fired 5 times in 01M95QPR and 12 times in 01M90S44. Each time the tutor wrote the least text that would pass ("Use the table above…", `engine.ts:2510`).
- The table was written only after card 2 (thread.txt:838+), where Lati drops text. The learner never saw it.
- Text after a card is almost all noise. Of 26–27 such texts across both chats, one was real teaching. The rest said where the card is, repeated the grade feedback, or recapped the lesson.

**Prose limits count tables as prose.** The limits are "~250 words", "at most three parts" and "about 60 words" per card (`prompts.ts:51,112,59`). A 13-row table is about 60 words but carries what 400 words of prose would. Nothing says a table is exempt.

**A card can't carry what it uses.** It has only `question`, and the 60-word rule covers it. On a target's check step, all text outside the card is dropped (`holdText`, `engine.ts:1464`), so that step has no place for an exhibit.

## Principle

After a grade, the tutor teaches in one turn and asks the check in the next. That is exactly where the tutor skipped the lesson in all 12 post-grade jobs. Lati enforces it in code, with no character count and no new state. Structured content counts as easy reading, not as length. A card carries its own exhibit.

## Changes

### 1. A check comes in the turn after its lesson

**The rule.** On turn 1 of a teach job that graded an answered check or probe, and isn't a target's check step (`ctx.kind === "teach" && ctx.turn === 1 && !ctx.checkStep && (ctx.answered?.kind === "check" || ctx.answered?.kind === "probe")`), `toolAsk` refuses `kind: "check"` with:

> "Write the explanation in your reply now (your thinking isn't shown), then end your turn. Lati asks you for the check next."

Predict and probe cards stay allowed on turn 1. Fresh-start and post-prediction steps are unaffected: they already teach before the card (9 of 9 in both chats). The only new state is a turn number on `ctx`, which the loop at `engine.ts:1483` already counts.

**Where the check sits in `toolAsk`.** After the existing step checks (`engine.ts:2450-2506`: grade first, premise first, probe step, retired-claim redirect, a target outside its check step), and just before the 40-character floor. So every redirect still fires first.

**Where Lati tells the tutor the order.** In the tool replies that already name the next step, on turn 1 only. The job text is read before `grade` runs, so it gains only the line that is true in every outcome: "Don't repeat your grade feedback; it's on the card." The replies that change:
- **Recheck** (not held, after a check; `engine.ts:2773`): "…Repair what their reasoning shows, in your reply. Then end your turn: Lati asks you for the new check next."
- **Next claim** (held → a new claim to teach; `nextClaimInstruction`, `:2807`): "…Start teaching it: write the lesson, then end your turn (or open with a prediction). Lati asks you for the check next."
- **Premise added or already known** (`toolPropose`): "…teach it, then end your turn: Lati asks you for the check next."
- **Repair-predict refusal** (`:2495`): "…then end your turn: Lati asks a new check next."

On turn 2 and later, each reply keeps today's wording ("then ask a check"). Target branches already say to end the turn with no card, so they're unchanged. The job-text line about not repeating grade feedback targets the biggest share of the "too long" noise.

**While Lati is asking for the check, a prediction is refused.** The state is `ctx.askingCheck`: set on turn 2 or later when the card-hint gate below holds, and cleared whenever `textSinceGrade` resets (`toolGrade`, `toolPropose`, the retired-claim redirect). The refusal reads: "After a grade, a prediction can only open the step. Ask the check, and explain it in your reply first if you haven't." A prediction after the lesson would reverse the cycle, while a new claim can still open with one.

**`toolPropose` resets `textSinceGrade`** before its known/new split (like `toolGrade`, `:2690`), so both branches need fresh visible teaching before any check. Two related changes:
- Its "already known" reply keeps the target wording when the claim is a target: "end your turn with no card: Lati asks its check next, in its own step".
- `targetLessonDone` checks `!ctx.requirePropose || ctx.called.has("propose_premise")`, which closes an existing loop where a target demanded a card that `toolAsk` refused.

**Turn 2 is the existing follow-up for a missing tool** (`engine.ts:1488`, `missingTools` at `:1714`), unchanged in mechanism. It runs only if `missingTools` still lists something after turn 1, and it asks for everything listed (`grade`, `propose_premise`, `ask`), so every path decided by `grade` stays correct:

| Situation at the end of turn 1 | Turn 2? |
| --- | --- |
| A target's lesson (`targetLessonDone`), the goal reached, or stuck | No: no card is owed |
| A premise required | Yes, asking for `propose_premise`, which stays available because the tool set is unchanged |
| A held answer whose next step is a probe | No: the probe is asked in turn 1 |
| A missed probe that moves on to teaching | Yes: the lesson comes in turn 1, the check in turn 2 |
| A repair after a missed check | Yes: the repair comes in turn 1, the check in turn 2 |
| After a prediction or "Just explain it" (not post-grade) | Unchanged: one turn, as today |

**The card hint.** The follow-up adds one hint only when all of these hold:
- `ctx.kind === "teach"`, `!ctx.checkStep` and `ctx.stepKind === "teach"`;
- `ask` is the only tool missing;
- `ctx.textSinceGrade >= 40`.

The hint:

> "Your lesson is on screen. Ask the check on [claimId] now, with at most one line above it; don't repeat the lesson. Put any table, list or excerpt the question uses in `material`. If Lati moves you to a new claim, teach it first."

Every other combination of missing tools keeps the plain `missingToolFollowUp`. On turn 2 or later, every follow-up also carries the current claim's line (`formatClaims`), so a fresh session knows the claim.

**Turn 2's text stays visible** (no `holdText`). The existing guards still apply unchanged in every turn: the 40-character "teach first" floor and the empty-predict guard (`engine.ts:2507-2511`). After turn 1's lesson, the floor is already met. It matters only when a claim was set aside or marked known during turn 1, which resets `textSinceGrade` (`engine.ts:2485`): the new claim's lesson then has to be shown before its check.

**Session loss in turn 2.** On turns after the first, `withRecap` (`engine.ts:1910`) keeps this job's own message, untruncated (the recap otherwise cuts each text at 1,500 characters, `:1919`). The hint above names the claim, so a fresh session still sees the lesson and knows what to ask about.

**`MAX_TURNS_PER_JOB` goes from 3 to 4.**

**Deleted:** only the prompt line "A card is the last thing you write. Put all setup above it, and end the turn once ask succeeds" (`prompts.ts:57`). "Text after a card is never shown" stays: it is still true.

Text after a card is still dropped. The "card shown" tool result says so, as it does now.

**Unchanged:**
- Fresh-start and post-prediction teach steps stay single-turn.
- Probe, measure and practice jobs stay single-turn.
- A target's check step stays single-turn, with its text held.

**Cost.** Every post-grade step that ends in a check gets a second turn: one more Claude Code start and request before the card appears. The estimate is 5–15 seconds, not yet measured. It overlaps with the learner reading the lesson, which streams first, and the tool set stays fixed, so the prompt cache stays warm.

**Hangs.** A hang at the end of turn 1 can't be salvaged, because no card is shown yet (`engine.ts:1517`). The step fails, and Retry reruns it. This is the same as today when a follow-up turn fails. 157264e still covers a hang after `ask` in turn 2.

### 2. `ask.material`: a card carries its exhibit

**The field.** Markdown, up to 3,000 characters: the table, list, code, excerpt or scenario details the question uses. It's allowed on every card kind and every step. On a target's check step, `ONLY_THE_CARD` (`jobs.ts:77`) points to it: "Text outside the card isn't shown in this step: put the facts the task needs in `material`."

**Length rule.** The 60-word card rule applies to `question` only. `material` adds no new capacity, since `question` already allows 8,000 characters. What it does add is a separate place with its own look, which grading, chat and Ask can all see.

**Look:**
- **Placement:** inside the card, above the question.
- **Box:** a quiet inset with a 1px `border-line` border, rounded corners, the card's surface token (not `raised`, which is lighter in dark mode) and a small "For this question" label.
- **Escapes:** it renders through `unescapeNewlines`, like the question (`CardView.tsx:144`).
- **Size:** no height cap. The 3,000-character limit bounds it.
- **Wide tables:** scroll sideways inside `.table-wrap`, with no sticky column.
- **When the card closes** (`!open`, `CardView.tsx:60`, not on the first answer, so a practice problem keeps it open through hints). Lati uses `expanded = open || showClosed`, not `useState(open)`, so the box collapses on submit even though the card stays mounted. The box collapses to a one-line toggle that names what's inside, such as "Material: Principle · Guideline · Number" (the table's header or the first line, unescaped, with Markdown and fence symbols stripped, cut to 60 characters, or just "Material"), so feedback that refers to it can be followed.

**Who sees it:**
- `formatAnswer`, for grading, through a `material` field on `AnsweredCard` and `toAnswered` (`jobs.ts:19`, `engine.ts:2144`);
- `OpenCardInfo`, which reaches both `chatJob` and `asideJob` (the Ask helper);
- `recap`, as its first ~400 characters;
- `pnpm thread` (`thread-report.ts`), for diagnosis.

**Stale or superseded cards.** The material lives inside the card, so no new state is needed.

### 3. Prompt (net shorter)

- **Voice** (`prompts.ts:51-52`): line 51 and the table sentence in 52 become "Keep prose under ~200 words. Tables, lists and code don't count. Use them for anything the learner would otherwise hold in memory: more than about four parallel items, numbering schemes, comparisons, syntax." The rest of 52 stays: "Lead with the idea, then one worked example. Short paragraphs. For steps, use a short numbered list or a one-line arrow chain. Use at most two bold lead-ins."
- **Card length** (`prompts.ts:59`): "not counting choices" becomes "not counting `material` or choices".
- **Tool schema** (`tools.ts`, `ask`): `material` is described as "Markdown shown in the card above the question: the table, list, code or excerpt the question uses. Up to 3,000 characters."
- **Cards:** delete "A card is the last thing you write…". Change "restate anything older in one line" to "restate anything older the card needs; put a structure in `material`."
- **Explain** (`prompts.ts:123`): "A turn has at most three parts" stays. A table counts as part of the new idea, not as a fourth part. The post-grade turn order lives in Lati's tool replies (§1), not the system prompt.

## Postponed

- **Reference sheets.** Bring them back if the live check shows the tutor rebuilding the same structure in two or more milestones. When they return, they need a surrogate id, replace-on-commit (under `PENDING_TABLES`, `repo.ts:963`, a replaced committed sheet would be deleted on Stop), and a side drawer rather than a dialog. In the WCAG chat, both cards used the same table: the lesson above card 1 and `material` on card 2 cover that.
- **Mermaid diagrams.**

## Not taken

- **Moving post-card tables above the card** (Opus's round 2 idea, which Opus has since dropped). It saves card 2 but not card 1, whose table never reached the screen.
- **Offering a different tool set on each turn** (rev 2). It breaks the prompt cache.
- **Explanations as a tool call.** It loses streaming and the voice, and text passed through tool calls showed a literal `\n` in 10 of 12 cards in 01M90S44.
- **Regex guards on "table above".**
- **A void verdict.**
- **Resetting the session when text is dropped.**

## Tests

**Engine, scripted provider:**
- After a graded check or probe, a check on turn 1 is refused. The tutor teaches and ends the turn. Turn 2 asks the check. Both land in one message, the lesson above the card.
- Both turns offer the same tool set.
- A predict or probe on turn 1 is accepted.
- A fresh-start step and a post-prediction step are unaffected: one turn, with the check accepted after the lesson. The existing "ask (a check)" rule still holds.
- A post-grade step whose lesson follows a prediction card (turn 1 asks predict) has no turn 2.
- A missed probe moves on to teaching in two turns.
- A held answer leading to a probe asks it in turn 1, with no turn 2.
- A target's lesson ends after turn 1 with no card, and `checkDue` is set.
- A premise left uncalled in turn 1 is called in turn 2, with `propose_premise` available and its new claim taught before any check.
- Prose written before `propose_premise` doesn't let a check on the new premise through, because the counter resets.
- On turn 1, the recheck, next-claim, premise and repair-predict replies say to end the turn. On turn 2 they say to ask.
- The card hint appears only in the gated state. With `["grade", "ask"]` missing, on a probe step, or on a check step, the plain follow-up is used.
- A claim set aside during turn 1: turn 2 asks a check only after visible teaching of the new claim, and the 40-character floor applies.
- A target retired into another target.
- A hang at the end of turn 1 discards the step, and Retry works.
- Stop between turn 1 and turn 2 discards the step's grade and writes, and Retry works. The streamed text stays visible as today (`stripJobCards`). The live check counts how often this happens.
- A predict while `askingCheck` is refused. A predict that opens a new claim after a retired-claim redirect is accepted.
- An already-known premise on a target ends the turn with no card and no loop.
- Turn 1 writes under 40 characters: turn 2 gets the plain follow-up with the claim line, the predict wording above, and the 40-character floor.
- A claim retired during turn 2 needs its own visible lesson before the check. This is rare, because no card is open between the turns, so the live check counts it.
- Stop, a hang or a superseded step during turn 2: before `ask`, as today; after `ask`, salvage keeps the lesson and the card.
- A session lost in turn 2: the prompt has the recap with this job's lesson, plus the claim line.
- `material`:
  - accepted on every kind, including a check step;
  - refused over 3,000 characters;
  - present in `formatAnswer`, `chatJob`, `asideJob` and the recap;
  - rendered with escapes fixed, and readable in light and dark mode.

**Live check, about 20 teach steps:**
- cards that refer to something unseen (target 0);
- turn-1 check refusals;
- grade feedback repeated in the lesson;
- added time to the card's first paint;
- prose words compared with structured content;
- the share of checks that use `material`.
