# Shaping a goal before Start: a conversation, not a checklist

Status: revision 5 (2026-12-07). First slice built on branch goal-setup: §4.1 (fields, checks; "replies differ from what you assumed" added after a prompt trial on 8 real goals), §4.2 (rename at commit, migration 16, `GoalView.name`), §4.3 without the "Drop them too" lock detail, §4.4 without the one-time left-out ToolError, §4.5 (transcript `goalBrief`, `recap`, retry re-points the message), §4.6. Deferred: the one-time left-out ToolError.

## 1. What happened (chat 01M95QPR, mac14, 2026-12-06)

The learner wrote one message:

> I want to learn web accessibility. I feel I have a sort of general knowledge of what WCAG compliance is and what the requirements are, but I want to organize my knowledge into something more well-rounded so that I can comfortably deliver projects compatible with WCAG 2.2 AA and know what that entails.

In one 37-second turn the tutor called `set_outline` without asking anything. It wrote nothing else; the job told it "Write nothing else: Lati shows the outline". Lati drew the outline card:
- the heading "Delivering a conformant project" (the capstone's name);
- "In the end you'll plan, build, test and honestly claim WCAG 2.2 AA conformance…";
- 9 milestones, all ticked, starting with "How WCAG is built";
- a Start button.

The learner looked at it for 30 seconds and pressed Start with all 9. They never typed. Afterwards they said the title wasn't right, and, mainly, that there was no obvious way to steer: they could untick topics, but there was no room to say "that's not quite the direction".

What the code does today:
- **Steering exists but is hidden.** Before Start, a chat message runs a scope job that may rewrite the outline as a new card (`outlineJob`, `jobs.ts:97`).
  - The only sign of this is the chat box's grey placeholder, "Add or change something… ("add motion", "start with Task flow")".
  - Its examples are hard-coded from a UI/UX goal (`Chat.tsx:160`).
- **The card can only remove.** It has ticks and Start, and nothing on it says you can push back.
- **The tutor never says how it read the goal.**
  - The learner said "I know it in general; organize it for delivering projects".
  - The outline is a from-scratch course in the spec's order, and nothing says why. So there was nothing concrete to disagree with.
- **Anything shaping settled would be lost anyway.**
  - Later jobs (`expandJob`, `measureJob`, `teachJob`, `engine.ts:2176–2224`) get only `goal.title`, the first message.
  - `recap()` (`engine.ts:1915`) skips outline parts.
- **The goal has four names:**
  - The sidebar and header show the first message cut at 77 characters.
  - `goals.title` holds the whole message.
  - The card, the Goal panel and the Done card show the capstone name, "Delivering a conformant project".
  - After Start, the subtitle shows the subject, "WCAG 2.2 AA in practice".
- **Ticks reset on every revision** (they're kept per revision in the renderer), and the tutor never learns about them.

## 2. The idea

The outline is the tutor's first move in a conversation:
1. It shows the list.
2. It says in a sentence how it read the goal: the assumption that shaped the list most.
3. It asks about that assumption, the one it's least sure of, with up to three one-tap answers, each a real answer to the question. None of them is "as it is": Start already means that. A quiet "Something else…" after them puts the cursor in the chat box.
4. A reply, tapped or typed in the chat box, gets a redrawn list, and the tutor says what it changed and why. If the list stays as it is, the tutor says so in a sentence instead.

What was said while shaping goes with the goal into every later job: the tutor's questions, with the learner's own answers.

Why draft first: people react better to a concrete proposal than to abstract interview questions, and a learner who is happy loses nothing. Start stays one click and answering is never required. The clarifying-question path for goals too vague to outline is unchanged.

## 3. What the learner sees

The tutor's words and the answers sit **inside the card, after the list and before Start**. In the thread, the learner pressed Start after 30 seconds. A Start button placed before the question would invite that again, so the question comes first in reading order. The live list's height drops from `min(46vh,430px)` to `min(34vh,310px)` when there's a reading. On an 800 px window, the question, the chips, Start and the chat box are then all in view, because the chat scrolls to the bottom. Only the card's heading may scroll off.

```
┌ YOUR GOAL ─────────────────────────────────────────────────────────┐
│ Web accessibility: WCAG 2.2 AA                                     │
│ In the end you'll plan, build, test and claim AA conformance for   │
│ a real project.                                                    │
│ ☑ How WCAG is built                       starts here              │
│ ☑ Semantics and the accessibility tree         after How WCAG…     │
│ … (the list scrolls inside the card, as today)                     │
│ ────────────────────────────────────────────────────────────────── │
│ You said you know the rules in general, so I've kept the basics    │
│ in as quick checks and ordered the rest around delivering a        │
│ project. Should the basics stay, or skip straight to delivery?     │
│ (Skip the basics) (Basics first, properly) (I'm shakier than that) │
│ Something else…                                                    │
│                                                                    │
│ [▶ Start this goal]  9 milestones                                  │
└────────────────────────────────────────────────────────────────────┘
 ┌──────────────────────────────────────────────────────────────────┐
 │ Reply to the tutor, or say what to change…                       │
 └──────────────────────────────────────────────────────────────────┘
```

After a reply:

```
 you: Skip the basics
┌ YOUR GOAL · DRAFT 2 ───────────────────────────────────────────────┐
│ Web accessibility: WCAG 2.2 AA                                     │
│ ☑ Semantics and the accessibility tree        starts here          │
│ ☑ Testing and auditing                        new                  │
│ …                                                                  │
│ ────────────────────────────────────────────────────────────────── │
│ Dropped "How WCAG is built"; what you'd need from it now comes up  │
│ where it's used. I added an auditing part, since delivery means    │
│ checking others' work too.                                         │
│ [▶ Start this goal]  8 milestones                                  │
└────────────────────────────────────────────────────────────────────┘
```

- **The tutor's words** render with the chat's Markdown, in the tutor's text style, separated from the list by a hairline. They aren't a quote box.
- **On the live card the milestone count shows once**, next to Start; the "It's made of N milestones…" sentence drops the count when there's a reading, which saves a line.
- **Older cards collapse** to their heading, the existing "Changed below" badge, and one line: "First draft · 9 milestones" or "Draft 2 · 8 milestones". The line is expandable and read-only. The intro paragraph is hidden while collapsed.
  - The tutor's words and the learner's reply stay visible, so the transcript still reads question, answer, new list.
  - A collapsed card shows the goal's current name, not its own subject. Its list line is what tells drafts apart.
- **The "new" tag** goes on the live card only, on milestones whose key wasn't in the previous revision. A milestone the tutor re-keyed shows as new too, which is acceptable: the tutor's words say what really changed. There is no computed diff line.
- **Answer chips** show only on the live card, only while it has a question and no learner message has been sent after it.
- **"Something else…"** is a quiet text link after the chips, shown with them. It focuses the chat box and starts no turn: it shows that the main input is where any reply goes.

## 4. Changes

### 4.1 `set_outline` gains the tutor's words

In `tools.ts`, the new fields are optional in zod, because the after-Start `adding` path shares the shape:

```ts
reading: z.string().trim().min(10).max(400).optional()
  .describe("To the learner, 1–2 sentences: the assumption about them that most shaped the list and that you're least sure of. On a revision: what you changed and why, in terms of what they told you."),
question: z.string().trim().min(5).max(200).optional()
  .describe("Your one question about that assumption. Omit it on a revision unless a real fork remains."),
replies: z.array(z.string().trim().min(1).max(40)).min(1).max(3).optional()
  .describe("Only with a question: up to 3 short answers they might tap, in their voice, each a real answer to it. Never 'as it is' or 'looks good' (Start means that), never a plain yes."),
```

- **`toolSetOutline` checks the fields before Start** (`engine.ts:2880`):
  - with no `reading`, it raises `ToolError` "Add reading: how you read their goal.";
  - with no `question` on the first outline written straight from the goal, it raises `ToolError` "Ask your question about that assumption.". "Straight from the goal" means the job's input was `start`: `prepareJob` sets `ctx.fromStart = input.type === "start"`, not `outlineRevision === 0`, which is also 0 after an answered clarifying question. Otherwise `question` is optional;
  - with `replies` but no `question`, it raises `ToolError` "Replies answer a question; add the question or drop the replies.".
- **Check order:** structural checks first (`outlineProblem`, duplicates, the subject cap, the fields above), then the one-time left-out check (§4.4) last, so its warning is never spent on a call that fails for another reason.
- **After Start, all three are ignored.** `adding` keeps its plain reply.
- **The subject's new 48-character cap is checked in `toolSetOutline` before Start only.** Zod keeps `.max(80)`, so "Add milestones…" on an older goal, whose subject the tutor echoes back, still parses.
- **Storage:** `GoalOutline` gains `reading?`, `question?` and `replies?`, written by `commitOutline` with the rest.
  - The message part's `outline` snapshot carries them, so the cards render with no new part type.
  - Old outlines have none of them and render as today.
- **The scope job's held text is still dropped** when an outline is written, so the card shows the only words.

### 4.2 One name for the goal

The title was a side note in the owner's request, so this is kept small.

- **The subject is the goal's name.** The prompt asks for it "in their term for the field, plus its focus (2–6 words)", e.g. "Web accessibility: WCAG 2.2 AA", not "Delivering a conformant project".
- **Renaming the chat.** In `commitOutline`, only before Start, Lati renames the chat to `subject` when its title is still one Lati set itself.
  - That means either `autoTitle(goal.title)` (the existing 77-character cut, moved into a helper) or the previous revision's subject.
  - The chat is re-read inside the commit transaction, so a rename made during the turn is kept.
  - A title the learner set is never touched. After Start, `adding` never renames.
  - A rename emits `chats.changed`, so the sidebar updates at once.
- **Migration 16 (code)** does the same for existing tree goals. For each goal with an outline, it renames the chat to `outline.subject` if its title still equals `autoTitle(goal.title)`, and leaves `updated_at` alone so the sidebar order doesn't move. So 01M95QPR becomes "WCAG 2.2 AA in practice", with no new column.
- **The chat title is then the name everywhere.** Server views already use it (`views.ts:447`, `graph-delete.ts:30`, `repo.ts:557`), so the map and the delete dialog need no change. In the renderer:
  - `OutlineCard.tsx:74`, `GoalPanel.tsx:203`, `GoalPanel.tsx:214` and `DoneCard.tsx:63` take a `chatTitle` prop in place of `capstone?.name` / `tree.subject` / `goal.title`.
  - The `PracticeGoal` titles (`GoalPanel.tsx:74, 260`, `DoneCard.tsx:49, 118`) do the same.
  - The capstone keeps its name only where it's the final task: the Plan's capstone node and `GoalPanel.tsx:241`.
- **The header subtitle after Start** drops the subject: "3 of 9 milestones reached", and nothing when no milestone is kept (`Chat.tsx:187`).

### 4.3 Answers and the chat box

- **Tapping a chip** sends its text as the learner's message, through the same `chats.send`, so it shows in the chat as theirs.
- **One sending state, held in `ChatBody`**, covers the chips, Start, the ticks (with their "Drop them too / Keep them" prompt) and the chat box's send. It replaces `OutlineCard`'s local `busy`.
  - It's set on send and on Start; `startOutline` writes a learner message too ("Start: …"). It clears when the chat's count of learner messages passes the count at send time (the chip's own message has landed, so the chips are already hidden on that render), or on error, when the chips come back.
  - `Composer` gains a `sending` prop: while it's set, Enter does nothing and the draft stays in the box, and Send is disabled. Its `running` gets the same `Boolean(job) || view.queued > 0`.
  - The ticks and their prompt are also disabled while the tutor runs, so a message queued behind a turn can't carry ticks the tutor never saw.
- **`running` becomes `Boolean(job) || view.queued > 0`** (`Chat.tsx:288`), so a chip and Start can't race in the moment before the queued job starts. `startOutline`'s `idle` and revision checks (`engine.ts:3000–3003`) still back this up.
- **The placeholder while shaping** reads "Reply to the tutor, or say what to change…". The hard-coded examples go.

### 4.4 Unticks travel with the message

- **While shaping, every message from the chat box or a chip carries the live card's state.** `chats.send` gains an optional `shaping: { revision: number; leftOut: Slug[] (max 30) }`, where `leftOut` holds the milestones unticked on that card.
  - `OutlineCard`'s `drafts` store keeps the **unticked** keys per goal and revision, updated synchronously in `toggle` and `dropToo` (not in an effect). It's exported as `leftOutFor(goalId, revision)`, so the chips and the chat box send the same thing.
- **It's stored in the job input** (`{ type: "message"; …; shaping? }`), because job inputs are saved and retried (`enqueue`, `engine.ts:1210`). `send` never rejects on it.
  - At job time it's ignored unless the goal is still shaping and `shaping.revision === goal.outlineRevision`. The same match gates the "You asked" line (§4.6), so a reply typed while the next draft was being written never gets that draft's question.
  - Keys that are no longer in the outline are ignored.
- **The outline job gets a conditional line:** "They unticked: A, B. If you rewrite the outline, drop those unless their message asks for them back." A plain question still gets a plain answer.
- **`toolSetOutline` checks it once.** If a new outline still contains a left-out key, the first call gets `ToolError`: "They left out X. Drop it, or keep it only if their message asks for it back, and say so in reading." A repeat call with the key still there is accepted, so the tutor can always comply.
- **The new card starts all ticked**, as today. Asking for a dropped milestone back works through the chat.

### 4.5 What shaping settles reaches later jobs

- **`recap()`** gains outline parts: `tutor outline: <subject>: <milestone names>. <reading> <question>`. A lost session still knows what it asked.
- **A helper, `goalBrief(goal)`**, used by the jobs after Start (`expandJob`, `measureJob`, both `teachJob` calls, and the `adding` outline job), returns:
  - `goal.title` (their first message);
  - "While shaping it:", a short transcript, oldest first:
    - each outline part's `reading` and `question` (no milestone lists);
    - the learner's replies, verbatim (chip taps count);
    - the tutor's plain-text answers.
  - Which messages count, bounded by time and id, never by text:
    - created before `outline.startedAt`;
    - excluding the first message (it's `goal.title`);
    - excluding any message whose job didn't end done: not sent, stopped, failed, or retired at Start. For that, `retry()` (`engine.ts:1144`) re-points a message's `job_id` to the retry's job, so a reply retried to success counts.
  - Capped at 900 characters, keeping the latest.
  - It's never labelled "agreed". An unanswered question reads as a question, and the learner's answers sit next to what they answered.
- **The pre-Start outline job** keeps `goal.title` and the recap, as today.
- **`expandJob`** puts `Subject: …` on its own line (today it's glued to the goal line, `jobs.ts:133`), since the brief is now several lines.

### 4.6 The prompt (Stage: Draft → Outline)

Changes to the Outline section, in our own words, kept short:

- **Before writing the list,** read the goal: what they say they already have, what they want to be able to do, and why. Order and frame the milestones for that use.
- **Known material:** cover the whole subject, as now. When they say they know part of it, keep it as quick checks (Measure finds what they hold) and say so in `reading`. If they ask to skip it, drop it.
- **Name:** "the subject, in their term for the field plus its focus (2–6 words)".
- **Replace "Write nothing else: Lati shows the outline" with:** "In `reading`, say the assumption about them that most shaped the list and that you're least sure of. In `question`, ask about it; never whether it looks good. Give up to three `replies` they might tap, each a real answer; never 'as it is': Start already means that. Write nothing outside the call."

`outlineJob`, message case:
- **Adds:**
  - when the message's `shaping.revision` is the current one and that outline has a `question`: `You asked: "<question>". Their message may answer it.`;
  - the conditional left-out line (§4.4);
  - "If their message leaves the list as it is, don't call set_outline; say so in a sentence. Otherwise, in `reading`, say what you changed and why; ask again only if a real fork remains".
- **Turns the "keep the order" rule into:** "If they ask to start with a milestone that waits on others, say in one sentence what it waits on and keep the order, unless they ask to drop those." An explicit skip is honoured.
- **Keeps the answer-only branch**, "otherwise just answer in a sentence or two", unchanged.

## 5. What stays the same

- Start is one click and enabled whatever the question asked.
- The vague-goal clarifying question, the answer-only reply, and `startOutline`'s revision check are unchanged.
- After Start, changes are still "Add milestones…" and Drop. Re-aiming a started goal is out of scope.

## 6. Tests

- **Tool:**
  - Before Start:
    - no `reading` is a `ToolError`;
    - no `question` on the first outline from the `start` input (`ctx.fromStart`) is a `ToolError`, while one written after an answered clarifying question may omit it;
    - `replies` without a `question` is a `ToolError`, and `replies: []` fails zod;
    - a subject over 48 characters is a `ToolError` before Start, while an 80-character subject echoed by `adding` is accepted.
  - After Start (`adding`), the fields are accepted and not stored.
- **Outline storage:**
  - The fields are on the goal's outline and on the part snapshot.
  - Start keeps them.
  - An old outline without them renders as today (renderer test).
- **Rename:**
  - An auto title is renamed to the subject.
  - A title the learner renamed before the turn is kept, and so is one renamed during the turn (the chat is re-read at commit).
  - A second revision with a new subject renames only while the title is still the old subject.
  - `adding` never renames.
  - Migration 16 renames auto-titled tree goals only, leaving `updated_at` as it was.
  - A rename emits `chats.changed`.
- **`leftOut`:**
  - It's stored on the job input, and a retry still sees it.
  - A stale revision is ignored, and so are keys no longer in the outline. It's ignored after Start and outside goal chats.
  - The job text has the conditional line.
  - A left-out key kept in the new outline gets one `ToolError`, then is accepted. A call that fails a structural check doesn't spend the warning.
  - "You asked" appears only when `shaping.revision` matches.
- **`recap()`** includes an outline part's subject, names, reading and question.
- **`goalBrief`:**
  - The shaping transcript is verbatim, oldest first, capped at 900 characters keeping the latest.
  - The range excludes the first message, anything after `startedAt`, and messages whose job didn't end done (not sent, stopped, failed, retired). A reply retried to success is included. A learner message that starts with "Start:" is still included.
  - Readings and questions come in order with the replies, and an unanswered question stays a question.
  - With no shaping replies, it's the title plus the first reading and its unanswered question.
  - The pre-Start outline job is unchanged.
- **Renderer:**
  - Chips show only on the live card with a question and no later learner message, and are disabled while sending or running.
  - One sending state covers the chips, Start, the ticks with their prompt, and the send button. It clears on the learner-message count, or on error.
  - Enter while sending keeps the draft in the box.
  - Start sets the same sending state, so a chip or Enter right after Start does nothing until the view updates.
  - "Something else…" focuses the chat box and sends nothing.
  - A collapsed card hides its intro paragraph.
  - `leftOutFor` reflects a tick made in the same event.
  - The "new" tag shows on the live card only.
  - Collapsed labels read "First draft" or "Draft N", with the words still shown.
  - The list height shrinks when there's a reading.
  - The placeholder is plain.
  - The `chatTitle` sites are covered.
- **Prompt snapshots** of the new Outline section, of `outlineJob` with `leftOut` and with "You asked", and of `expandJob` with the multi-line brief.

## 7. Not taken (with reasons)

- **An interview before the first outline:** slower and abstract, and a learner with a clear goal pays for it. The vague-goal question already covers the real need.
- **A reply box inside the card:** a second input. The chips plus the chat box just below the card cover it.
- **The tutor's words above the list (rev 1)** would sit off-screen, because the chat scrolls to the bottom. **Under the card (rev 2)** put Start before the question.
- **A computed diff line ("Added · Dropped · Renamed · Reordered", rev 1):** the tutor's words say what changed and why, and renames and reorders were the fragile cases. A "new" tag keeps the one cue worth seeing at a glance.
- **Carrying ticks across revisions in the renderer (rev 1):** lost on retries, and it couldn't bring a milestone back. `leftOut` with the message replaces it.
- **A "keep it as it is" chip (rev 3 mock):** it cost a full tutor turn and blocked Start, just to say what Start says.
- **Latching a tapped chip's revision (rev 3):** once the sending state clears on the learner-message count, the chips are hidden on that same render.
- **Cutting the one-time `ToolError` for a left-out key kept in the new outline (Gemini, r3):** kept. It costs one tool retry inside the same turn, not a new turn. Without it a milestone the learner unticked can come back ticked with no word said.
- **"Agreed while shaping: <latest reading>" (rev 2):** a later small edit overwrote what had been settled, and an unanswered question read as agreed. The learner's own words replace it.
- **Milestone names as placeholder examples:** they run long, and "skip <first milestone>" pushed against the known-material rule.
- **Editing milestones inline:** chat is the editor, and inline editing would duplicate `outlineProblem`'s validation in the renderer.
- **Re-aiming after Start, and a per-milestone "I know this":** separate proposals. Measure already places known material.
