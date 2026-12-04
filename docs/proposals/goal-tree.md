# Plan: one ambitious goal, shown as a tree you can read (revision 5, built)

> Built 2026-12-04. Where the build differs from the text below:
> - The adapter is the read itself. `repo.goal()` returns a tree goal's `stage` as its step: draft, measure or teach for the current milestone, teach on the final task, or `paused`. So every existing check of `stage` (about 54 of them) runs per milestone without being edited. `updateGoal` refuses to store anything but draft, teach and done on a started tree goal. There's no separate `lifecycle()` function and no lint test: there's nothing left for one to catch.
> - The final task's skill criteria are written by code: one per reached milestone, grouped in order past six. The tutor writes only the tradeoff, once.
> - `attempt_from` scopes check attempts and proposals. Parks are scoped by the borrowed-idea rule, so a borrowed idea is never parked.

This replaces the "pick up to 3 areas" design in goal-scope.md, which is built but not committed. §12 says what is kept from it.

## Why

The owner, after trying the areas design:

> "Goals should be something ambitious, and can be multiple ideas depending on each other. I'd like a tree-like plan with a list of ideas nicely laid out, so you can see that when you learn this, understanding it unblocks these three new things, and ultimately the goal is knowing the whole thing and how it connects."

**What's wrong with the areas design:**
- it chops a subject into 3-area goals;
- the plan is a flat list;
- "reached" never means "I understand this subject and how it fits together".

**LearnHarness** (read for behaviour only, nothing copied) draws its plan as a layered dependency diagram, laid out with dagre. It has one plan per session and no goal that spans weeks.

## The idea

A goal is a whole subject, made of three layers.

- **Capstone.** The goal's top claim. It's learned last, through one written synthesis task graded against a rubric.
- **Milestones.** The big parts of the subject. Each has a skill line (`canDo`) and 2–3 preview lines, and some come after others. The outline suggests up to 10; the learner can add more.
- **Ideas.** Each milestone's branch of claims. A branch is drafted when its milestone starts.

You see the whole subject on day one. Each branch is drafted when you reach it, so it's grounded in where you are by then.

## 1. Making a goal

The click budget is: type the ambition → **Start** → the first question.

1. **The outline job** (`add_goal_outline`). It writes the capstone (name, statement, `canDo`) and the milestones: name, statement, `canDo`, 2–3 preview lines, and which milestones each comes after.
   - **Order isn't knowledge.** "Comes after" lives in the outline JSON, never in `edges` or the knowledge graph. The same goes for the capstone's relation to the milestones.
   - **Validation, in code:**
     - no loops in the order (the error names the existing order: "Typography already comes after Hierarchy & spacing");
     - 1–10 milestones in the first suggestion;
     - unique names;
     - at least one milestone can start.
   - **Narrow goals.** A goal with one milestone has no capstone. If a second milestone is added later, the outline job also writes a capstone.
2. **The outline card in the chat** (`shape.png`). The outline is plain JSON until Start.
   - **What it shows:** "In the end you'll …", then each milestone: a tick box, its skill, its preview lines, and "after X". The list scrolls inside the card, so Start and the composer stay in view.
   - **Drop:** untick a milestone. If others come after it, Start asks once: "Drop Accessibility too, or keep Color?"
   - **Add or change:** type it ("add motion", "start with Task flow"). The outline job revises the outline at a new revision. "Start with" a milestone that waits gets a reply naming what it waits on.
3. **Start** materialises the outline:
   - each kept milestone becomes a claim with `goal_claims.role = 'target'`;
   - the capstone also becomes `role = 'target'`, flagged by `goals.capstone_claim_id`;
   - the order is stored.

   Then the first milestone expands, and its questions follow.

## 2. Learning a goal, one milestone at a time

**The stages are the ones the app already has:** `draft` (shaping), `teach` (learning) and `done`. A milestone's step is derived from stored timestamps, and it only moves forward:
- not yet `expanded` → **expand**;
- no `measured_at` → **measure**;
- no `reached_at` → **teach**;
- otherwise **reached**.

After every kept milestone is reached, the goal moves to the capstone.

1. **Expand** (input `{ type: "expand", milestoneId, revision }`).
   - One draft job builds the branch: at most 4 levels from the milestone and at most 25 new ideas. It reuses existing claims where it can.
   - **Recorded per row:** `goal_claims.branch` is the milestone that first brought the claim into the goal, and `owned` is true if the claim was created here.
   - **Owned by this branch** means `owned && branch = milestoneId`. A claim created by milestone A and reused by B is not B's.
   - **The scope rule:** new edges may end only at the milestone or at claims owned by this branch. A reused claim never gains premises from this goal.
   - **A missing premise** (`propose_premise`) follows the same rule. On a claim this branch doesn't own, `decideAfterCheck` parks the claim instead of proposing a premise, so there's no deadlock.
   - **A stale expand is retired:** a new revision, a dropped milestone, or a switch away.
2. **Measure.** Today's search for where you are, plus the written probe, scoped to the branch.
   - **Click budget:** 6 clicks per milestone, counted from cards whose `targetId` is this milestone.
   - **Click window:** clicks are scoped by the milestone's own `measure_from`. The goal-level `measure_from` is only for old goals.
   - **Recording the end:** finishing or skipping ("New to this") sets `measured_at`, so a premise proposed later can't send the milestone back to measuring.
   - **Probes during Teach** (`probesFirst`) are anchored to `measured_at`.
   - **The milestone's probe and its check** use the same rubric: the milestone's `canDo` plus one applied criterion per preview line, written by the tutor when the card is set and never shown to the learner (the probe asks for a task, not a list). Ids are frozen on the card. The grader returns exactly one `{ id, met }` per id, and code (not the model) derives the verdict: a pass only if every criterion is met. A full written pass counts whatever confidence the learner gave. A partial probe lets the search continue, then teach.
   - **Hidden statements:** while the milestone is measuring, its branch's statements are hidden in the Plan tab, so they can't give away answers.
3. **Teach.** Bottom-up within the branch. The milestone's check comes in its own step after its last lesson (already built).
4. **Reached.** The milestone is reached only by a written pass: its check, or its probe passed in full.
   - `goal_claims.reached_at` is set once, in the commit that grades it. It stays set: a later miss in Practice shows the milestone as "to refresh", but doesn't un-reach it.
   - "I know this" on a milestone or the capstone is refused: a milestone is reached in writing, when it starts.
   - The goal then **pauses** (`current_milestone_id = null`) and shows the reached card (`strip.png`): what you can now do, what it unlocks, the milestone strip, and **Start ‹next›** and **Open the plan**. Nothing starts on its own, and Continue is hidden while the goal is paused.

**Branch walks.** `deriveGoal(…, { milestoneId })` takes the claims with `branch = milestoneId`, then walks premises recursively from them, across branches, stopping at claims that are known. So a borrowed idea's own missing premises (Visual hierarchy → Contrast) come along.
- **A foreign premise that's known** is a read-only leaf ("Visual hierarchy · from Hierarchy & spacing").
- **A foreign premise that isn't known yet** is taught in place in the active branch. It's drawn "from Hierarchy & spacing", and its ownership stays with Hierarchy & spacing.
- So no branch can stall on another branch's unknown idea. Depth, `probeDue`, `pickMeasure` and `planOrder` all see the branch plus its foreign leaves.

**Attempts.** Each milestone row has `attempt_from`. Check attempts and proposals (`checkAttempts`, `proposalsFor`) are counted from it, so Try again starts with a fresh budget.

**Borrowed ideas are never parked.** When a foreign idea taught in place can't be held, nothing is written to `goal_log`: the active milestone is marked stuck instead. Its home branch finds it untouched.

**Stuck milestones are never parked quietly.** An idea this branch owns that can't be held is set aside as today, shown on the tree, and the branch moves on to the milestone's own check, which still gates `reached_at`. When rechecks, ladder probes and proposed premises run out on the milestone itself, it is marked **stuck**.
- It shows as pending: "Stuck: try again, or drop it".
- Milestones that come after it keep waiting.
- The capstone stays locked until each kept milestone is reached or the learner drops it.
- **Try again** sets `attempt_from` to now, clears `stuck`, writes `unparked` for the ideas the branch parked in the last attempt, and returns to teach. **Drop** parks only the milestone's own claim and asks once about anything that comes after it; the ideas it owns stay available to other branches.

**Switching milestones.** "Learn this next" on a milestone that can start only switches once the open card is answered or skipped. Nothing is set aside to come back later.

**Changing the goal after Start**, from the Plan tab:
- **Add a milestone:** a short text field, which runs the outline job at a new revision. Reached milestones stay frozen.
- **Drop a milestone:** the same "asks once" rule as before Start.

Chat messages during `teach` stay side questions, as today. They never edit the outline.

**The capstone.** It opens when every kept milestone is reached and at least one was reached. If every milestone was dropped, Wrap up is offered instead.
- **It doesn't start on its own.** The last reached card offers **Start the final task**, which sets `current_milestone_id = capstone_claim_id`. So `lifecycle(goal)` tells "paused" from "on the capstone" without guessing.
- **It starts with a check step.** There's no teach turn. The tutor writes one synthesis task, for example: "Here's a settings screen. Redesign it, justify each change, and say how you'd check it helps someone finish their task."
- **The task card stores the outline revision.** Every learning job commit checks the revision and the active step through the existing commit guard; a stale one is dropped.
- **Adding a milestone mid-attempt** retires the task, adds the new milestone's criterion to `capstone_rubric` (met ones stay met) and pauses the goal: the capstone is locked again until the new milestone is reached.
- **Dropping a milestone** is refused while a capstone task is open ("Finish or wrap up the final task first").
- **Grading uses a rubric.** `grade` on the capstone takes `rubric: [{ criterion, met }]`. The criteria come from the kept milestones' `canDo`s, grouped to at most 6 for a wide goal, plus, with 2 or more milestones, one concrete tradeoff the task names (for example "keep the visual hierarchy while making keyboard focus visible"). Criterion ids are frozen on the card; code checks one result per id and derives the pass.
- **Repair is resumable and narrows.** Met criteria stay met (`capstone_rubric` stores each id's state). Failed ones drive a repair turn (reteach those skills), then a fresh task that tests only the failed criteria plus the tradeoff. A restart resumes at the repair.
- **No dead ends.** The capstone is exempt from `propose_premise`, from auto-parking, and from Set aside. Wrap up is always in the ⋯ menu; after 3 misses it is also offered on the task card.

**Ending.**
- The goal is **reached** when the capstone is passed in writing, or when its only milestone is reached.
- **Wrap up** (⋯ menu) sets `closed_reason = 'wrapped'` and `closed_at`.
- **Keep going** reopens the goal into `teach`, paused.
- `reopenClickClosedGoals` skips any goal with a `closed_reason` or a capstone.

## 3. Transitions

| From | Event | To |
|---|---|---|
| (new) | outline job commits | `draft`, outline card shown |
| `draft` | typed change | `draft`, new revision, new card |
| `draft` | Start | `teach`; first milestone: expand |
| expand | commit | measure |
| expand | failure | Retry, same revision |
| expand | switch, drop or new revision | retired; goal paused |
| measure | done or skipped | `measured_at` set; teach |
| measure | probe passes every criterion | `measured_at` and `reached_at` set; paused |
| measure | probe partial or missed | search continues, then teach |
| teach | check passed in writing | `reached_at` set; paused, reached card |
| teach | an owned idea can't be held | idea set aside (shown); branch continues to the milestone's check |
| teach | a borrowed idea can't be held | milestone stuck; nothing parked; paused |
| teach | rechecks, ladder probes and premises run out on the milestone | milestone stuck; paused |
| stuck | Try again | teach, new `attempt_from` |
| stuck | Drop | parked; asks once about what comes after it; paused |
| paused | Start ‹next› or "Learn this next" | that milestone: expand, or its current step |
| paused, every kept milestone reached (≥ 1) | Start the final task | capstone: check step |
| paused, every milestone dropped | — | Wrap up offered |
| capstone | rubric partly met | repair turn on the failed criteria, then a fresh task |
| capstone | milestone added mid-attempt | task retired, its criterion added; paused, capstone locked |
| capstone | Drop while a task is open | refused |
| capstone | every criterion met | `done`, `closed_reason = 'reached'` |
| capstone | 3 misses | Wrap up offered |
| any point in `teach` | Wrap up | `done`, `closed_reason = 'wrapped'` |
| `done` (wrapped) | Keep going | `teach`, paused |

## 4. The plan, drawn as a tree (`focus.png`, `focus-dark.png`, `dense.png`)

**The layout:**
- the capstone on top, with one stem: "opens when all 6 milestones are reached";
- the milestones in rows of up to 6, in their order;
- below them, the current or selected milestone's branch in its own panel, rooted at its own copy of the milestone, laid out bottom to top with `@dagrejs/dagre`.

So the branch never crosses the milestone rows, at 10 milestones too (`dense.png`). The layout is pinned to the top of the panel.

**Milestones:**
- reached ✓;
- current (with its progress, and a dot linking it to its panel);
- can start ("ready to start", solid);
- waits ("🔒 needs Typography, Color", dashed);
- stuck (the parked colour, "try again or drop").

The "comes after" arcs are drawn only for the current or selected milestone, with arrowheads. For the others, "🔒 needs X" says it. Clicking a milestone shows its branch: a reached milestone shows its ideas; one that hasn't started shows its preview lines and "Start this milestone".

**Ideas:**
- known ✓;
- ready now (accent border and tint);
- learning now (accent fill);
- locked;
- from another branch and not yet known ("from X"), taught in place.

Known ideas from other branches aren't drawn as nodes: they sit as a chip row, "Already known", at the top of the panel, so they don't pull long edges across it. Locked text keeps 4.5:1 contrast.

Selecting an idea highlights the edges it rests on and unblocks. A link to an idea in another branch opens that branch.

**The sheet for a selected idea:**
- **Rests on.**
- **Learning this unblocks:** only immediate unlocks, found by diffing the ready set before and after the idea is treated as known: "ready right after this".
- **Further on:** later dependents, with what else they need.
- **Towards:** its milestone.
- **Actions:** I know this (ideas only, a self-report as today), Set aside.

The Ready now strip, the node states and the sheet's lists all come from one readiness function, so they can't disagree.

**Ready now:** a strip with the current branch's frontier.

**Where things go:**
- **Plan tab:** the full view. Wrap up lives in the ⋯ menu.
- **Chat:** the outline card, and the reached cards with the milestone strip.
- **Side panel:** milestone rows with progress.

**Progress** is shown as "n of m milestones" plus the branch's "9 more ideas". Tree goals have no burndown chart.

## 5. State: what's stored and what's derived

| | Stored | Derived |
|---|---|---|
| **Goal** | `stage` (draft · teach · done); `outline` (JSON: preview lines, order, revision); `capstone_claim_id`; `current_milestone_id` (null = paused; the capstone's id = on the capstone); `capstone_rubric` (JSON: criterion ids and met state); `closed_reason`; `closed_at` | which milestones can start; whether the capstone is open |
| **Milestone** | `goal_claims` row with `role = 'target'`; new columns `branch` (itself), `milestone_order`, `expanded`, `measure_from`, `measured_at`, `reached_at`, `stuck`, `attempt_from` | its step (§2), only moving forward |
| **Idea** | `goal_claims` row with `branch` and `owned` | its state from evidence, as today |
| **Capstone** | `role = 'target'`, flagged by `goals.capstone_claim_id`, plus `reached_at` | open when every kept milestone is reached (≥ 1) |
| **Dropped milestone** | parked in `goal_log` | what comes after it stops waiting |

**One adapter, `lifecycle(goal)`.** There are about 54 reads of `stage` and 8 writes to it. All of them go through `lifecycle(goal)`, which returns `{ step, milestoneId }`. For old goals, `step` is the stage, so nothing changes for them. The web gets `step` in the view, not `stage`.
- **The writes** are guarded, so a tree goal is never set to `measure` or `plan`.
- **The riskiest call sites**, each with a test:
  - `nextClaimInstruction`: "Nothing left to teach" means the branch is done, not the goal;
  - `finishIfNoWork`;
  - `afterCommit`'s `goalDone`;
  - `app.ts`: `planAction`, which refuses know and park on milestones and the capstone;
  - `goal-state.ts:60/184`: a milestone's known state comes from `reached_at`;
  - `Sidebar`'s stage bar;
  - `Burndown` and `views.ts`: `burndown: null` for tree goals; `measureProgress` scoped by `targetId` and the milestone's `measure_from`;
  - `ideasDeleted`, which must not wake a paused tree goal;
  - job dispatch (`switch (stage)` in engine.ts), tested for a paused tree goal and an old goal;
  - `ScopeCard`, `GoalPanel` and `Chat`.
- **A lint test** fails on any read of the `stage` field outside the adapter (server and web), not just on comparisons.

**Done for tree goals** is `treeDone(goal)`: the capstone's `reached_at` is set, or the goal's single milestone is reached. `goalDone` keeps its current behaviour for old goals only.

**`skillsAtClose`** uses `goals.closed_at` and each milestone's `reached_at` for tree goals.

**Old goals** (targets, no outline) keep their whole lifecycle: one measure, the plan step, teach, the burndown and their done card. The Plan tab draws their actual graph.

## 6. What "reached" means

**The done card** (built, reworked) reads: "You reached: Apps that look and feel crafted: 6 milestones, 64 ideas, over 5 weeks." Below that:
- each milestone, its skill, and when it was reached in writing;
- the capstone task, passed on every criterion.

**A wrapped-up goal** says "You reached 4 of 6 milestones", lists the rest, and offers Keep going.

## 7. Keeping it honest

- Choices are shuffled, and target checks come in their own step (both built).
- Milestones and the capstone are reached only in writing:
  - a milestone's probe must meet every preview-line criterion;
  - the capstone must meet every rubric criterion.
- `reached_at` is set once.
- No self-report on milestones or the capstone.

## 8. Tests

**Outline**
- The order has no loops, and the error names the existing order.
- The first suggestion has 1–10 milestones.
- At least one milestone can start.
- The order never touches `edges`.
- A narrow goal has no capstone; adding a second milestone adds one.

**Shaping**
- The outline stays JSON until Start.
- Drop asks once when others come after the milestone.
- A typed change bumps the revision.
- "Start with" a milestone that waits explains what it waits on.
- Start materialises once.

**Expand**
- `branch` and `owned` are set; a claim created in A and reused in B isn't owned by B.
- The scope rule holds, including for `propose_premise`.
- `decideAfterCheck` parks a claim the branch doesn't own instead of proposing a premise.
- A stale expand is retired.
- A failed expand gets Retry.
- The 25-idea cap holds.

**Branches**
- A known foreign premise is a leaf.
- An unknown foreign premise is taught in place (switch mid-branch, then share an unknown idea).
- Depth is counted per milestone.
- A borrowed idea's own unknown premise (two hops) is walked and taught.
- A borrowed idea that can't be held marks the milestone stuck and parks nothing.
- Dropping a milestone leaves its ideas available as foreign leaves.

**Measure**
- The cap is counted by `targetId`.
- A skip on milestone A keeps the clicks on B.
- A skip sets `measured_at`, and a later proposed premise doesn't send the milestone back to measuring.
- The probe rubric needs every preview line.
- Statements stay hidden while measuring.

**Reached**
- `reached_at` is set once.
- A miss, then a capstone pass, still ends done.
- Paused after reaching: no auto-start and no Continue.

**Stuck**
- No quiet parking: an unholdable idea is shown set aside and the milestone's check still runs.
- Stuck → Try again → one miss → a recheck, not stuck again.
- Try again and Drop both work.
- What comes after a stuck milestone waits.

**Switching**
- Only once the open card is answered or skipped.

**After Start**
- Add from the Plan tab, with reached milestones frozen.
- Drop from the Plan tab.

**Capstone**
- Not done while the milestones are reached but the capstone isn't.
- No teach step; it starts only from Start the final task.
- Rubric ids are checked in code; a full pass at low confidence still counts.
- Probe and task text don't list the criteria.
- Met criteria stay met; the repair task tests only the failed ones; a wide goal has at most 6 criteria.
- The rubric's `met` flags, and the failed criteria survive a restart.
- A mid-attempt add relocks the capstone; Drop is refused while the task is open.
- A stale job commit (old revision or step) is dropped.
- No premise, park or Set aside.
- Wrap up after 3 misses.
- When every milestone is dropped, Wrap up is offered.

**Wrap up / Keep going**
- The close reason and time are stored.
- Launch doesn't reopen the goal.
- The done card describes the latest close.

**Lifecycle**
- The adapter lint test passes, including `switch (stage)`.
- Dispatch for a paused tree goal and an old goal.
- A map delete doesn't wake a paused tree goal; tree goals get no burndown.
- Stage writes on tree goals are guarded.

**Old goals**
- A 3-target goal from the areas design and a 1-target goal run unchanged, and draw.

**Layout**
- dagre with no overlaps: 6 and 10 milestones, and a 25-idea branch.
- The ready-set diff is correct.
- "Further on" is kept separate from immediate unlocks, and the sheet, chips and node states agree.
- A 25-idea branch in a 150-idea goal at a narrow desktop width: labels legible, keyboard navigation works.

**Replay**
- The UI/UX request, end to end: two milestones sharing an unknown idea, a stuck milestone, a capstone partial, and a restart during the repair.
- An old goal after the upgrade.

## 9. Cut (council rounds 1–4)

- The broad sweep.
- Drafting milestones that haven't started.
- Time estimates, and the burndown on tree goals.
- The diagram in the chat.
- A hand-made layout.
- Renaming and reordering while shaping.
- Expand all.
- Card set-aside and resurrection.
- "I know this part" on milestones.
- Auto-advance after a milestone is reached.
- New stage values.
- A permanent Wrap up link.
- Free-text outline edits after Start (the Plan tab's field covers them).
- Arcs for every milestone.
- Pinning an idea as the next lesson.
- Fixed-opacity selection dimming (locked text keeps 4.5:1 contrast).
- Known foreign ideas as graph nodes (they're a chip row in the panel).
- Dropping milestones while a capstone task is open.
- "Outline this subject" for old finished goals (it fed the areas picker).

## 10. Not doing

- Percentages.
- More than one active milestone at a time.
- Merging milestones across goals.
- Storing order in the knowledge graph.

## 11. Effort, roughly

**Engine:**
- lifecycle adapter, milestone steps, expand, scoping, capstone: about 40% of the work.
- outline job and card: about 15%.

**UI:**
- Plan tab with dagre: about 30%.
- reached and done cards: about 5%.

**Tests and replays:** about 10%.

It ships behind a flag that's on for new goals only. Old goals are untouched.

## 12. Kept from the built areas code

**Kept:**
- revision fencing;
- held draft text;
- the two-step target check;
- evidence as of the close, on the done card;
- right-click delete on the map;
- rename;
- shuffled choices.

**Replaced:**
- areas and the 3-area picker become the outline card;
- lines and "Make this my next goal" become milestones and Keep going.
