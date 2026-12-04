# Plan: show the subject, agree the slice, and say what "reached" means (revision 6, built 2026-12-04)

## Why

**What happened.** In chat 01M90242XADZX505WJYAY89CXH the learner asked to "learn about UI/UX design from a swe point of view so that my apps can look like someone with taste and skill designed them".
- The draft reused 8 existing ideas.
- No one told them what the subject covers or what was left out, or asked whether this slice was what they meant.
- After 4 clicks (the right answer was A every time), 2 written probes and 1 check that mirrored the lesson's example, the goal was "reached".
- It never touched typography, color, layout, component states, accessibility, forms, motion, UX writing, design tokens or process.

**Their question:** "I reached a goal: do I know a small portion, or did I achieve my objective?" Lati can't answer that, because it never wrote the subject down.

**LearnHarness** (we read its source; nothing was copied) surveys the field privately and never shows it. It has no "done" state. It does present its plan, explains where it starts from, and waits for agreement.

## The idea

1. The subject is written down as a few **areas** before anything is built.
2. The learner agrees on the slice: up to 3 areas, each with a skill they'll show.
3. The plan is built for that slice only.
4. "Reached" is stated in those skills, judged as of when the goal closed, with the rest of the subject beside it.
5. Any other area is one click from becoming the next goal.

## Walkthroughs

**The reported goal.**
1. **Map.** A `scope` job maps the goal.
   - The subject is "UI/UX design for developers".
   - It has 9 areas, each with a one-line description: Hierarchy & spacing ("what's noticed first and what belongs together") · Typography · Color · Layout & grids · Components & their states · Task flow & usability · Forms & feedback · Accessibility · Design tokens in code.
   - The suggested ones are Hierarchy & spacing, Typography and Color.
2. **The scope card.**
   - It shows the subject and "Pick up to 3; the rest can be your next goals."
   - All nine areas are listed with their lines, and the three suggested ones are ticked.
   - The learner unticks Color, ticks Components, and presses **Build my plan**. Or they type "swap color for components, then go", and the scope job confirms that choice (§1).
3. **Build.** The draft job builds one target per chosen area.
   - Each target's claim is the skill's content.
   - Its `canDo` is the same claim phrased as something to do.
   - Typography's claim: "Readable type uses a few sizes from one ratio, with weight and line height doing the rest".
   - Its `canDo`: "Set a screen's text with a few sizes from one scale, using weight and line height for the rest".
   - Measure follows, as now.
4. **The plan card.**
   - "You'll be able to:", followed by the three skills.
   - One line made by code from Measure: "Your answers placed you at Visual hierarchy and Spacing; teaching starts at Type scale and builds up to these."
   - "12 ideas to learn", which expands to show the teaching order.
   - **Start** and **Change the scope**.
5. **The transfer check** comes in its own step after the lesson (§6).
   - It asks: "Here's a settings screen with seven text styles at 11–28px, all regular weight, tight line height. Restyle its text: which sizes, which weights, what line height?" It asks for exactly what the claim holds.
   - An answer with four sizes from one ratio but nothing on weight or line height is graded `partial`, so the target isn't reached. Teaching repairs what was missed, then a fresh check follows.
   - An answer covering all three is graded `correct`.
6. **Done.** The done card is a live footer.
   - **Skills.** Each skill is listed with how it was shown, as of when the goal closed: "in writing", "you said you know it", "already yours" or "still to crack".
   - **Areas.** Then the subject's areas:
     - ● this goal;
     - ✓ "reached in an earlier goal" (hover shows the skill);
     - ○ every other area, each with **Make this my next goal**.

**A narrow goal** ("why is the sky blue") maps to exactly 1 area. There's nothing to choose, so Lati confirms on its own, and the plan card shows the area as a chip with **Change the scope**. Two or three areas still get the card, because otherwise the learner is never asked.

**The learner's finished UI/UX goal**, from before this change, gets **Map this subject** (§5). Its done card then lists its two old targets as skills, by claim name, and all nine areas as ○.

## 1. Map, then build

**The scope job's tool: `set_scope({ subject, areas, suggested })`.**
- `subject`: 2–6 words.
- `areas`: 1–10 entries, each with an `id` (slug), a `name` (2–5 words), a `line` (one sentence) and an optional `aim`.
  - The prompt asks for 4–10 areas when the subject is broad.
  - Code checks only the 1–10 range and that the ids are unique.
  - `aim` is a note on what the learner wants from that area ("responsive type, not print"). The draft builds that area's target for it. Typing "make typography about responsive type" while the card waits re-maps with the same ids and that `aim`, so a skill can be revised without leaving the picker.
- `suggested`: 0–3 distinct ids, all from `areas`. It's 0 only when everything is already reached in the line; the card then shows nothing ticked and says "Everything here is already reached in this line."

**In a line (§3), the prompt says:**
- don't suggest areas already reached in this line;
- keep the line's subject and area ids, unless the learner asks to change the subject.

**Confirming by typing.** The scope job also has `confirm_scope({ areaIds })`, for a message that clearly picks ("just typography", "looks good, go").
- It goes through the same checks as the card's button.
- It takes effect when the job commits, so an aborted turn confirms nothing.
- It can't be called in the same turn as `set_scope`.

**Prose.** The scope job doesn't stream text. If it ends without calling either tool, its text is shown: that's an answer, or a clarifying question, as today.

**The scope card.** It's a message part `scope` carrying a snapshot: `{ revision, subject, areas, suggested }`.
- Only the part whose revision is the goal's current, unconfirmed one is interactive. Older parts are read-only.
- ✓ on areas already reached in the line is drawn live from §3, not frozen in the part.
- Areas are toggles, up to 3. **Build my plan** confirms.
- While the card waits, the composer's placeholder reads "Or say what to change…". There's no separate button.

**Typing while the card waits (state b).** A message runs the scope job with the current snapshot and the message. The job does one of three things:
- **answers:** no tool is called, so it's a side question, and the card stays;
- **re-maps:** `set_scope` bumps the revision and posts a new card;
- **confirms:** `confirm_scope`.

**Auto-confirm.** Only when the map has exactly 1 area, and it's suggested. The map's commit confirms in the same transaction and enqueues the draft job; no card is shown.

**Confirming.** This covers both the card's button (`goals.confirmScope({ goalId, revision, areaIds })`) and the scope job's `confirm_scope`. The checks run in this order:
1. Already confirmed at this revision with the same ids: return ok (idempotent).
2. Already confirmed with other ids, or the goal is past `draft`: refuse with "Already building your plan."
3. Stale revision: refuse with "The scope changed; pick again."
4. Busy: refuse. The exception is the scope job confirming from inside its own turn.
5. Not 1–3 distinct current ids: refuse.

Then, in one transaction, it:
- saves `chosen`;
- sets `confirmedAt`;
- retires failed scope steps;
- enqueues the draft job.

The goal's title (the learner's request, which the tutor works from) is never overwritten. The map and the done card show the chat's title, which the learner can rename.

**Revisions are fenced.**
- **Where the revision lives.** `goals.scope_revision` (integer, default 0) is stored outside the scope JSON.
- **Change the scope** (from Measure or the plan) runs today's rescope cleanup and returns to state (b):
  - the subject and areas stay the same;
  - `chosen` and `confirmedAt` are cleared;
  - the revision goes up by one;
  - the goal stays in its line;
  - a new `scope` card is posted at the new revision. That includes a goal that auto-confirmed and never had one.
- **Leaving the line.** A re-map (`set_scope`) that changes the subject, or drops one of the line's area ids, gives the goal its own line.
- **Jobs carry their revision.** Scope and draft jobs carry `{ revision }` in their `JobInput`, so it survives in the queued job row.
- **Stale work is retired.** At commit, inside the commit transaction, a job whose revision isn't current is discarded as retired. A Retry carries its own revision, so a stale Retry is retired too.

**The draft job.**
- **New target fields.** `add_draft_tree` targets gain:
  - `area`: one of the chosen ids;
  - `canDo`: the target's claim phrased as something to do. It's the same skill the check grades, and it isn't a giveaway.
- **Code refuses a tree when:**
  - its targets don't cover each chosen area exactly once; or
  - two targets are the same claim.
- **Prompt:**
  - "Reuse a claim when the slice needs it; never shrink the slice to what already exists."
  - "Write the one-line intro after add_draft_tree succeeds."
- **Prose.** Text written before `add_draft_tree` succeeds is neither streamed nor kept.
- **No clarifying question.** A confirmed draft can't end on one: if `add_draft_tree` isn't called, the step fails with Retry.

**Already-known targets.** A reused target that's already known counts as reached (today's rule).
- If every chosen target is already known, Measure ends straight in done; `finishMeasuring` already does this.
- The done card then shows those targets as "already yours", and every ○ area offers **Make this my next goal**.
- The prompt and the ✓ marks on the card make this rare.

## 2. State

**Migration 12 adds:**
- `goals.scope`: JSON `{ subject, areas: [{ id, name, line }], suggested, chosen, confirmedAt }`, or null.
- `goals.scope_revision`: an integer.
- `goals.line_id`: null for existing goals. Null means "its own line".
- `goals.check_due`: a claim id or null (§6).
- `goal_claims.area` and `goal_claims.can_do`, on target rows. They cascade with the claim.

**The `draft` stage:**
- **(a) `scope` is null:** a start or a message runs the scope job.
- **(b) `scope` is set but not confirmed:**
  - a message runs the scope job (§1);
  - `resumable` offers no Continue.
- **(c) Confirmed, with no tree yet:** the draft job runs. A message meanwhile runs as a side question (`chat`).

**Reload.** The card is drawn from its part. It's interactive only if it's current and unconfirmed.

**Legacy goals** (no scope, past `draft`) behave as today, except for §5.

## 3. Lines

- **Make this my next goal** creates a goal with the same line. Its `line_id` is the source goal's `line_id`, or the source goal's id when that's null. The new goal copies `subject` and `areas`, has the clicked area suggested, posts its `scope` card at revision 0, and starts in state (b), with no scope job. Its chat is named "⟨subject⟩: ⟨area⟩". Its goal title (what the tutor works from) is "⟨subject⟩: ⟨area⟩ — ⟨area line⟩".
- **When an area counts as reached in the line:** a finished goal in the line has a target for that area (a `goal_claims.area` row that still exists), and that target was reached as of the goal's close, in writing or by "I know this". A set-aside or deleted target doesn't count.
- **Deleting a goal** leaves the others in its line intact.
- **The word "covered" never appears.** The UI says "reached in an earlier goal", with the skill on hover.

## 4. The plan card and the done card

**The plan card.**
- "You'll be able to:", then each target's `canDo` ("already yours" if known).
- One line made by code, saying what Measure established and where teaching starts. It works in the spirit of LearnHarness explaining its starting point.
  - With ideas placed: "Your answers placed you at ⟨placed names⟩; teaching starts at ⟨first idea⟩ and builds up to these."
  - With nothing placed: "Teaching starts from the ground up."
- The ideas in teaching order, expandable.
- **Start** and **Change the scope**.
- Legacy goals keep today's card.

**The done card** is a live footer while the stage is `done`, so old goals get it too.
- **Evidence is read as of the goal's close** (`reachedAt`, as the burndown does):
  - **"in writing":** a written pass reached it;
  - **"you said you know it":** "I know this";
  - **"already yours":** the evidence in force at close that leaves it reached was there before the goal was created, with no miss since. A target held, missed during the goal, then passed in writing here reads "in writing";
  - **"still to crack":** set aside at close.
  - **A legacy goal closed by a choice check** reads "checked with a quick answer (before this change)", which is what happened.
- **Fallbacks.**
  - Without `canDo`, the skill falls back to the claim name.
  - If every target was set aside, the heading becomes "This goal ended with work still to crack".
  - If no targets are left (all deleted from the map), there's no skills list, only the areas.
- **Areas.** ● comes from the goal's surviving target rows, drawn with its skill inline ("Typography · set a screen's text with…"), so the slice's size is plain. ✓ and ○ come from §3. **Make this my next goal** appears on every ○ area.
- **Practice this goal**, as today.

The goal panel shows only a subject line ("UI/UX design for developers · 3 areas in this goal"), not a second list.

## 5. Map this subject (finished goals without a scope)

- **The button.** A finished goal with `scope = null` shows **Map this subject** on its done card.
- **What it runs.** It enqueues `{ type: "map", revision }`, and is refused while the goal is busy or already has a scope.
- **The scope job** runs as in §1, except that it can't end on a clarifying question: without `set_scope`, the step fails with Retry.
- **The result** is saved as confirmed, with `chosen: []`. Nothing is placed: the old targets show as skills by claim name, and every area shows as ○.

## 6. Harder to reach than one lucky check

**Shuffled choices** are built. The tool says never to refer to a choice by letter or position.

**Prompt lines:**
- **Probe and check:** "Describe the situation; don't list the problems for them to fix."
- **Grading:** "A written answer that misses a part of the claim is `partial`." A partial on a target counts as a miss.
- **Teach:** a target's check is a fresh, realistic task in the goal's own setting that asks for what the claim holds, not a variant of the lesson's example.

**Code: a target's check comes in its own step, after the lesson.** This applies to targets only; Teach handles a target in two steps.
1. **Explain.**
   - The teach job explains the target. A predict first is fine, and the predict's resolution counts as the explanation.
   - It may end with no card once the explanation is written (the `textSinceGrade` rule).
   - `toolAsk` refuses a check on the target in this job.
   - `goals.check_due` is set to the claim id in the commit of an explain (or repair) job that ends with no open card on the target. A job that ends on an open predict stays an explain step: the predict's resolution comes in the next explain job.
2. **Check.**
   - While `check_due` is set, the next teach job (`{ type: "continue" }` sees it) is a check step.
   - It allows no teaching prose and no predict, and it must `ask` one check on the target. The `textSinceGrade` rule is waived.
   - `check_due` clears in the commit that saves that check card, so an aborted step leaves it set.
   - Text the model writes in a check step is dropped silently, not treated as a failure.
   - `resumable` offers Continue while a check is due, so a failure or a restart lands on the same step.

**After a missed target check,** today's branches run as now (a ladder probe, a proposed premise, or setting it aside), with `check_due` left null. When the target is the current step again, it goes explain, then check.

**`check_due` also clears** when the target is marked known or set aside, deleted from the map, or the scope changes.

Premises keep today's single-job cycle.

## 7. Tests

- **Map.**
  - Validation: ids are unique; `suggested` has 1–3 distinct ids, all from `areas`.
  - Prose is hidden unless no tool is called.
  - Auto-confirm happens only with 1 area.
  - In a line, ✓ areas aren't suggested and the area ids are kept.
- **The card and confirming.**
  - Only the current revision is interactive.
  - The check order holds (idempotent, then already confirmed or past draft, then stale, busy, ids), through both the button and `confirm_scope`.
  - A confirm racing a re-map builds nothing old.
  - A message in state (b) answers, re-maps or confirms.
- **Revisions.**
  - A stale scope or draft commit is retired.
  - A stale Retry is retired.
  - Change the scope keeps the areas and the line.
  - Change the scope posts a new card, even after auto-confirm.
- **Draft.**
  - Each area is covered once, and duplicate target claims are refused.
  - Text before `add_draft_tree` is dropped, and the intro after it is shown.
  - A confirmed draft can't end on a question.
  - A slice that's all already known ends in done.
- **Lines.**
  - The next goal copies the scope into state (b).
  - A subject change leaves the line.
  - Only reached targets that still exist count.
  - Deleting a goal keeps the line.
- **Cards.**
  - The plan card leads with the skills and the starting-point line.
  - The done card's evidence is judged as of close, so a later miss in Practice doesn't change it.
  - The all-set-aside, no-targets and legacy choice-check cases work.
  - Every ○ area gets the button.
- **Map this subject.**
  - It's refused when busy or already mapped.
  - It can't end on a question.
  - It saves `chosen: []`.
- **Teach.**
  - The explain step can end without a card, and can't check the target.
  - The check step asks only a check (no prose, no predict, no `textSinceGrade` wait).
  - `check_due` survives a restart, isn't set after an open predict, and clears on know, set-aside, delete and rescope.
  - A missed check takes today's branches, then explain, then check.
  - Premises are unchanged.
- **Replay before calling it done.** Re-run chat 01M90242's goal text through the new map and draft prompts. Check that:
  - it maps the subject wider than the old draft did;
  - each target's tree holds the prerequisites its `canDo` needs;
  - its check asks for what the claim holds, without mirroring the lesson.

## Not doing

- Percentages, fractions, per-area mastery, or the word "covered".
- Areas as graph nodes or topics.
- Matching goals by subject text.
- A free-text note, a redraft on each toggle, a "Change…" button, a typed "start over" reset, overwriting the goal's request on confirm, or a verbatim-overlap leak check.
- Placing old targets into areas for legacy goals.
- A special plan-card state for an all-known slice; done already covers it.
- A second area list in the panel.
- Web research at map time.

## As built

Built as specified, with one deliberate difference:
- **Targets per area:** code requires every picked area to have at least one target, rather than exactly one. With a single picked area, a target given without its area defaults to it.
