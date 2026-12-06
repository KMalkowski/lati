# Proposal: keep the learner in flow (revision 10)

Status: built 2026-12-06 (Phase 0, 1 and 2). Where the build differs from the text: the instruments' card-event writes and the existing `continueAfter` queueing keep today's pattern (queued right after the commit, as before), and the in-person debriefs are left to the testers.
- **Phase 1 is accepted as is** by the owner.
- **Phase 2 is reworked from the owner's input:** a pace control on every question, and "I know this already". It's no longer gated on debriefs.
- **Ordering:** ship after `conversation.md`, as that doc says. Its keyboard icon and popover pattern are reused here.
- **Council:** 8 rounds. Round 8 scored Opus 9.0, GPT 8.4 and Gemini 8.9. Round 8's points are folded into this revision, unreviewed.

Evidence:
- `research.md`: the literature, with sources;
- `mac14-report.md`: the only real usage we have, from one learner;
- two later read-only queries on the same database: Measure grades, and check cards split by target.

The first two sit next to this file in the review copy.

## Why

The owner:

> "Make the questions hard enough to keep the user engaged … but not hard enough so that he feels out of his depth … keep track of where the user is and how he feels … how fast a user engages with a question … UI controls so that we get feedback on how he feels."

Flow theory names four conditions: clear goals, a sense of control, unambiguous feedback, and challenge matched to skill. The best evidence for them is modest.
- **The meta-analysis.** Fong et al. 2015 pooled 28 studies. Challenge–skill balance correlated with flow only moderately: Fisher z = .52, about r = .48. The link was weaker in education, and weaker when balance and flow were measured separately.
- **The other conditions** (clear goals, control, feedback) are often measured as parts of flow itself. That makes them weaker evidence of causes.

So this proposal doesn't bet on a "difficulty dial". It does three things:
- tests the cheapest fix for the moment where real sessions break;
- gives the learner one lever over pace that doesn't move the bar;
- builds the instruments that decide whether to go further.

## What the real data says (mac14), and what it doesn't

| Finding | Number | What it means |
|---|---|---|
| **Checks are where sessions break** | 10 check cards. Of the 9 answered, 5 came 30+ min after the card was shown, and 1 card was never answered. Other card kinds: 2 of 24 late. (A first pass counted 4 of 8; a recount over all check cards found 5 of 9, which is used here.) | All six slow checks are non-target checks. But all 9 non-target checks come from one tree goal on one build, and the one target check comes from before trees, so "non-target" can't be separated from "that goal, that build". |
| What checks ask for | Answers run ~560 chars (median), whatever the check. The lesson above runs a median 225 words, and lesson length doesn't track the slow checks. | **Hypothesis:** the amount of writing a check asks for makes it hard to start. Another explanation is that a check comes at the end of a predict, explain and check cycle, where a 17-minute session would end anyway. §1 tests the hypothesis cheaply. |
| Sessions | Median 17 min, 2 answers each. 10 of 15 end on an open card: 6 are answered 45 min to 19 h later, and 4 never are. | People come back, so returning should be cheap. |
| Confidence | At 1–2: 0 of 3 correct. At 3: 0 of 2. At 5: 11 of 13. | Low confidence goes with a miss. |
| Hint, "I don't know", side questions with a card open | 1 of 32, and 0 | **Learners don't use the escape hatches.** |
| Measure grading | In 1 of 11 plain clicks, the tutor graded a right pick "partial", against its own rule. That pushed the binary search lower. | A bisection bug, fixed in §3 by a one-line guard. |
| Waits | Answer → first tutor text: median 8 s, p90 10.7 s. | Not the main problem. A CHI 2026 study (creation and advice tasks) found replies taking 9–20 s didn't change behaviour. It doesn't settle whether waiting for a verdict breaks flow in tutoring, so §4 measures it. |

The sample is tiny and comes from one tester. It is enough to choose what to test, not to tune numbers.

## Principles

1. **Code picks the step; the tutor fills it in** (as today).
2. **Change the support, never the bar.** "Placed" and "reached" keep their exact rules. Easier means a smaller step or a worked example. Faster means testing out sooner.
   - **Two deliberate exceptions**, both for non-target ideas only:
     - §1 lowers the written evidence a "known" needs, so it ships with a revert rule;
     - Phase 2's "I know this already" makes an idea known on the learner's word alone. That's the owner's decision.
   - **The backstops for both:** Practice tests every such idea soon, and "reached" still needs the milestone's written task. It can't be faked.
3. **Only answers drive decisions.** Verdict, confidence and what the learner tells us are the inputs. Time is recorded for analysis only.
4. **Measure stays a clean binary search.** It gets a framing line, a grading guard, and Phase 2's "I know this already". The search reads that like a Plan "I know this", except for two things:
   - the shown card counts towards the six questions but not towards whose turn it is;
   - the tap can make a target's written probe due.
   Nothing else changes.
5. **Ask rarely, offer always.** No pop-ups. Every feedback control is optional and sits where the learner already acts.
6. **No guilt, no streaks, no praise** (the burndown tone, the voice rules).

## 0. Fix now, outside this proposal: stop sending answers early

The renderer receives answers it only hides:
- `chatView` sends `modelSolution` and rubric criteria on cards that haven't been graded;
- `goalView` sends the raw goal, including the final task's `capstoneRubric`.

Fix:
- **Strip** `modelSolution` and rubric criteria from every card whose `verdict` is null. That includes a Practice problem mid-attempt, which has an answer but no verdict.
- **Strip** `capstoneRubric` from the public goal projection.
- **Add two non-secret card flags,** derived by the server:
  - `gradedByCriteria` replaces the renderer's `!card.rubric` checks, which drive the confidence guess zone and the ", a guess" label;
  - `isTarget`, from `engine.isTarget`, covers old-goal targets and milestone predictions, which carry no rubric. Phase 2's menu uses it, and it matches `knowFromCard`'s refusal exactly.
- **The quick side-question helper** (`askAside`) gets a card's model solution only once the card has a verdict. Today it gets it as soon as there is an answer.
- **Test** the serialized views and the helper's context with an open final-task retry, a Practice problem mid-attempt, an ungraded milestone check, and an answer still waiting for its grade.

The raw data export keeps everything: it's the learner's own data.

§3's grading guard ships with this fix, ahead of Phase 1. It is a bisection bug fix, so it isn't part of the experiment.

## Phase 1: words, a guard, a cue and instruments

Phase 1 ships in two steps:
- **1a, the instruments (§4), until the testers together have a baseline:** at least 30 non-target checks exposed and 12 milestone checks. Not a calendar week.
- **1b, the changes (§1, §2, §3's framing line and §5), measured against that baseline.**
  - §1 is the one change the comparison is built to read.
  - §5 is read separately: the cue shows on alternate eligible returns, so returns with and without it can be compared.
  - Sparse results count as inconclusive, not as a pass.

### 1. Checks that ask for less, but stay hard

Non-target checks only.

**The Teach prompt's Check rule.**
- **Ask for one move:** apply the idea once in the case, and give the one reason that decides it. The question itself says so. For example: "Which button should get the accent color? Give one reason from this screen."
- **Short, not easy.** The one move should be the hard part, and it must still separate the likely wrong pictures, each leading to its own answer (the existing rule). A recheck is one move too, with its case built so each likely cause gives a different wrong answer.
- **Choices keep today's standard.** The Teach prompt gains the Practice rule: offer choices only when the pick itself separates the wrong pictures.

**The grade rule, in the Teach prompt's Check section (not the core prompt).** Add one sentence: "Grade a non-target check against what it asked for; parts of the claim it didn't ask about aren't missing."
- It applies only where code's job text marks the card as a non-target check. The engine's target classification already decides which step asks a target check.
- The reason asked for must show the claim and tell its likely misconceptions apart. When one decision can't do that, the tutor keeps today's question format.
- Without it, today's definition of "partial" ("a written answer misses a part of the claim") would mark short answers partial and turn §1 into more rechecks.
- It stays out of the core prompt because probes are "graded like a check". A probe (ladder, test-out or Measure) still has to show the whole claim.

**What this deliberately changes.**
- A non-target claim becomes "known" on less written evidence.
- Milestone checks, probes and the final task stay full written tasks graded by criteria, so "reached" is unchanged.
- **Revert rule,** pooled across testers, because per-tester numbers are noise at this volume:
  - once 1b has 12 milestone checks, revert §1 if the first-attempt pass rate is more than 20 points below 1a's;
  - also read about 10 sampled §1 checks and their grades, to catch a "known" that was earned too cheaply;
  - below that sample, decide from transcripts and the debrief;
  - unaided Practice recall on §1 ideas (correct with no hint requested on that card) is reported if there is any; there's too little Practice to gate on it.
- **Also watched:** the share of non-target checks asked with choices, 1a against 1b. "One move" may drift toward clicks, and a confident right pick makes a claim known.

**Held steady for this comparison.** Lesson length and shape, and the answer box placeholder, are left alone. That keeps the test about what the check asks.

**Cost:** three prompt sentences.

### 2. Confidence and "too hard" in the repair (prompt only)

The tutor already sees each answer's confidence (`formatAnswer`). The Teach prompt's "After a check" section gains:
- **Not held, after a confident miss** (wrong or partial at 4–5, not "I don't know"): "If their reasoning shows a firm wrong picture, name it and show the case that breaks it before you re-explain." The reasoning, not the confidence alone, decides between a misconception and a slip.
- **Not held, after a guess, "I don't know", a check or probe marked too hard, or a second miss:** "Keep the repair small: one worked example, one move at a time. If difficulty needs naming, put it on the material, in one dry clause." A first confident slip doesn't get novice scaffolding (expertise reversal; AutoTutor's supportive mode helped only low-knowledge learners).
- **A held check or a prediction they marked too hard** (Phase 2 prints it): "Keep the next explanation smaller." "Too hard" stays on an "I don't know": together they're the clearest sign of being lost.
- **A held check or a prediction they marked too easy** (Phase 2): "They want to go faster: keep the next explanation short, and use Predict only for a real puzzle." On a miss, the repair rules above apply instead. This sentence only shapes the explanation; the test-out step is code's (Phase 2).

**What the tutor still decides, and what it doesn't.** These sentences shape how the tutor explains. Code's instruction in the same grade reply still decides what comes next (recheck, ladder probe, premise, park, next claim), as today. Predict is already skipped during repairs.

**Evidence:** hypercorrection (an extrapolation from general-knowledge recall studies to misconceptions; results in older adults are mixed, not absent); expertise reversal; AutoTutor's supportive mode (a second-session gain, for low-prior-knowledge learners only).

**Cost:** four prompt sentences.

### 3. Measure: a framing line and a grading guard

- **Framing.** The first Measure card of each milestone, and of an old goal, carries one line written by code: "This finds where you are. Misses here are expected and useful."
- **Guard.** In `toolGrade`, a card answered with a choice, no reasoning and no text can only be graded `correct` or `wrong`. That covers Measure cards and non-rubric Teach checks with choices: the prompt's plain-click rule is the same for both.
  - A `partial` is rejected with a ToolError: "A plain click is correct or wrong: correct if it's the choice your modelSolution names, otherwise wrong."
  - That fixes the 1-in-11 bisection bug.
  - It needs no answer key, so instant code grading moves to Later.

### 4. Instruments (1a)

Nothing that drives learning reads these (principle 3). §5 reads them only to decide whether to show a line.

**Card exposure events** go to a local `card_events` table: `card_id`, `event`, `at` and a `meta` JSON column (for `duringFinishing`). The renderer sends them through one new RPC, `logCardEvent`. The table is kept out of the synced tables. The events are:
- `exposed`: the card is in view, the window is focused and this chat is shown;
- `answerable`;
- `first_input`, with a `duringFinishing` flag;
- `submitted`;
- `left`;
- `returned`.

They record starts that never submit, separate "Finishing up" from hesitation, and don't count cards in background chats.

**Job timestamps** go to a local `job_events` table, also kept out of the synced tables: answer accepted, `grade` succeeded, first tutor text, card visible, card answerable. "Verdict rendered" comes from the renderer, as a `card_events` row.

### 5. A resume cue on a check left open (1b)

**When it shows.** It's checked only at a return: when the card mounts, or the window becomes visible or focused. It's never checked on a periodic reload.
- The cue shows if three things hold: the card was recorded as `exposed` before, its latest event of any kind is 30+ minutes old, and it is unanswered. It then stays for that visit until the card is answered.
- A card with no recorded exposure gets no cue, so nobody is greeted "where you left off" on a card they never saw.
- Quitting or sleeping writes no `left`, which is why the latest event of any kind counts.
- A quick hop to the map or another chat never triggers it, and neither does a long stretch of typing.

**What it shows.** One quiet line above the card: **"Picking up where you left off · Back to the lesson ↑"**.
- The link scrolls to the tutor text above the card in its own message. If there's none, the link is left out. That covers target check steps and the final task.
- It never shows an age ("3 days ago" reads like a scold to these users) or a claim's statement.

**Evidence:** the Ovsiankina effect (people resume 67% of interrupted tasks, across 20 studies) shows that people resume on their own. It doesn't estimate what a cue adds, which is why §5 is compared on alternate returns.

## Phase 2: a pace control on the question, and "I know this already"

The owner asked for three things the learner can say about a question. They all sit behind one control, so the card stays clean:
- **Too easy:** "I could go faster."
- **Too hard:** "A smaller next step would help."
- **I know this already:** "I don't need this; mark it known and move on."

### One rule for everything below

> Any action that can make the open card stale must remove that card and durably queue the next step in the same transaction. If the card belongs to a job that is still running, that job's own commit does it instead: `checkBeforeCommit` strips the card, and the step is queued inside `commitJob`'s transaction, not after it.

It applies to `knowFromCard`, Undo (card and Plan), and the commit guard. Each gets a test. This closes the class of dead ends where a question goes inert and only a bare Continue button is left. It also closes the crash window that `continueAfter` leaves today, because that queues after the commit.

Two existing places are brought under the rule:
- **Measure, in `afterCommit`.** When there's no open card and the plan isn't done, the next step is queued. Today that case stalls, for example when an Undo lands while a job that thought Measure was complete is finishing.
- **`checkBeforeCommit`.** It strips any card the job created that is now stale. When it strips an opt-in probe, it also drops the job's pending `opt_in` write and its `currentClaimId`.

Every new write commits together with its durable job row. The runtime queue entry and the events are published after the commit, never inside the transaction.

### The control

**Where it sits.** The open card's header row gets a muted scale icon with the word **Pace** (lucide `Scale`), left of `conversation.md`'s keyboard icon.
- The word is there because hidden escape hatches go unused: 1 use in 32 answers on mac14.
- On a Measure click card, which has only the one action, the trigger reads **Already know?** instead.
- There is no tooltip; the word says enough.
- It's hidden where it would offer nothing:
  - Measure's written target probe;
  - Practice problems, for now;
  - answered cards.

**The menu** is `Menu.tsx`, extended with:
- a description line under an item;
- `menuitemradio` items with `aria-checked`, for the two marks;
- disabled items, which the arrow keys skip;
- non-focusable note rows;
- a maximum width, with wrapping.

It also handles a menu whose only item is disabled: focus goes to the menu itself.

**Focus.**
- Esc, or picking a mark, returns focus to the Pace button, which sits inside the card's key scope. A–D, 1–5 and ⌘↵ keep working.
- An outside click leaves focus where it landed, as `Menu.tsx` does today.
- Window blur closes the menu.
- **Lati's own scrolls don't close it.** `Menu.tsx` closes on any scroll today. Pace uses a new `repositionOnScroll` mode instead: the menu follows its trigger through stick-to-bottom streaming and the unlock `scrollIntoView`. It closes only on the learner's own wheel, touch or key scroll, or when the trigger leaves the viewport. So a menu opened during "Finishing up" is still there when "I know this already" becomes available.
- CardView's refocus on unlock skips `[data-pace-menu]`.
- After "I know this already" from the keyboard, focus moves to the closed card's inline Undo (`[data-know-undo]`), but only until the next card unlocks. Then the usual refocus moves it to the new card, so A–D, 1–5 and ⌘↵ work there at once. Undo stays reachable with the mouse and by Shift-Tab.
- After Undo removes its own button, focus moves to the surviving or replacement card once it's ready.

**What the menu shows, by card:**

| Card | Marks | Then, after a divider |
|---|---|---|
| Teach predict, check or probe, not a target; or a target's prediction (Too easy and Too hard only) | **Too easy**: "When you could move faster: these feel slow, or you already see where this is heading." **Too hard**: "When a smaller next step would help: it's moving fast and you're starting to feel lost." | **I know this already**: "Skips this question, marks the idea known, and moves on. Added to Practice." While the tutor is writing, it's disabled, with the description "Available when the tutor finishes." |
| A target's check (`isTarget`) | **Too hard** only. A passed milestone pauses the goal, so "too easy" has nothing to act on. A target's prediction gets both marks, since an explanation follows it. | A note: "A milestone is reached by answering its check." (On an old goal's target: "This one is reached by answering it.") |
| The final task | **Too hard** only | A note: "Complete the task to finish the goal." |
| A Measure click card, not a target | none | **I know this already**, as above. It's the only item, and §3's framing line already says misses are expected. |

**After a mark is picked:**
- The button reads "Pace · Too easy", and the answered card's summary says "Marked too easy".
- Picking the same mark again clears it; picking the other one switches.
- The mark lives in the card's draft and is sent with the answer as `CardAnswer.felt` (optional).
- "I don't know" drops "too easy" on a check or probe. "Just explain it" on a prediction keeps it: it asks for the short version, which is the point. "Too hard" is always kept.
- **A mark on a prediction carries to its check.** A prediction writes no evidence, so it can't be a test-out source. Instead, its mark preselects the same claim's check draft ("Pace · Too easy", cleared with one click). Asking to go faster always visibly does something. This uses no new state, because the mark already lives in the draft.
- **On an old goal,** "Too easy" only shortens the explanation, since the test-out is tree-only. The item is the same; its effect is smaller.

**One footnote under the marks:** "Applies from your next step." The card's own escape actions are already in view, so the menu doesn't repeat them.

A mark opens no new path: no card is left half-answered, and nothing gets around the recheck limit.

**Code-written lines** go in one new field, `Card.framing`. §3's Measure line uses it too, so every such line renders the same way and survives a restart.

### Too hard

**What the tutor sees.** It reaches the tutor through §2's sentences: `formatAnswer` prints "Marked: too hard". That covers ordinary misses on checks and Teach probes, predictions, and the final task, which is graded like a check.

**A code-settled "I don't know" on a Teach probe** goes through `answerCard`, ladder probes included. Today it queues `continue` without the answer, so the mark would be lost. Now:
- the evidence row gets `felt` and the milestone `targetId`;
- the next `teachJob` gets one note: "They said 'I don't know' and marked it too hard: keep the explanation small."

**Optional test-outs are skipped.** If the latest check or probe evidence in this milestone attempt is marked too hard:
- `probesFirst` returns false, and the "too easy" probe can't fire;
- a ladder probe can still come (it checks a step the learner only clicked through), and its card carries a code-written line: "Checking a step underneath first."

**The mark is visible.** The next card carries a code-written line, "Smaller steps for this one.", once. That happens only if:
- it's a non-target Teach card;
- it isn't a target's check step or a ladder probe;
- the turn just before it carried the mark, through `ctx.answered`'s `felt`, or through the `continue` input of a code-settled "I don't know".

A prediction writes no evidence row, so the card right after a too-hard prediction gets the line this way too. A fresh milestone task after a miss never gets it: the repair was smaller, but the task isn't.

### Too easy

It does two things:
1. **The tutor keeps the next explanation short,** after a held check or a prediction (§2).
2. **The next new idea opens with a test-out question instead of a lesson.** That's code, inside `nextTeachStep`, at the `probesFirst` point, in tree goals. It runs only where `probesFirst` wouldn't already ask a probe, so it never takes credit for one.

**The source.** The latest check or probe evidence in this milestone attempt:
- held;
- not on a target;
- marked `felt = easy`.

"In this attempt" means `target_id` is this milestone, and the row came after both `measured_at` and `attempt_from`. A held probe marked too easy counts too. So a learner who keeps marking keeps testing out, one step and one pass at a time. An unmarked probe that passes ends it.

**Eligible.** The next claim qualifies if it is:
- not on a target, and not known;
- in the active branch;
- without verdict evidence in this goal.

Claims Measure found missed are always taught, and so are claims already attempted. A learner who skipped Measure can opt in this way.

**The outcome is settled in the same commit as the source.**
- The step after a grade is chosen in the same turn (`nextClaimInstruction`). So the grading job records the mark's outcome on its own evidence row, inside `afterCommit` (`commitJob`'s transaction):
  - `opt_in = <the probe's card id>` when that turn asked the opt-in probe;
  - `opt_in = 'lapsed'` otherwise: a return to a parent comes first, or a ladder probe, a target, an ineligible claim, or a pause.
- So the outcome is never left unset. A discarded turn discards both the source and its outcome, and a Stop that keeps a shown card commits both.
- No later step can wake an old mark.

**Validating the probe it served.** `nextTeachStep` tags each probe with a reason (`ladder`, `measured` or `easy`), so a `probesFirst` probe is never taken for an opt-in.

An opt-in probe is validated differently before and after its job commits:
- **Before commit**, while the turn is finishing: `isStaleCard` passes `running.jobId` and the card's id to `isProbeStep`. The job's pending selection then counts, so the probe is the open card throughout, and an unrelated set-aside doesn't delete it.
- **After commit:** `isProbeStep(goalId, claimId, null, openCardId)` treats the source as active only when its `opt_in` equals this card's id, and the card is still in the same attempt and plan. Any new step is chosen without an `openCardId`, so a spent or lapsed mark never revives.
- **The predicate, in one line:** the opt-in branch fires only when the source's `opt_in` is null (possible only inside the grading job) or is the id of an unanswered probe card on that same claim. A `lapsed` source never fires.
- **If the source grade is undone in the same commit** (the learner marked it known, or set it aside, during "Finishing up"), the commit guard strips the probe and the step is queued in that commit (the one rule).

**Outcomes.** A pass makes the claim known. A miss teaches it. Probes don't count towards `checkAttempts`.

**Visible.** The probe's `framing`: "You marked the last one too easy, so this one starts with a question." When nothing qualifies, nothing is shown.

**No standing fast mode.** Each mark spends itself on the next step. A standing mode would keep skipping lessons after the learner stopped finding them easy.

### I know this already

This is an action, taken at once: the learner's own call that a question tests something trivial to them. No proof is asked for.

**`engine.knowFromCard(chatId, cardId)`** is synchronous.

**Checks.** It refuses unless the card is:
- the engine's open card (`openCardId`);
- about a single claim;
- in Measure or Teach;
- not a target (`isTarget`);
- in a chat with nothing running or queued.

**Then, in one transaction:**
- **The evidence:** `self_reported`, with the same shape as the Plan's "I know this" (`app.ts:331`): `cardKind` null, so `isKnown` counts it.
  - `targetId` is the current milestone, and the card stores the evidence id.
  - A new `origin = 'card'` keeps the written bar across goals. The same idea can be a prerequisite here and a target in an older goal, so target-reach checks (`isReached`, historical outcomes, reopen checks) ignore card-origin self-reports. The Plan's own taps behave as today.
- **The Practice slot:** one is added if the claim has none, and the card stores `createdSchedule: true` when it added it.
- **The card:** closed with the server-owned `answer.knownAlready: true`, and no verdict. `knownAlready` isn't in the `chats.answerCard` input schema, and `answerCard` refuses it too.
- **The follow-up,** queued durably. Its input carries the card's id (`fromCard`), and Retry keeps it, so a retried follow-up is still recognised:
  - **Teach:** `{ type: "continue", known: cardId }`. `currentClaimId` is kept, so `nextTeachStep(after = this claim)` still returns to a parent whose premise this was. The job's note: "They marked ‹claim› as already known; go on."
  - **Measure:** the bracket and any due probe are recomputed. Then it queues `{ type: "next", after: "known", cardId }`, whose job text reads "They said they already know ‹claim›". Or, when `plan.done`, it takes the same `finishMeasuring` transitions as "I don't know". `after` is stored with the input, and old rows read as `dontKnow`.

It doesn't go through `claimRetired`, which would delete the card or stall.

**Measure's reading.**
- **The search:** the claim is known, so `neededClaims` stops at it. Shared premises stay open through any other path that still needs them.
- **The budget:** the shown card counts towards the six questions while its tap stands. An undone tap frees its slot, so a misclick costs nothing. Tapping, undoing and tapping again can therefore show more than six cards. That's intended: only standing taps and clicks use the budget. The card header and the planner share one helper for "asked", so they agree. A due written probe still comes before the six-click limit.
- **The turn tally:** the card is left out of it at every position, and out of the per-claim click index.
- **The written probe:**
  - The claims of this milestone's measure cards that have an unrevoked `knownAlready` form a set. It's passed to `probeDue` as its own argument, as `probed` is.
  - A tapped direct part counts like a placed one, but only while it's still known: a Practice miss since the tap removes it. `placed` itself is never set, because it also drives `branch`, `ladderProbes` and the Plan view.
  - The probe job's text says they *reported* knowing a part ("their answers so far show" would overstate it).

**Undo: `engine.unknowFromCard(chatId, cardId)`.** It's offered on the closed card, while the card's milestone is still the current one and the goal isn't done.
- The milestone is read from the evidence row's `target_id`, because Teach cards don't store one.
- Anywhere else, the Plan's own "Undo I know this" applies, with its scope. When it revokes a card's tap, it runs the same repair as steps 3–5, so an open card made stale by it is handled too (the one rule).

1. **Revoke, don't delete.** It sets `revoked_at` on the one evidence row the card stored, so history (`historyAsOf`) stays true. It's idempotent.
2. **The Practice slot:** removed only if `createdSchedule` is set, the slot is unchanged, and no other evidence supports the claim.
3. **If the tap's follow-up (the job whose input has `fromCard`) is still queued or running,** it's superseded, and a superseded turn deletes the card it asked. If it failed or was stopped, it's retired, so Retry no longer offers it. Either way, Undo then queues `continue` from the committed state:
   - In Teach, the `after` cursor is cleared, so plan order puts the claim back before anything that rests on it.
   - In Measure, `continue` routes to the measure job without claiming an "I don't know", and the search reconsiders the claim.
   - A job grading a *later* answer is never touched: only the `fromCard` job is.
4. **If the follow-up has already committed,** the tap is just revoked, and the one rule applies to the open card:
   - If the open card is now stale (a probe the tap made due, or a probe that now comes after the claim in plan order), it's removed and the next step queued.
   - If that stale card belongs to a job that is still running, the job's own commit strips it and queues the next step, so nothing is queued twice.
   - Otherwise the card on screen stays, and the claim comes back in order from the next step.
5. **If the tap itself ended Measure** (`finishMeasuring` committed), the stage stays where it went, forward only. The claim comes back into the plan, and step 4 applies.

**What the card shows.** `chatView` projects whether the card's evidence row is revoked:
- while the tap stands: "You said you already know this · Undo";
- once undone, whether from here or from the Plan: "Marked known, then undone".

`recap` reads the same projection.

**No toast.** The closed card itself reads "You said you already know this · Undo", right where the learner acted. A toast would add a second Undo that could race the first, plus a new Toaster mode. Add one only if testers lose the inline Undo once the transcript scrolls.

**Honesty.**
- The claim shows "you said" in the plan.
- Practice tests it soon. A miss there makes it unknown again.
- The milestone's written check still decides "reached".

**Evidence:** learner control of pace (flOw). Self-report is known to be noisy (du Boulay et al.), which is why the safety net is Practice and the written milestone, not a confirmation step.

## Later, only if the data says so

- **Code-graded plain Measure clicks.** It would cut the verdict delay from ~8 s to under 100 ms. It would need:
  - a server-only `correctChoice` on `ask`;
  - a `picked` input;
  - a human audit of every key in a rollout set.
  - Worth it only if the measured answer → verdict time, or tester debriefs, put Measure waits ahead of the checks.
- **Lesson shape** ("one concrete case, then the rule"), if §1 works and lessons then look like the bottleneck.
- **Accepting an answer during "Finishing up",** if `duringFinishing` inputs are common.
- **A provisional verdict badge,** from pending card updates.
- **Practice** reading confidence, and the pace menu on Practice problems.

## Cut, with reasons

| Cut | Why |
|---|---|
| Timing-based "guessing" | In Measure an unplaced pick counts as a miss, so fast experts would be taught what they know. Per-learner baselines over unique LLM items aren't validated: Wise & Ma used per-item norms across test-takers. |
| Splitting the job commit so the verdict shows sooner | It breaks atomic grading, Retry and supersession. |
| Answer keys and instant feedback on Teach checks | Feedback before submit leaks the answer. A key can disagree with the grade, which reads the reasoning. |
| A `supportLine` function with grade intents | The same three behaviours fit in prompt sentences (§2). The tutor already sees confidence and code's next-step instruction in the same reply. A replay gate over ~10 checks couldn't fail. |
| Harder checks on "too easy"; automatic fading after confident passes; a standing fast mode | A harder check spends the recheck budget on a higher bar. Fading would fire on most steps, since confidence 5 is the norm. A standing mode keeps skipping lessons after the learner stops finding them easy. |
| "I know this" on milestones and the final task | They're reached by doing their task (the goal-tree rule). Dropping a milestone covers "I don't need this". |
| Always-visible chips under the confidence scale (rev 6) | Replaced by one icon in the header, which keeps the card clean, as `conversation.md` asks. |
| Forced cold probes the learner didn't ask for | They break "beginners and skippers are always taught". |
| Step count; milestone pulse; next-time note; focus mode; prefetching | The count moves both ways (parking, reopened ladders). The pulse misses mid-milestone exits and is tone-deaf on a stuck card. The milestone card already says what's next. Nothing shows the sidebar distracts anyone. Waits aren't the problem. |
| Visible timers; webcam or keystroke mood detection; streaks, points, praise; cliffhangers for memory | Time pressure works against flow. Keystroke detection isn't supported for short answers. Streaks, points and praise break the spec's tone. The Zeigarnik memory effect failed replication (ratio 0.99). |

## How we'll know

Comparisons are within each tester, Phase 1a against 1b:
- **Engagement:**
  - The primary measure is time from a card being answerable to the first meaningful input on non-target checks. Inputs during "Finishing up" are recorded separately.
  - Also: the share of checks started and answered in the same session, and the share asked with choices. Answer modality should hold steady.
  - Target checks are reported separately.
  - Every figure is reported with its denominator.
- **Return:** after a resume cue, the share answered within that return.
- **Learning guardrail** (the §1 revert rule): first-attempt milestone check passes, with a minimum sample; Practice recall on §1 ideas if any exists; the share of non-target checks asked with choices.
- **Measure:** answer → verdict rendered, and the rate of `partial` grades rejected by the guard.
- **Pace menu:** taps per item per session, the "too easy" probe pass rate, "know" claims missed at their first Practice review, and undos. If "know" claims fail their first review more than half the time, the menu line changes to set expectations; the option stays.
- **Not a success metric:** answers per session or session length. Shorter cards raise them on their own.

**Tester debrief** after 1b, in person, about one specific card each:
- On this card, were you absorbed, or watching the clock?
- When did you stop, and why?
- After you used Pace, what did you expect the next step to do, and what happened?
- Did you find "I know this already" when you wanted it?

The Pace questions are asked after the testers have used Phase 2, with how many found the control and how many used it.

For the debrief, a short screenshot sequence shows the control working: a mark, the next step with its visible line, and "I know this" with its inline Undo.

## Tests

**§1 and §2, prompts:**
- the wording is checked with a `live-run.ts`-style script that plays planted answers before and after;
- deterministic behaviour (the guard, Phase 2, Stop and stalls) uses the scripted-provider engine suite in `engine.test.ts`;
- a short check that's right in what it asked isn't graded partial;
- a probe answer that misses part of its claim is still graded partial;
- "too hard" on a missed check gets the small-repair line;
- a confident miss gets a named wrong picture;
- a guess gets a smaller repair;
- a first confident slip doesn't get novice scaffolding.

**§3, the guard:**
- a plain click graded `partial` is rejected, and `correct`/`wrong` pass;
- after a rejected `partial`, a right pick is regraded `correct`, never `wrong`, on Measure cards and Teach choice checks alike;
- a click with a reason can still be `partial`;
- a rejected `partial` followed by a valid retry writes one evidence row and advances the search once;
- Measure's budget and bisection are unchanged (the existing exhaustive fixture in `measure.test.ts`).

**§0, the views:**
- no ungraded card carries `modelSolution` or rubric criteria;
- the goal view never carries `capstoneRubric`;
- the flags drive the guess zone and the ", a guess" label on milestone checks.

**§5, the resume cue:**
- checked only at mount, visibility or focus, never on a periodic reload;
- shown only when the card's latest event of any kind is 30+ min old;
- never after a quick hop;
- shown after a quit (no `left` written); a card with no recorded exposure gets no cue;
- checks only, with no age and no statement;
- the link is left out when there's no lesson text in the message.

**Phase 2, the one rule:**
- `knowFromCard`, Undo (card and Plan) and the commit guard never leave a stale open card without a queued step;
- a stale card owned by a running job is left to that job's commit, and nothing is queued twice;
- in Measure, a commit with no open card and an unfinished plan queues the next step;
- every write commits with its job row, and queue entries and events are published after the commit.

**Phase 2, the menu:**
- what each card kind offers, per the table:
  - the icon is hidden on Measure's written probe, on Practice and on answered cards;
  - old-goal targets get the target rows (`isTarget`);
  - a Measure card shows one item;
- the mark is kept in the draft, sent as `felt`, shown on the button and the answered card, and printed by `formatAnswer`;
- "I don't know" drops "too easy" on a check or probe, "Just explain it" keeps it, and "too hard" is always kept;
- the footnote matches the card kind;
- focus:
  - after Esc or picking a mark, A–D, 1–5 and ⌘↵ work;
  - an outside click on the composer leaves focus there;
  - unlock while the menu is open doesn't steal focus;
  - the arrow keys skip disabled items;
  - after "I know this" from the keyboard, focus is on the inline Undo until the next card unlocks, then on that card;
  - a menu opened during "Finishing up" stays open through streaming and unlock, and the newly enabled item can be picked;
  - a prediction marked too easy preselects its check's mark;
- a sequence of screenshots: a check, a prediction, a Measure card, a milestone check, the final task, and a closed "I know this" card with its Undo.

**Phase 2, "too hard":**
- a code-settled "I don't know" on a Teach probe (ladder included) writes `felt` and the milestone `targetId`, and the next job carries the note;
- after a too-hard mark:
  - the next new claim is taught, not probed;
  - a ladder probe that still comes carries its line;
  - the next Teach card carries "Smaller steps for this one."

**Phase 2, "too easy":**
- a held check marked too easy opens the next eligible claim with a probe carrying its line;
- a held probe marked too easy opens one more, and an unmarked pass doesn't;
- the source row's `opt_in` is written in the same commit as the source:
  - it's the probe's id, or `lapsed`;
  - a parent return, a ladder probe or an ineligible claim leads to `lapsed`, and a restart with no grade in between doesn't revive it;
  - a discarded turn discards both;
- while the grading job is finishing, the probe is the open card, and an unrelated set-aside doesn't delete it;
- after the commit, the same probe is still the open card, across an unlock and a restart, and `answerCard` accepts the answer;
- a `lapsed` source never fires;
- a `probesFirst` probe is never recorded as an opt-in;
- marking the source known during "Finishing up" strips the probe and continues;
- a right guess (confidence 1–2) marked too easy isn't held, so nothing triggers;
- it doesn't fire where `probesFirst` would probe anyway;
- it never crosses a milestone or attempt;
- `checkAttempts` is unchanged, and old answers without `felt` parse.

**Phase 2, "I know this already":**
- **In Teach:**
  - the evidence has the Plan's shape, with a Practice slot;
  - the card closes with `knownAlready`;
  - `continue` is queued, and a premise's parent is returned to.
- **In Measure:**
  - `next` with `after: "known"`, whose job text names the claim;
  - knowing the last open claim runs `finishMeasuring`;
  - with two targets, the turn tally is unchanged by the tap, and the budget counts it while it stands;
  - a tap on one of two direct parts (the other still unknown) makes the written probe due, including on question six, and the probe job says "reported";
  - the exhaustive bisection fixture holds with self-reported claims.
- **Refusals:**
  - a target;
  - a card that isn't the open card;
  - a card about several claims;
  - a running or queued job;
  - `knownAlready` sent from the client.
- **Undo:**
  - while the follow-up is queued or running, it's superseded and `continue` runs; in Teach the claim is taught before what rests on it, and in Measure the search reconsiders it;
  - after the follow-up has committed:
    - a probe the tap made due is removed and the next step queued;
    - a still-valid card stays;
  - after the tap ended Measure, the stage stays put;
  - a job grading a later answer is never touched;
  - it's refused on a card from another milestone or a done goal;
  - it's idempotent;
  - history keeps the revoked row;
  - only a slot the tap created is removed;
  - the undone tap frees its question slot;
  - the card and `recap` show it undone, including after a Plan undo;
  - after a failed or stopped follow-up, the follow-up is retired and `continue` runs;
  - during a Retry of the follow-up, `fromCard` is still recognised;
  - a Plan undo of a card tap while a probe it made due is open removes the probe and queues the next step;
  - undoing the second-to-last click updates the header's question count;
  - after a Practice miss on a tapped part, that part no longer makes the probe due;
- **Interruptions:** a Stop, or a restart, after acceptance keeps the tap and resumes from the committed state.
- **Across goals:** a claim that's a prerequisite here and a target in an older goal: a card tap here doesn't reach the older target, and a Plan tap behaves as today.
- **Focus:**
  - after Undo, focus is on the surviving or replacement card.
- **"Too hard":** the "Smaller steps" line shows once, on the next non-target card, including after a prediction, and never on a fresh milestone task.
