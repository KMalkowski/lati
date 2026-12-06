# Proposal: explanations and questions that read like a conversation (revision 4)

Status: built on 2026-12-06, with one change the learner asked for: §5 became **Ask**, a quick-question chat window on every card. It runs on its own model (Settings → Quick questions: Haiku 5.5 at low reasoning by default), knows the lesson text and the card, follows §5's three rules (clarify only on untaught tests, no answers on open cards, hints on problems), and its questions travel with the card's answer so the tutor sees what was unclear. Settings also gained the tutor's reasoning level. "Back to the card" and the `cardId` on `chats.send` weren't needed.

Original status: Revision 4 folds in round 4's findings, which haven't been reviewed (the council was capped at 4 rounds). The evidence is chat `01M90S44M1TKZ1TY5F9AS2J3T7` on mac14 (`/tmp/lati-council/conv/`).

Council scores so far:
- Round 1 scored the chat's current flow: 5, 5 and 5 out of 10.
- Round 2 scored revision 1: 7, 7 and 7.
- Round 3 scored revision 2: 8, 8 and 8.
- Round 4 scored revision 3: Opus 9, GPT 8, Gemini 9.

## Why

The learner:

> The explanations were just too long, especially the last couple … It should feel like a conversation, not like reading a huge block of text and working out what's what in the question.

| What happened | Evidence |
|---|---|
| Turns grew from 231–334 words to 416, 424 and 491 | The 491-word turn had six bold sections and a check that asked four things across two cases. The learner's reply: "I don't really understand the question like what's given and what's free to choose … The explanation was also a big lengthy" (thread 372). |
| Cards referred to things the learner never saw | "The attacker in the mirror scenario" (337); the mirror exists only in the tutor's thinking (1180). Also "the 101-words, 100-slots example" (182), and "the signature trick from the start" (362), from 2 days earlier and answered "I don't know". |
| Predictions opened cold | Rows 7, 9, 11, 17 and 19 had no words before the card. Twice the tutor wrote its lead-in *after* the card ("The card above has a new prediction…", 1187), and Lati drops text after a card (`engine.ts:1470`). Checks need 40 characters of text first (`engine.ts:2042`); predictions have no such rule, and the Predict prompt (`prompts.ts:110`) never asks for a setup. |
| Side topics and filler | "comes up when we get to cracking" (357), "password-cracking topic coming later" (319), "Next is a short question on this." (277, 392). |
| Confusion went into graded answers | "I'd like to take a step back" (115) and the line at 372 were written as card answers, because there is no place to raise them near the card. |
| A literal `\n\n` in 10 of the first 12 cards | The second escape is always followed by a capital letter (`wrote.\n\nWhat`). `toolAsk` stores the question verbatim (`engine.ts:2099`), and the renderer shows it as is. |
| The prompt's only length rule | "Write as long as the idea needs and no longer" (`prompts.ts:51`). Measure says "under a minute" and Practice "a sentence or two"; Teach cards have no rule. |

Row 21 showed the fix works: a 147-word repair with a small table, after which the two cases finally made sense.

## Relation to `flow.md`

`flow.md` (a separate proposal, now at revision 6) changes what non-target checks ask for: "one move", plus a grade rule. To measure that, it holds lesson length and shape steady between its baseline (its Phase 1a) and the change (1b). Its earlier ~250-word cap is gone.

- **Ship this proposal first,** then start `flow.md`'s 1a baseline on top of it. Its comparison stays clean, because both its baseline and its change run with these lesson rules, and nothing of `flow.md` is built yet.
- **Check wording.** §1's "asks one thing" is compatible with `flow.md`'s "one move and one reason". Whichever lands second merges into the other's Check wording rather than adding a parallel rule.
- Nothing here touches `flow.md`'s other items: Measure, instruments, the resume cue, the chips, and view redaction.

## The changes, ranked

### 1. One question per card, and every card stands on its own (prompt)

Add to the core **Cards** section, after the first bullet:

> - Everything a card uses must be in the card or the text just above it. The learner never sees your thinking, and earlier days are out of view: restate anything older in one line.
> - A predict, check, probe or measure card asks one thing. Give the case in two or three sentences, saying plainly what's given and what they have to work out, then put the question last, in its own paragraph. About 60 words in all, not counting choices. A milestone task, the final task and a practice problem can take a longer setup, but each still ends in one clear ask.
> - Text after a card is never shown.

The existing first bullet ("Put all setup above it") stays for every step except a target's check step. That step drops text outside the card (`holdText`, `engine.ts:1093`; test at `engine.test.ts:1830`), so its job line gains: "Text outside the card isn't shown in this step: put every fact the case needs in the card." Both `mode === "check"` branches in `jobs.ts` get it: the milestone check (`:178`) and the final task (`:167`), which also runs with `holdText`.

Teach's Check line "each likely mistake should lead to its own distinct wrong answer" stays: it's about the *options*, not about asking several things. Practice's "a longer chain" (`prompts.ts:152`) and the milestone criteria (`prompts.ts:124`) are untouched by the 60-word line, because the line exempts them.

- **Fixes:** the four-part check, the mirror scenario, the phantom examples, and lead-ins written after a card.
- **Cost:** a prompt edit, with possibly more turns per idea, each one shorter. Grading is unchanged.
- **How we'd know:** spot-check new cards for one question, 60 words or fewer on the four short kinds, and no unseen references. Answers that say "I don't understand the question" should disappear.

### 2. A prediction needs a lead-in (prompt, plus one engine rule)

- **Prompt.** In Teach's **Predict** section, after the sentence "Skip it during repairs, or when they want it explained or seem low on energy.", add: "Set up the case in a sentence or two above the card." Placed any earlier, it would make the next "it" point to the case.
- **Engine.** Next to the check rule at `engine.ts:2042`, `toolAsk` refuses `kind: "predict"` when no visible text has been written since the last grade (`ctx.textSinceGrade === 0`). The message: "Set up the new case in your reply first (a sentence or two; text after a card is never shown), then ask the prediction." It's a backstop for the empty case only. A 40-character floor like the check rule's would refuse a fine lead-in such as "Both recipes have eight slots." (30 characters). Because the prompt asks for a setup, the refusal isn't a routine extra call.
- **Known limit, accepted.** Feedback written after a grade counts as text, so a "Right: …" passes without a setup for the new case. The prompt line covers that case.
- **Fixes:** the cold opens at rows 7, 9, 11, 17 and 19.
- **Cost:** tiny; it reuses the counter the check rule uses. Retry, supersede and grading are untouched.
- **Tests:** a predict call with no text before it is refused, and one with a sentence before it passes. Four existing tests ask a prediction with no text first (`engine.test.ts:295`, `:1093`, `:1817`, `:1975`); their scripts write a line first.

### 3. A fixed shape for a Teach turn, and formatting that replaces prose (prompt, plus small renderer and CSS changes)

**In the core Voice section,** replace `prompts.ts:51` with:

> - Keep explanations under ~250 words unless the idea needs more; if it needs much more, it is two ideas.
> - Lead with the idea, then one worked example. Short paragraphs. When you compare two or more things on the same points, use a table. For steps, use a short numbered list or a one-line arrow chain (`input → hash → digest`). Use at most two bold lead-ins.
> - Use Markdown, and LaTeX for math ($x^2$, $$\\int f$$).

**In Teach's Explain section,** add:

> A turn has at most three parts: a sentence or two on their answer, the new idea, the card. Teach one idea per turn; keep side notes and "we'll see later" out.

The turn shape is only for Teach. Practice hints, side answers and Measure keep their own rules. `prompts.ts:50`'s "Cut any sentence that doesn't teach" stays and covers the filler.

**Tables:**
- Each `<table>` is wrapped in a `<div class="table-wrap">` with `overflow-x: auto`, because a `display: table` element ignores its own `overflow-x`. The renderer override wraps marked's default output rather than rewriting it: `'<div class="table-wrap">' + Renderer.prototype.table.call(this, token) + '</div>'`. DOMPurify keeps `class` by default.
- The `Marked` instance and its parse step move to a DOM-free module (`lib/markdown-parse.ts`), so Vitest in Node can test the wrapper. DOMPurify needs a DOM, and `markdown.tsx`'s top-level `addHook` throws without one.
- `.prose th, .prose td` get `overflow-wrap: normal`, so cells don't break words mid-word under `.prose`'s `overflow-wrap: anywhere` (`styles.css:153`).
- Header cells get a fill.

- **Fixes:** the 392–491-word walls, the side topics, and comparisons buried in bold paragraphs.
- **How we'd know:** the median explanation plus card comes in at 300 words or fewer, with none over 400, and comparisons use tables. A wide table scrolls inside the 720px column and in a narrow window.

### 4. Fix the literal `\n` where card text is shown (renderer)

The renderer gets a pure function, `unescapeNewlines(text)`, in `apps/web/src/lib`. It turns each literal `\n` (a backslash then `n`, not preceded by another backslash) into a real newline, except inside `$$…$$`, `$…$`, inline backticks and fenced code. Math spans are found with the same rule the renderer uses (marked-katex-extension's inline and block rules, `nonStandard: true`), so spaced math like `$ \nabla f $` is skipped exactly as KaTeX will render it. One extra rule: a `$…$` span that contains a literal `\n\n` isn't math, so prices like `$10` and `$20` don't hide a paragraph break.

CardView runs it before `Markdown` on every place card text is shown:
- the `question`;
- each choice while picking;
- the learner's chosen answer in the answered view (`CardView.tsx:129`);
- an open problem's "Last attempt" (`:64`), on the chosen answer only, rendered with `Markdown` like the answered view. The learner's typed text is never converted: they may mean a literal `\n`;
- `feedback` and `modelSolution`.

- **Why in the renderer:** it also repairs the cards already stored, which still show `\n\n`. The stored strings stay as they are, so the choice string sent with an answer still matches the stored choice exactly.
- **No letter rule:** outside math, `\neq` means nothing to KaTeX, so nothing is lost.
- **Tests:**
  - `"wrote.\\n\\nWhat"` becomes `"wrote.\n\nWhat"`;
  - `"a\\n\\nb"` becomes `"a\n\nb"`;
  - `"Alice pays $10.\\n\\nBob pays $20."` gets its paragraph break;
  - `"$a \\neq b$"`, `"$ \\nabla f $"`, `"$$\\nabla f$$"`, `` "`\\n`" `` and `"\\\\n"` are unchanged.

### 5. "Unclear? Ask before you answer" (UI, the chat job, and one optional RPC input; nothing stored)

**Where it sits.**
- A quiet one-line trigger **just above every open card**, outside `CardView`'s key scope. It reads "Something unclear? Ask before you answer". It shows on predict, check, probe, measure and problem cards, including target checks, whose lesson sits in the message before.
- Clicking it opens a slim, auto-growing textarea with **Ask** (⌘↵) and **×**.
- It sits there, not at the top of the explanation, for three reasons:
  - the learner reaches it when the reading ends and the question starts;
  - it stays on screen when Chat scrolls the new card into view (`Chat.tsx:104`);
  - the worst confusion in the chat was about the question itself (372).

**What sending does.**
- `rpc("chats.send", { chatId, text, cardId })` is called at once. That's the existing side-question path, with the same `message` job, the same storage and the same Retry and Stop.
- `cardId` is an optional RPC input; it's validated, never stored. When it's present, `send` refuses unless the chat is idle (nothing running or queued) and that card is still the open card as the engine sees it: `engine.openCardId(chatId)` (`engine.ts:652`), which leaves out stale cards that `repo.openCard` still returns: "The tutor is busy; your question is still in the box." or "That card is closed." The box keeps its draft and shows the message. If the card closed meanwhile (a Skip landing during the send), the box unmounts with it, so the draft moves into the bottom composer through its `seed` prop, with the refusal as a toast; the text is never lost. So a question from the box is never queued behind another step, and a rescope can't drop it (`engine.ts:519`). The bottom composer sends without `cardId`, as today.
- On a successful send, the box closes and its draft clears. Chat sets `stick.current = true` and scrolls to the bottom, so the reply and the activity line are followed even if the learner had scrolled up (`Chat.tsx:129`).
- It isn't attached to the answer, where it would be graded. It isn't queued until after the answer either: the point is to clear things up *before* answering.

**While the tutor is writing.** Typing is allowed; Ask is disabled until the job is done, just as on the card's form: "only sending waits". The draft is kept per card in memory, like the card's `drafts`. The server check above covers the race where a job starts between the click and the send.

**The open card.**
- It stays open and keeps its draft. Answering is locked while the reply runs, as today.
- Typing in the box never fires A–D or 1–5: the key handler only reacts inside `scopeRef` (`CardView.tsx:267`).
- CardView's refocus on unlock (`CardView.tsx:256`) also skips focus that sits inside the reading box (`[data-reading-box]`), even when the box is empty. Otherwise, opening the box during a reply and then waiting would let the unlock pull focus into the card.
- A side question doesn't make the card stale. `isStaleCard` looks only at claims and stage (`engine.ts:616`), and `supersede` lets a running `chat` job finish (`engine.ts:695`).

**Where the reply appears.**
- Below the card, as side answers do today.
- A small "Back to the card ↑" link shows under the **latest tutor message after the open card**, only while a card is open and no job is running or queued (`!job`). A reply between a text block and a tool call has no streaming text but isn't finished, and the `!job` check keeps the link away from it. A Skip or rescope during the reply closes the card, and then the link isn't shown.
  - No reply-to-card link is needed. Any tutor turn that opens a new card comes after the reply, so the open card above the latest reply is always the one the learner was reading.
- The link scrolls to the card and focuses it the way CardView does when a card opens (`CardView.tsx:258`): the answer box on a written card, the card itself on a choice card.

**What the tutor is told.** In `chatJob` (`jobs.ts:251`), the open-card branch takes the card's kind, and whether it's a target's check, from the engine (`engine.ts:1784`, `isTarget`). It also takes the card's choices, lettered in display order. After a Stop clears the session, the recap (`engine.ts:1539`) carries only the question, and "what does C mean?" needs the choices. There are three cases:

> - **Probe, measure, or a target's check** (they test what the learner can do *without* being taught): "An open card is waiting for their answer: "…". If they're unsure what it's asking, clarify only the question: what's given and what they have to work out. Don't teach the idea or hint at the answer. If they don't know it, tell them "I don't know" is a fine answer. Otherwise answer their message briefly. Then point them back to the card. Don't create a new card."
> - **Predict or a plain check:** "An open card is waiting for their answer: "…". If something is unclear, clarify or re-explain only that part, a different way (an example or a small table beats more words), in a few sentences. Don't answer the card or hint at its answer. If they say your writing is too long or too dense, write shorter from here on. Otherwise answer their message briefly. Then point them back to the card. Don't create a new card."
> - **Problem:** unchanged ("…Answer their message, then point them back to it…"). The core rule "if they ask for help with an open practice problem, use the hint ladder" (`prompts.ts:63`) keeps applying.

"From here on" lasts as long as the tutor's session. Moving on clears the session (`setProviderSession(null)`), and that's acceptable: the prompt rules in §3 carry the length anyway.

**The bottom composer is unchanged.** Its "Answer in the card above, or ask a side question…" placeholder stays.

**How we'd know:** messages sent while a card is open (about zero today), and fewer confused or meta answers written into cards.

### 6. The reason box can close (bug fix)

When `card.choices && showWhy`, the box shows a small **× Remove reason** at its top right, and Esc does the same when the box is empty. Removing:
- clears `text`, so hidden text is never sent as a reason;
- sets `showWhy(false)`;
- updates the draft;
- moves focus to the card scope, so A–D and 1–5 work again.

`typingHere` and its focus and blur handlers are deleted with `keysHint` (§7), their only reader.

- **Test:** open the box, type, Remove, pick B, Answer: the answer is sent with `reasoning: ""`. After Remove, pressing A selects A.

### 7. Help behind icons, not always on screen (UI)

**The keys line goes.**
- `keysHint` is removed. A muted keyboard icon button at the right end of the card's header row opens a small popover on hover, focus or click. The header has room; the action row is already near full width with the scale, I don't know and Answer. The learner asked for hover; click and focus make it work on a trackpad tap and from the keyboard.
- The popover lists only the keys that work on this card:
  - `A–‹last› pick` on a card with choices, where the last letter comes from the actual number of choices, as `keysHint` does today (`CardView.tsx:295`);
  - `1–5 how sure` when the card asks for confidence (not on predictions). On a written card it reads `1–5 how sure (outside the text box)`, since digits type into the box;
  - `⌘↵ answer` always.
- Both popovers are portalled to the body, like `Menu.tsx`, so the card's `overflow-hidden` can't clip them. Because a portal sits outside the card's DOM scope, which the key handler checks (`CardView.tsx:267`):
  - the popover content isn't focusable, and `onMouseDown` prevents default, so clicking inside it leaves focus on the icon, inside the card;
  - Esc and closing return focus to the card scope, so A–D and 1–5 keep working.
- **Open state:**
  - hover and focus open the popover, and a click pins it; the two states are tracked separately, so the click that follows a hover doesn't close it;
  - hover-out closes it after a short delay, and the popover stays open while the pointer is over it;
  - Esc, an outside click, scroll and resize close it and clear the pin, as `Menu.tsx:86` does.

**The confidence legend goes behind an ⓘ.** The always-visible "1–2 count as a guess" next to the scale moves into an ⓘ after "How sure?". That also frees the idle width of the label slot (`CardView.tsx:479`). The popover text follows `guessZone`:
- **On a card with a guess zone:** "How sure are you? 1–2 count as a guess: a right answer won't mark the idea known."
- **On a criteria-graded card (milestone or final task):** "How sure are you? It's recorded with your answer; this one is graded on its criteria."

The tint on 1–2, the label after a pick (with "· counts as a guess"), and the nudge when Answer is pressed without a pick all stay as they are.

**Accessibility:** both icons are buttons with an `aria-label` ("Keyboard shortcuts", "About how sure"), and their popovers are disclosures (`aria-expanded`). Opening one can never submit the card.

## Cut, with reasons

| Cut | Why |
|---|---|
| Mermaid, charting libraries, model-written SVG | Frequent syntax and dark-mode breakage, a heavy dependency, and a poor fit for the 720px column. Tables, lists, arrow chains and KaTeX cover these subjects. Revisit only if a subject really needs drawings. |
| A hard word limit in the engine | Text streams live; refusing a turn after the learner has watched it arrive means retries and slow turns. Use the prompt first, and watch the numbers. |
| An engine check for questions with several parts | Too easy to get wrong. The prompt rule is enough. |
| Attaching reading notes to the answer, or a "revise the explanation" job or card state | It would get graded with the answer and delay help until after answering, and new card state breaks grading, Retry and supersede. The side-question path already does the job. |
| "Continue" pagination or collapsible sections | New card state; shorter text is the real fix. |
| Thumbs up/down or a stored feedback field | New state; the reading box carries the signal in the learner's own words. |
| Select text to quote it into the reading box | A nice later step. It isn't needed to fix the flow. |
| An always-open box above every explanation | Permanent clutter, which works against the learner's request for a cleaner UI. |
| Changing the bottom composer's placeholder (rev 1) | Probes and other cards still rely on it to say where side questions go. |
| Normalizing `\n` in the engine at `toolAsk` (rev 1) | Leaves the stored cards broken. The renderer fixes old and new cards alike. |
| A 40-character floor before a prediction (rev 2) | Refuses short, fine lead-ins. Only an empty lead-in is refused. |
| A stored reply-to-card link for "Back to the card" (round 3) | New state for no gain: the open card above the latest reply is always the one in question. |
| Anchoring popovers inside the card (rev 2) | It can still clip at the card's edges; portalling can't. |
| Acknowledging Ask only once the worker has started the job (round 4) | A Change of scope in the moment between them drops the queued question, but with today's notice ("Your waiting message wasn't sent to the tutor. Send it again…", `engine.ts:519`), and the question stays in the chat. The learner triggered both actions; closing that gap means a new RPC handshake. |
| Unescaping the open card's question in the job text (round 4 nit) | The tutor reads `\n\n` fine; the web helper isn't available to the engine. |

## Phasing

All seven items ship together; they're small.
- Items 1–3 are prompts, one engine rule, and small renderer and CSS changes.
- Items 4–7 are the web UI, the `chatJob` cases, and the optional `cardId` on `chats.send`.

## Tests

- **Engine:**
  - a prediction with no text before it is refused, and with a short line before it passes; four existing scripts are updated;
  - `chatJob` gives each of its three cases its own text (a probe, a measure card, a target's check, a predict, a plain check, a problem);
  - `send` with a `cardId` is refused while a job runs or is queued, when that card is closed, and when it's stale (its idea marked known elsewhere), and nothing is stored; without a `cardId` it queues as today;
  - `chatJob`'s open-card text lists the choices, lettered in display order;
  - both check-step job lines (milestone and final task) carry the "every fact in the card" sentence;
  - a `message` sent while a card is open leaves the card open and answerable after the reply;
  - Skip or rescope during that reply leaves the reply to finish, and the card is then gone (existing behaviour, now with a test).
- **Web unit tests, in Node:** the `unescapeNewlines` cases (§4), and the table wrapper through the DOM-free parse module.
- **Prompts:** the new lines are checked for no LearnHarness phrasing.
- **Web UI, screenshots from a fixture:**
  - the reading trigger above a check, a probe and a target check;
  - the box open, disabled while a reply runs, and the reply followed after Ask;
  - "Back to the card" while the card is open (focusing the answer box on a written card), and gone after a Skip;
  - a refused Ask, which keeps its draft and shows why, and one refused because a Skip closed the card, whose text lands in the bottom composer;
  - "Back to the card" absent while a reply is between a text block and a tool call;
  - Remove reason, after which A–D work;
  - both popovers on a choice card, a written card, a prediction and a criteria-graded card; A–D still work after clicking inside the keys popover; a click after a hover pins it open; scrolling closes it;
  - a wide table at 720px and at a narrow width;
  - an old card with `\n\n`, now rendered as paragraphs, including the chosen answer once answered.
