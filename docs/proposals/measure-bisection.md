# Plan: bracket the edge, then settle it in writing (final, revision 6)

> **Status.** This is the final plan after 5 council rounds. The picker, the six-click cap and "one right click places a claim" have since been replaced: `docs/mvp-spec.md` describes the search as it is now.
>
> | Round | Opus | GPT | Gemini |
> | --- | --- | --- | --- |
> | 1 | 8 | 7.5 | 7.5 |
> | 2 | 8.5 | 8 | 8.5 |
> | 3 | 9 | 8.5 | 9 |
> | 4 | 9 | 8.8 | 9 |
> | 5 | 9.3 | 9 | 9.2 |
>
> The round 5 fixes below were applied afterwards. They haven't been reviewed again, because the cap is 5 rounds.

## Round 5 fixes (applied after the last round)

1. **A target's `known` means reached, everywhere in its goal** (GPT, Gemini). For a target, `GoalClaimState.known` is true only with:
   - a passing written verdict;
   - or "I know this";
   - or the legacy done-goal exception.

   That covers pruning (`neededClaims`), `planOrder`, `finishIfNoWork`, the active branch, retirement, `views` and the burndown. A choice pass in another goal can't prune or close it anywhere.
2. **Due probes before any Measure exit** (all three):
   - **Measure stops only when no target probe is due,** and either nothing is unresolved or 6 clicks are used. A probe made due by the 6th click is still asked. A chain whose direct premise was just placed gets its probe.
   - **At Draft commit,** if a probe is already due (all direct premises known), the goal goes to Measure. That probe is the first card, and `CARD_KINDS_BY_JOB.draft` gains `probe` so the Draft turn can ask it.
   - **If the final probe passes and every target is reached,** the goal goes straight to `done` with "Goal reached". It doesn't stop at Plan for a Start press.
3. **Picker: open each fresh target on its strongest direct premise** (GPT). When a target has no clicks on its branch yet, the first pick is the unresolved direct premise with the largest `|P|`. After that, the balanced cut runs as specified.
   - **The direction tie-break counts per target** (Gemini).
   - In the reviewers' replays these cut the losses to shallow-first from 24 (Opus, GPT) to 1 (GPT), or from 8 to 0 (Gemini).
   - The expert takes 2–3 clicks and 2 probes.
   - Round 3 showed that a goal-wide count helped beginners, so the replay test below checks that per-target doesn't regress the beginner. If it does, that tie-break goes back to goal-wide.
4. **An honest replay test** (Opus). It replaces "never more" with:
   - fewer untested on average across all 1,536 states;
   - strictly fewer for the novice and the beginner;
   - never worse by more than 2 claims in any state.

   The test lists the losing states as a known trade-off. No picker beats a heuristic in every state.
5. **Skip and rescope also remove an open `probe` card.** "Its target was probed in Measure", the gate for untested probes in Teach, counts only probes after `measureFrom`. So skipping after a missed probe gives no cold probes (GPT, Gemini).
6. **A reopened goal's Teach start** uses the `teachingStart()` fallback for the "untested when Teach started" set, and a test covers it (Opus).

## The idea

**Measure runs a binary search over the goal's claim graph to bracket the learner's edge:**
- the **floor** is what they can reason from;
- the **ceiling** is where their reasoning runs out.

**Clicks only *place* the edge.** They never make anything known. A goal is settled only by a written answer, in Measure or in Teach, or by the learner's own "I know this".

**Each target is settled by a written "put it together" answer.**
- If the clicks show the learner can likely reach a target, that probe is asked **inside Measure**, as soon as the target qualifies.
- A pass settles the target's branch.
- A miss lets the search carry on with the clicks left.

**Teach starts at the floor and climbs.**

**Grounding in LearnHarness's code:**
- `prober/10-probe-doctrine.md`, "Bracket the learner's edge": "use the logic of binary search… Start near the high end… a miss can tell you where to narrow… Don't present an untested boundary as a finding."
- `docs/teaching-methodology.md`: "held-with-brackets" and "the minimal tree".

**What stays Lati's own:** code picks every question on the drafted tree, so the search is deterministic and testable.

**What binary search buys here.** On a chain of claims, it finds the edge in about log₂ questions instead of one per level. On a wide, shallow tree, the cost comes from the width, so experts gain little from the search. For them, the written target probe is the shortcut. The gain is largest for intermediates and beginners, whose edge sits lower: they find it in fewer clicks, and fewer basics stay untested. Revision 1 overstated the gain for experts (Opus, GPT).

## 1. State (derived per goal from evidence; no new table)

`GoalClaimState` gains new flags, built in `goalState`. `views` and the burndown use the same derivation.

**`known`**
- The latest non-measure verdict wins: a positive verdict that isn't a guess makes the claim known, and a later miss makes it unknown again.
- `card_kind='measure'` rows are ignored everywhere: `isKnown`, `knownSet`, `isSelfReported`, `missedSince`, `clearGoalDraft`, and both clauses of `unpracticedClaims`.
- `Evidence`, `EvidenceLike`, `toEvidence` and `BurndownInput` carry `cardKind`, `goalId` and a new `written` flag.
  - `written` is set when the answered card had no choices.
  - It's stored on the evidence row, in a migration column that is null for old rows.
- **A target counts as reached** for `goalDone` and completion replay only through:
  - a passing **written** verdict, which is a probe or a check/problem without choices;
  - or the learner's own "I know this".

  So a choice-based check in another goal, or in Practice, can't close a target (GPT). Goals completed under the old rules are the stated exception.

**Measure evidence** counts only after `goal.measureFrom`:
- the comparison is strictly greater;
- `null` means everything counts;
- `nowIso` is monotonic and used everywhere, including in `views`.

Skip and rescope set `measureFrom = now`.

**`placed`** (floor)
- A non-target that's neither known nor parked (Gemini).
- Its latest measure verdict is a pass, and no non-measure verdict came after it.

**`covered`**
- A claim reachable from a target only through placed claims.
- Walks stop at placed claims, as they do at known ones.

**`missed`**
- Its latest verdict in this goal is a miss: a wrong answer, "I don't know", or a right answer at confidence 1–2.
- That verdict can come from measure (since `measureFrom`), a probe, or a check.

**`above`**
- The claim transitively rests on a `missed` claim.
- The upward walk stops at known, parked and placed claims (Gemini).
- It's never measured. It's on the plan to learn. It isn't evidence about the learner.

**`untested`**
- Unknown, and not placed, covered, missed or above, when Measure ends.
- It's on the plan to learn and is never shown as a finding.

**`neededClaims` includes a placed claim and stops below it,** just as it does for known and parked claims, so covered claims aren't needed.

**`planOrder`, `setAsideCount`, `PlanItem.needed` (views.ts:43), `PlanItem.setAside` (views.ts:44), and "left" and "parked" at burndown.ts:235–236 exclude placed claims** (Gemini). `PlanItem` exposes `placed` and `covered`.

`GoalPanel` shows placed and covered claims as their own "Placed by your answers" rows, not in the collapsed "skipped" line (GoalPanel.tsx:25).

**One set of states feeds everything:** the plan, "left", `setAsideCount` and the burndown. The burndown replays `placed` and `covered` only; there's no reopen state (Gemini, Opus). `frontier` is deleted.

## 2. Measure: a balanced-cut search, picked by code (all three)

**A claim is unresolved** if it's a **needed**, non-target claim that is unknown, not parked, not placed, not covered, not missed and not above. Because it must be needed, Measure never asks about a premise the plan has already pruned (GPT).

**Target turn:**
- Consider only targets that have an unresolved claim in their sub-graph.
- The target with the fewest measure cards since `measureFrom` goes first. Ties go by `targets` order.
- The card counts toward the target whose turn it was, even when its claim is shared (GPT).

**Which claim:** for each unresolved claim `c` in that target's sub-graph, work out exactly what each answer would settle (all three reviewers):
- `P(c)`: how many claims stop being unresolved if `c` is placed.
- `M(c)`: how many stop being unresolved if `c` is missed.
- Both come from one helper, `unresolvedAfter(placed, missed)`, which runs the same state derivation with that one hypothetical answer added. A shared premise or a shortcut edge can never make the count disagree with what really happens, and on graphs of about 60 claims or fewer it's cheap.

**The pick:**
1. Ask the `c` that maximises `min(|P|, |M|)`, the guaranteed shrink. On a chain this is exact bisection.
2. Break ties by direction first, as LearnHarness does with "start near the high end; a miss narrows". If this goal's misses so far outnumber its passes, prefer the larger `|M|`; otherwise prefer the larger `|P|`. The count runs across the whole goal, not per target, so the first miss on one target steers the next target's first pick (Opus). This stops an expert being asked hub leaves (Gemini's simulation).
3. Then the claim nearest the target, then draft order.

**Target probes inside Measure** (this replaces both the per-target and goal-wide early stops, following Opus's "resume Measure after a probe miss"):
- **When it happens:** as soon as a target becomes **probe-eligible**, the next card is that target's **written probe**. A probe isn't a click and doesn't count toward the cap. Each target gets at most one Measure probe.
- **Probe-eligible** means:
  - the target has no non-measure verdict in this goal;
  - no direct premise of it is `missed`;
  - and either at least one direct premise was placed in this goal, or every direct premise is known or parked.

  A placement deeper down doesn't count.
- **On a pass,** the target is known. Its whole branch leaves the unresolved set and the plan.
- **On a miss,** the search carries on: bisection resumes over the unresolved claims with the clicks left. A probe never ends Measure, so round 4's 208 losing states can't occur (GPT, Opus).
- **The expert path:** about one click per target, then its probe, then done. Nothing goes to teaching.
- **Wiring:** `CARD_KINDS_BY_JOB.measure` gains `probe`. The Measure job's instruction names the target when its probe is due. The Measure prompt carries the same Probe line as Teach.
- **Statements stay hidden** during Measure, as they already are (GoalPanel.tsx:14). Hiding the target in Plan or Teach is no longer needed, so that rule is cut.
- **When probes don't fire:** a beginner, someone who skips, or a learner who missed a direct premise doesn't get a target probe. A deep miss elsewhere doesn't block it, so a noisy expert is still probed. Unprobed targets are taught last, in Teach.

**Which target a card belongs to:** a measure card stores `targetId`, the target whose turn it was. Per-target counts read it, so a shared claim is never counted twice (Gemini, GPT).

**How it's enforced:**
- `toolAsk` accepts only that claim, one claim per card, and never a target.
- The tutor sees only that claim.
- This holds for the Draft job's first question too: `toolDraft` names the claim to ask.

**Stopping:** Measure stops when nothing is unresolved, which includes every target being settled by a probe, or at the cap of 6 clicks. Whatever is still unresolved becomes untested.

**Removed:**
- hold-back/confirm, in full: `confirmClaim`, `heldBack`, `isBigClaim`, `rightMeasureCards`, `mayConfirm`, the `unconfirmed` field and its commit loop, and the confirm prompt line;
- the prompt lines "pick the highest" and "several claims";
- depth-band picking and `depthsFromTargets` in the picker;
- the `|P|+|M|` tie-break.

**Prompts:**
- **Measure** gains one line: "Never let the right choice be the only one that addresses the whole case."
- **Draft step 3:** "Write each target as the single idea the goal adds on top of its parts, not a list of them; link each idea only to what it directly rests on."
- **Draft step 6** becomes a neutral acknowledgement with no recap of the ideas. The first question then goes to the claim Lati names.

**Messages:**
- If nothing is unresolved after `add_draft_tree`, `afterCommit` sets `stage: "plan"` directly (engine.ts:1630), with no no-op Measure job, and no message says the learner holds anything.
- At the end: "Measuring is complete; Lati shows the plan. Don't describe it."
- `measureProgress` counts the same unresolved set. `countCards` uses the same strict-greater `measureFrom` rule.

## 3. Teach: one derived step

`nextStep(goal) → { kind: "probe" | "teach", claimId }`.
- It drives:
  - `teachJob`, with a probe branch;
  - `nextClaimInstruction`;
  - `toolAsk`'s kind gate (a probe step allows only `probe`, a teach step only `predict` or `check`);
  - `toolGrade`, where a probe gets its own branch with no ladder;
  - retry and resume.
- `currentClaimId` pins the step while its card is open, and also while an `answer` job handles that card (`ctx.answered`), unless the claim was retired (Gemini).
- **A probe card is valid when its claim is:**
  - a target whose probe is due in Measure;
  - or an untested claim that is the current probe step (step 3);
  - or a placed direct premise of the active claim `X` in the ladder (step 2).

  `toolAsk` (whose kind gate at engine.ts:1315 gains `probe`), `isStaleCard` and `claimRetired` use exactly this test. So a ladder probe isn't rejected, and it goes stale once `X` is settled (GPT, Gemini).
- **Mid-job retirement** (engine.ts:1328) replaces the whole step, both kind and claim. `missingTools` asks for the tool the current step needs, so it never demands a `check` on a probe step.
- `CardView`'s `KIND` gains `probe`.

**Active branch:** the first target in `targets` order that isn't known or parked. Steps stay inside its sub-graph.

**Order:**
1. **`proposedFor` hand-back.**
2. **The ladder probe.** `X` is the first claim in `planOrder` within the active branch.
   - When a check on `X` would exhaust its rechecks (`checkAttempts > MAX_RECHECKS`), `afterCheckGrade` first looks for placed direct premises of `X`. If any are unprobed, it hands over to this step **instead of** proposing or parking (GPT).
   - The step probes **each** placed direct premise of `X` in turn, highest first.
     - **A pass** makes the premise known.
     - **A miss** un-places it: its sub-tree opens, and it is taught before `X`, bottom-up.
   - **When none is left to probe,** `X` comes back round in `planOrder` and gets its next check. A miss there proposes a premise as today, because `requirePropose` is only set by a graded check on `X` (Gemini).
   - **Restarts:** everything above is worked out from the evidence, so a restart resumes at the same point. No `probeFor` field or job flag is needed.
3. **Otherwise, take the next claim in `planOrder`,** bottom-up, starting just above the floor.
   - An **untested** claim opens with a **probe** only if two things hold. A pass makes it known, and a miss teaches it with predict → explain → check.
     - It was already untested when Teach started (`goal.startDate`).
     - Its branch's target was **probed in Measure**, which shows competence.
   - Otherwise it's taught directly (Gemini).
   - So beginners, people who skipped, and claims that only became untested when `above` lifted mid-Teach never get cold probes. An expert whose target probe missed still gets quick probes instead of full teaching. In Gemini's replay this cut the all-state average from 31.4 to 29.4 cards.
   - Missed and `above` claims are taught as today.

**Every check or probe on a target is answered in free text.**
- `toolAsk` rejects choices on it.
- `answerCard` and grading reject a choice-only answer on it.
- On upgrade, these are retired: saved target cards that have choices, plus any open measure card on a target or with several claims. Grading rejects them if a queued answer arrives (GPT).

So a target can never be closed by a click, in Teach any more than in Measure.

**A target whose Measure probe missed** is taught last, normally, relying on placed premises. The ladder in step 2 catches a weak premise if teaching stalls.

**The probe card** (`kind: "probe"`):
- Free text, with `modelSolution` required.
- Nothing is taught first. It's exempt from "Teach before you check" and outside `checkAttempts`.
- A pass is a right answer at confidence 3 or more, recorded as `checked_correct` / `probe`. **Anything else is a miss.**
- "I don't know" is settled by code as a miss, then `continue`.
- It's wired into `isStaleCard`, `claimRetired`, the gates in `toolAsk` and grading, `evidenceForVerdict`, `CARD_KINDS_BY_JOB`, `missingTools` and `checkBeforeCommit`.

**What the tutor sees:**
- Claim lines show `placed`, `missed`, `untested`, `known` or `parked`.
- Teach: "Placed premises: rely on them; don't teach them."
- Probe: "Ask one fresh case that needs the idea itself, answered in their own words. Don't teach, hint or predict first."

## 4. Old data

**A done goal reopens** only if, at its completion time (the existing `reachedAt()` in views.ts, which matches both "Goal reached" texts, falling back to `goal.updatedAt` when there's no notice), some target was neither known nor parked once measure rows are ignored.
- It goes back to **Measure** with `measureFrom = now`, and `start_date`, `current_claim_id` and the chat's `provider_session_id` cleared. The tutor starts fresh, not inside a "measuring is done" session (Gemini).
- Goals whose start date holds only a day use the existing `teachingStart()` fallback (GPT).
- It gets the notice "This goal was closed on quick answers alone; let's find where you are".

**Goals finished properly stay done,** including ones later missed in Practice.

**Kept on purpose:** a goal closed before this change by a multiple-choice **Teach** check stays done. That check came after teaching, which is the normal loop (GPT raised it).



## 5. Views and burndown

**`GoalPanel`:** no new hiding. Probes on targets happen in Measure, where statements are already hidden.
- **Placed and covered claims stay visible,** labelled "Placed by your answers", so the learner can still tap "I know this" (Opus, Gemini).
- `ClaimPanel` is unchanged.

**`PlanCard`:** unchanged. It counts the plan, which now excludes placed and covered claims.

**Burndown:**
- It replays `placed` and `covered` per goal, through `goalId`, `cardKind` and `measureFrom`, before the early exit at burndown.ts:312.
- A placed claim un-placed by a ladder probe miss is a returning claim, so it gets the existing step-up.
- A probe pass on a placed claim gives no "ahead" credit, because placed claims were never counted in "left".
- Its cache key includes `measureFrom`.

## 6. Docs and tests

**Docs:** update the Measure section and card rules in `docs/mvp-spec.md`.

**Engine and learning-core tests on this thread's graph:**
- **The picker on chains:** a chain of n claims is bracketed in at most ⌈log₂(n+1)⌉ clicks, so 3 for 4 deep, against shallow-first's worst case of n.
- **The picker on this graph,** over all **1,536** monotone knowledge states (the correct count), against capped shallow-first with the same target probes in Measure:
  - untested claims under targets not reached by a probe are never more;
  - they're strictly fewer for a beginner and for someone who knows nothing;
  - `above` is reported separately.

  The states where a probe fires are reported on their own (Opus, GPT). The early-stop losses from round 4 must be gone. If any state still loses, the test lists it, and we fix the picker rather than weaken the assertion.
- **An expert:** 2–3 clicks, then 2 probe passes in Measure, then straight to `done` with no Plan or Teach.
- **The pass-pass-miss learner** (round 4's 208 states): passes the first clicks, misses the target probe, and Measure goes on with the clicks it has left.
- **An expert whose target probe missed:** untested claims in that branch open with probes in Teach. A beginner, and someone who skips, get no cold probes, even after `above` lifts.
- **An intermediate:**
  - the miss narrows down and the edge is bracketed;
  - Teach starts above the floor;
  - a target whose probe missed is taught last, without a chain of probes.
- **Beginners:**
  - one on the wide graph, bracketed toward the leaves, with no target probe;
  - one with a single known direct premise and no placement, who gets no probe;
  - one who passes only a leaf, on a chain and on this graph, and gets no probe;
  - one who skips after 2 passes.
- **A shared deep premise missed:** its dependents under both targets become `above`. A target with a placed direct premise still gets its probe.
- **Kept on purpose:** a miss on the only path to a target, as in GPT's chain, means no probe for that target in Measure. The learner showed they can't reach it yet.
- **The ladder,** with 2 placed premises: both are probed before `X` is checked again, a missed one is taught first, and the flow survives a resume. The exhausted check routes into the ladder before `propose`.
- **On upgrade,** a saved multiple-choice target card and an open target or multi-claim measure card are both retired, including when a queued answer arrives for one.
- **A target in another goal** answered by a choice-based check isn't reached here, and the goal doesn't close.
- **Answering a `predict` card on a hand-back claim** keeps the step on that claim.
- **Rescope** and `measureFrom = null`.
- **Old done goals:** one closed on clicks reopens; one done properly and later missed in Practice stays done; one reopened goal is then taught from the start.
- **Burndown:** "ahead" stays 0 across a target probe miss and a ladder un-placement.
- **Practice:** click-only claims stay out of `unpracticedClaims`.
- **A target check offered with choices** is rejected.

## Not doing

- An adaptive cap.
- Agent-picked probing.
- Probe-first-then-draft.
- `gap`.
- Code that removes edges. The Draft prompt line covers shortcut edges instead.
- Written-only Practice, or written-only checks on claims that aren't targets.
- `ClaimPanel` hiding or a new row.
- A reopen state in the burndown.
- A "disagree" plan action.
- A `probeFor` card field. The ladder is derived from evidence (Gemini).
- Practice-slot pruning for click-only claims. Practice quizzing them is harmless.
- New `PlanCard` copy.
