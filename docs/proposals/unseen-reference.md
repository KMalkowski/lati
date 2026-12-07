# Cards that point at text the learner never saw

**Superseded** by `teaching-material.md`: the owner rejected this as a patch on a bad design (2026-12-07).

Rev 3, after a 3-round council (2026-12-07). Not built yet.

## What went wrong (chat 01M95QPR)

- **Two check cards pointed at a table that wasn't there.** Cards 01M98MTGQ6 and 01M98MZAPC asked the learner to use "the table above". The only table shown earlier (the lesson at 16:07) had no numbers, and it listed Robust first.
- **The numbered table existed only in the tutor's thinking.**
  - In all three teach jobs after a grade, the tutor drafted the lesson in thinking and called `ask` at once.
  - "Teach before you check" rejected it five times (engine.ts:2510, `textSinceGrade < 40`). Each time the tutor wrote a one-line stub of 129 or 157 characters, and the card went through.
- **The table the tutor did write never reached the learner.** It wrote the real numbered table *after* card 2. Text after a card is dropped, but the tutor's session keeps it, so the tutor believes the learner saw it.
- **The learner was marked down for the missing table.** Card 1 was graded wrong, although the feedback admitted "The table didn't reach you". That used up one of the three rechecks. Card 2 is still open and can't be answered.

## Changes

### 1. Unseen-reference guard in `toolAsk`

**Where.** A pure helper in learning-core, `missingReference(question, shownText): string | null`. It returns the first referenced thing that isn't shown, or null. It is called in `toolAsk` next to the "Teach before you check" check (engine.ts ~2507), for every card kind.

**Trigger.** It runs on the card's question only, never on the tutor's prose (which says "open in the card above" all the time). It checks all matches of:
- `/\b(tables?|lists?|code(?:\s+blocks?)?|snippets?|diagrams?|charts?|examples?)\s+(?:(?:just|right|shown|given|listed)\s+){0,2}above\b(?!\s+(?:the|a|an|this|that|these|those|its|their|your|my|our|his|her|each|every|all|any|some|other|another|it|them)\b)/gi`
- `/\babove\s+(tables?|lists?|code(?:\s+blocks?)?|snippets?|diagrams?|charts?|examples?)\b/gi`

The negative lookahead keeps layout phrases like "an error list above the fields" or "a chart above the fold" from triggering. These come up in UI and accessibility subjects. Across this thread's real `ask` questions, only the two bad cards match.

**What counts as shown.**
- Text from this job that's visible since the last card, which is the text parts of `ctx.parts`. Held text never counts.
- On a target's check step (`ctx.checkStep`) only: the last visible tutor message, as in `lessonBefore`. That message is the previous job's lesson. Other cards with no text in this job never look back past an earlier card.
- The whole question body. Cards render Markdown, so a table anywhere in the card is visible.

**What satisfies a reference.**
- **table, list, chart, code, snippet:** any structure counts:
  - a GFM separator row, `/^(?=[^\n]*\|)(?=[^\n]*-)[ \t|:-]+$/m`. This accepts `|---|`, `| - | - |` and `|:-:|:-:|`, and rejects a plain `---` line;
  - a fenced block;
  - two or more list lines, `/^\s*(?:[-*+]|\d+[.)])\s+/`.
- **example, diagram:** 80 or more characters of shown text.

**Rejection messages.**
- **Normal steps:** "The card points to {a table} above, but the learner sees none. Since the last card they've seen: «last ~120 chars» (or: nothing). Your thinking isn't shown: write it as text in this turn, then ask again."
- **A target's check step** (`holdText`): "Text outside the card isn't shown in this step: put {the table} inside the question, then ask again."
- Neither message offers "or reword it". The tutor takes the cheapest way past a guard. With that escape, it would drop the word and keep a card that can't be answered.

**Accepted misses.** Vaguer references go unflagged, for example "the chain above", "steps above" or "as shown". Keeping these out holds false positives at zero.

### 2. The grader sees what was really above the card

**Where.** `toAnswered` / `formatAnswer` (engine.ts:2144, jobs.ts:43). It looks up the card's message with `repo.findCard` and calls `lessonBefore`.

**What.** One line: "Above the card they saw: «…»". It keeps the last 1,500 characters and says "(nothing)" when empty. A real lesson is about 1,500 characters, and a 600-character tail would cut off its table.

**When.** Only when the card's question matches the trigger. Every other card costs nothing.

**Why.** Grading is where an unfair "wrong" gets recorded. The line is built from stored visible parts, so text dropped after a card never appears in it. The tutor can see that the table was missing and grade fairly.

### 3. "Start teaching it" says where the lesson goes

**Where.** The next-claim reply (engine.ts:2807), the step where this failure began.

**What.** The non-target branch adds: "Write the lesson as text before the card: your thinking isn't shown, and text after a card is dropped." The other replies (2495, 2511, 2773) already say "your thinking isn't shown", and the tutor ignored them anyway. More text there doesn't pay for itself.

## Not taken

- **A void grade.** All reviewers came down against it; Gemini reversed its round 1 position.
  - `isKnown` reads only the latest verdict, so one unfair "wrong" costs one recheck out of three.
  - A void chosen by the tutor invites dodging real misses, and a fourth verdict would ripple through the contracts, rubrics and UI.
  - If unanswerable cards still leak through, the engine should decide a void, not the tutor.
- **Showing what was above the card in chat replies and the quick helper.**
  - The quick helper already gets `lesson`.
  - In chat, a learner's "where's the table?" gets a reply that is shown anyway.
  - Once change 1 ships, matched cards can't point at missing text.
- **Resetting the provider session when text is dropped.** It costs a cache miss and a lossy recap, and change 2 covers the moment that matters.
- **Raising the 40-character bar.** A sharp 199-character repair worked, while the stub that failed here was 157 characters. Length can't tell them apart.
- **Moving post-card text above the card, splitting grade from teach, stopping the turn after `ask`, an LLM "is it shown?" check, new prompt lines.** Each adds race risk or cost, or the prompt already says it (prompts.ts:57-60).
- **The content slip** (the lesson table listed Robust first). The Accuracy rules already cover it.
- **A hand edit of this learner's data.** For now, the learner can ask in chat for the numbered table, or answer card 2 with "I don't know".

## Tests

- **learning-core, `missingReference`:**
  - These questions are rejected when only a stub is shown:
    - "Using the table above, …";
    - "In the example above, use the table above": the second reference fails.
  - These are accepted:
    - a table written as `|---|`, `| - | - |` or `|:-:|:-:|`;
    - a question that contains its own table after the phrase;
    - "list above" next to a table.
  - These never trigger: "checklist above", "error list above the fields", "chart above the fold", and "the table's header cells".
- **Engine, normal teach step:** a stub followed by a "table above" check is rejected, and the error shows the excerpt. Once the tutor writes the table, the same ask is accepted.
- **Engine, target check step:**
  - a table in the previous job's lesson is accepted;
  - with no table, the ask is rejected with "inside the question";
  - a table in the question, even after the phrase, is accepted without a loop.
- **Engine, no stale look-back:** a probe after a lesson that had a table doesn't inherit that table.
- **Engine, dropped text:** text written after a card doesn't satisfy the next job's guard.
- **Grading:** `formatAnswer` includes "Above the card they saw" only for a matching card, with the 1,500-character tail, or "(nothing)".
- **Next-claim reply:** the non-target reply contains the new sentence, and the existing `toContain("Start teaching it")` tests still pass.

## Council

Rounds: 3. Round 1 scored Lati's current handling. Rounds 2 and 3 scored this proposal at rev 1 and rev 2. Rev 3 folds in round 3's points, unreviewed. GPT hit 429 usage limits in every round.

| Delegate | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| Claude Opus 5.5 | 3/10 | 7/10 | 8/10 |
| GPT 6.2 Sol | no score | no score | no score |
| Gemini 4 Neon | 3/10 | 7/10 | 8/10 |
