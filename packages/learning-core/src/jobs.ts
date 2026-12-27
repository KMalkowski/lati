import type { CardAnswer, CardKind, ClaimStatus, FactLine, GoalOutline, Stage, StudyPreferences } from "@lati/contracts";

export function formatPreferences(prefs?: Partial<StudyPreferences>): string {
  if (!prefs) return "";
  const lines: string[] = [];
  if (prefs.questionFormat === "choices") {
    lines.push(
      'Study preference (active): Multiple choice only. Every card you ask (including probes, milestones, and the final task) must have `choices` (3–4 options, or 3–6 with `multiple: true`) and a `modelSolution`. Never ask for written-only answers.',
    );
  }
  if (prefs.explanationLength === "brief") {
    lines.push("Study preference (active): Brief explanations. Keep explanations crisp (~80–120 words) with one compact example.");
  }
  return lines.join("\n");
}

export interface ClaimLine {
  id: string;
  name: string;
  statement: string;
  status: ClaimStatus;
  target?: boolean;
  tag?: string;
  premiseIds?: string[];
}

export function formatFacts(facts: readonly FactLine[]): string {
  return facts
    .map(({ id, ask, cue, answer, score, state }) => {
      const tried = score.attempts + score.choiceAttempts;
      return `- [${id}] ${cue} → ${answer} (${ask}) — ${state === "new" ? "not tried yet" : `${tried ? `right ${score.recalled + score.recognized} of ${tried}` : "shown once"}${state === "learning" ? ", needs another go" : ""}`}`;
    })
    .join("\n");
}

/** What a missing name or symbol means for the lesson, whatever the editable prompts say. */
export function factNote(facts: readonly FactLine[], lesson: boolean): string {
  if (facts.length === 0) return "";
  return `Facts used here, which Lati asks and brings back on its own:\n${formatFacts(facts)}\nIf the learner is missing one, tell them in a few words and go on with the reasoning. Forgetting one says nothing about whether they understand the idea: grade the reasoning alone, list the fact in missedFacts${lesson ? ", and never propose a premise for it" : ""}.`;
}

export interface AnsweredCard {
  id: string;
  kind: CardKind;
  question: string;
  choices: string[] | null;
  multiple?: boolean;
  answer: CardAnswer;
  answerKey: string | null;
  material?: string;
  rubric?: readonly { id: string; criterion: string }[];
  asked?: readonly string[];
}

export function formatClaims(claims: readonly ClaimLine[]): string {
  if (claims.length === 0) return "(none)";
  return claims
    .map((c) => {
      const tags = [c.status, c.target ? "target" : null, c.tag ?? null].filter(Boolean).join(", ");
      const rests = c.premiseIds && c.premiseIds.length > 0 ? ` — rests on ${c.premiseIds.join(", ")}` : "";
      return `- [${c.id}] ${c.name} (${tags}): ${c.statement}${rests}`;
    })
    .join("\n");
}

export function formatAnswer(card: AnsweredCard): string {
  const a = card.answer;
  const lines = [`Card ${card.id} (${card.kind}): ${card.question}`];
  if (card.material) lines.push(`Material shown in the card:\n${card.material}`);
  if (card.multiple) lines.push("Select all that apply. Compare the full set of picks against the key.");
  if (card.choices) lines.push(`Choices: ${card.choices.map((c, i) => `${String.fromCharCode(65 + i)}) ${c}`).join("  ")}`);
  if (a.reveal) {
    lines.push("Learner: stopped and asked to see the worked solution.");
  } else if (a.dontKnow && card.kind === "predict") {
    lines.push("Learner: skipped the prediction (\"Just explain it\").");
  } else if (a.dontKnow && card.kind === "problem") {
    lines.push("Learner: asked for a hint (stuck).");
    if (a.choice) lines.push(`Leaning towards: ${a.choice}`);
    if (a.text.trim()) lines.push(`Their work so far: ${a.text.trim()}`);
  } else if (a.dontKnow) {
    lines.push("Learner: \"I don't know\" (declined to guess).");
  } else {
    if (a.choice) lines.push(`Picked: ${a.choice}`);
    if (a.text.trim()) lines.push(`Answer: ${a.text.trim()}`);
    lines.push(`Confidence: ${a.confidence === null ? "not given" : `${a.confidence}/5`}`);
  }
  if (a.reasoning.trim()) lines.push(`Thought aloud (unedited, often dictated): ${a.reasoning.trim()}`);
  if (a.felt) lines.push(`Marked: too ${a.felt === "easy" ? "easy" : "hard"}`);
  if (card.rubric && card.rubric.length > 0) {
    lines.push(`Grade it against each criterion (grade with rubric: one { id, met } per id; Lati works out the verdict):\n${card.rubric.map((r) => `- ${r.id}: ${r.criterion}`).join("\n")}`);
  }
  if (card.answerKey) lines.push(`Your answer key: ${card.answerKey}`);
  if (card.asked && card.asked.length > 0) {
    lines.push(
      `Before answering, they asked a quick helper (a separate assistant) about this card:\n${card.asked.map((q) => `- ${q}`).join("\n")}\nThat shows what was unclear. Grade only the answer, but if it was your explanation or question, write clearer and shorter from here on.`,
    );
  }
  return lines.join("\n");
}

const ONLY_THE_CARD = "Text outside the card isn't shown in this step: put the facts the task needs in `material`.";

function job(body: string[]): string {
  return `<job>\n${body.filter((l) => l !== "").join("\n\n")}\n</job>`;
}

function formatOutline(outline: GoalOutline): string {
  const names = new Map(outline.milestones.map((m) => [m.key, m.name]));
  const lines = outline.milestones.map((m) =>
    m.dropped
      ? `- ${m.key}: ${m.name} [dropped: name it again, with this key, to bring it back]`
      : `- ${m.key}: ${m.name}: ${m.statement} (can do: ${m.canDo}; covers: ${m.preview.join("; ")})${m.after.length > 0 ? ` [after ${m.after.map((k) => names.get(k) ?? k).join(", ")}]` : ""}${m.facts ? ` [facts to recall: ${m.facts.name}${m.facts.only ? "; nothing else" : ""}]` : ""}${m.claimId ? " [started]" : ""}`,
  );
  return [`Subject: ${outline.subject}`, outline.capstone ? `Capstone: ${outline.capstone.name}: ${outline.capstone.statement} (can do: ${outline.capstone.canDo})` : "Capstone: none (one milestone)", ...lines].join("\n");
}

export function outlineJob(input: {
  goal: string;
  outline: GoalOutline | null;
  message: string | null;
  adding?: boolean;
  told?: string | null;
  asked?: string | null;
  leftOut?: readonly string[];
}): string {
  if (input.adding && input.outline) {
    return job([
      `Goal: ${input.goal}`,
      `Its outline so far:\n${formatOutline(input.outline)}`,
      `The learner wants to add: ${input.message ?? ""}`,
      "Call set_outline with the whole outline: every milestone above that isn't dropped, exactly as it is (same keys), plus the new ones (or a dropped one, by its key), each with the milestones it comes after. Add a capstone if there was none and there are now two or more milestones. If the request isn't clear enough to add anything, answer in one sentence instead.",
    ]);
  }
  if (!input.outline) {
    return job([
      `Goal, in the learner's words: ${input.goal}`,
      input.message ? `Learner's latest message: ${input.message}` : "",
      "Write the outline with set_outline, unless the goal first needs one clarifying question.",
    ]);
  }
  return job([
    `Goal, in the learner's words: ${input.goal}`,
    `The outline they're shaping:\n${formatOutline(input.outline)}`,
    input.told ? `You told them: ${input.told}` : "",
    input.asked ? `You asked: "${input.asked}". Their message may answer it.` : "",
    input.leftOut?.length ? `They unticked: ${input.leftOut.join(", ")}. If you rewrite the outline, drop those unless their message asks for them back.` : "",
    `Their message: ${input.message ?? ""}`,
    "If it changes the outline (an answer that moves it, or a request to add, drop, reorder, start elsewhere, a different focus), call set_outline with the whole new outline, keeping the keys of milestones that stay; in reading, say what you changed and why, and ask again only if a real fork remains. If it asks to start with a milestone that comes after others, say in one sentence what it waits on and keep the order, unless they ask to drop those. If it leaves the list as it is, don't call set_outline: say so in a sentence or two; the card stays open.",
  ]);
}

export function formatPath(outline: GoalOutline, currentClaimId: string | null, reached: ReadonlySet<string>): string {
  return outline.milestones
    .map((m) => `- ${m.key}: ${m.name}${m.dropped ? " [dropped]" : reached.has(m.key) ? " [reached]" : m.claimId && m.claimId === currentClaimId ? " [learning now]" : ""}`)
    .join("\n");
}

function pathInAnswer(path: string | null | undefined): string {
  return path
    ? `The milestones:\n${path}\nIf what they wrote isn't an attempt at the question but a request to skip this, move on or learn something else, don't grade it: call change_plan instead, say in one sentence what changes, and end your turn. A plain "I don't know", or a weak attempt, is an answer: grade it.`
    : "";
}

export function expandJob(input: {
  goal: string;
  subject: string;
  milestone: { id: string; name: string; statement: string; canDo: string; preview: readonly string[] };
  others: readonly string[];
  existing: readonly ClaimLine[];
  facts?: { name: string; only: boolean };
}): string {
  const m = input.milestone;
  if (input.facts?.only) {
    return job([
      `Goal: ${input.goal}`,
      `Subject: ${input.subject}`,
      `The milestone to build now:\n[${m.id}] ${m.name}: ${m.statement}\nCan do: ${m.canDo}\nCovers: ${m.preview.join("; ")}`,
      `It's facts only (${input.facts.name}): there are no ideas to draft and nothing to ask. Save the whole set with add_facts, in the order to learn them, in as many calls as it takes. Include every member its scope promises, and check any you doubt. Reuse a saved fact that asks the same thing by its id (search_claims finds them).`,
      "Then say in a sentence or two what the set covers, without giving any of the answers, and end your turn: Lati asks them next.",
    ]);
  }
  return job([
    `Goal: ${input.goal}`,
    `Subject: ${input.subject}`,
    `The milestone to build now:\n[${m.id}] ${m.name}: ${m.statement}\nCan do: ${m.canDo}\nCovers: ${m.preview.join("; ")}`,
    input.others.length > 0 ? `The goal's other milestones (leave their material to them): ${input.others.join("; ")}` : "",
    input.existing.length > 0 ? `Ideas this goal already has (reuse by existingId where this branch rests on them; never add premises under them):\n${formatClaims(input.existing)}` : "",
    `Build this milestone's branch and submit it with add_draft_tree: include the milestone itself as { key: "milestone", existingId: "${m.id}" } and make it the only target (targets: ["milestone"]). At most 25 new ideas, at most 4 levels below the milestone. Every link must end at the milestone or at an idea new in this tree: a reused idea is only ever a premise here.`,
    input.facts
      ? `This milestone also has facts to recall (${input.facts.name}). After the tree, and before asking anything, save them with add_facts and give each the ideas that use it in usedIn (draft keys work). A name, symbol, date or value is a fact, never a claim in the tree.`
      : "If the milestone turns out to need agreed names, symbols, dates or values from memory, save those with add_facts after the tree instead of drafting them as claims.",
  ]);
}

export function measureJob(input: {
  goal: string;
  claims: readonly ClaimLine[];
  answered: AnsweredCard | null;
  skippedLast?: boolean;
  knownLast?: string;
  next: string;
  path?: string | null;
}): string {
  return job([
    `Goal: ${input.goal}`,
    `Draft claims:\n${formatClaims(input.claims)}`,
    input.answered ? `The learner answered:\n${formatAnswer(input.answered)}\n\nGrade it first.` : "",
    pathInAnswer(input.path),
    input.skippedLast && !input.answered ? "They answered \"I don't know\" to your last question; Lati recorded it." : "",
    input.knownLast && !input.answered ? `They said they already know ${input.knownLast}, so Lati skipped that question and recorded it.` : "",
    input.next,
  ]);
}

export function teachJob(input: {
  goal: string;
  current: ClaimLine;
  premises: readonly ClaimLine[];
  attempt: number;
  answered: AnsweredCard | null;
  note: string | null;
  mode?: "probe" | "teach" | "check";
  target?: boolean;
  milestone?: { canDo: string; preview: readonly string[]; remaining?: readonly string[] };
  capstone?: { criteria: readonly string[]; needTradeoff: boolean };
  path?: string | null;
  facts?: readonly FactLine[];
  /** Thread is in multiple-choice-only mode: probes, milestones, and the final task use choices instead of free writing. */
  choicesOnly?: boolean;
}): string {
  if (input.mode === "check" && !input.answered && input.capstone) {
    const c = input.capstone;
    return job([
      `Goal: ${input.goal}`,
      `The final task: [${input.current.id}] ${input.current.name}: ${input.current.statement}`,
      `What the answer must show (Lati grades these; don't list them to the learner):\n${c.criteria.map((x) => `- ${x}`).join("\n")}`,
      input.choicesOnly
        ? 'Set one synthesis task (ask, kind "check", with 3–4 choices — or 3–6 with multiple: true — and a modelSolution): a realistic scenario in the subject\'s own setting that needs these skills together and makes them weigh one concrete tradeoff between milestones. Make every wrong option a plausible mistake. Don\'t name the milestones. Write nothing else.'
        : c.needTradeoff
          ? "Set one synthesis task (ask, kind \"check\", no choices): a realistic piece of work in the subject's own setting that needs these skills together, and that makes them weigh one concrete tradeoff between milestones. Name that tradeoff in `tradeoff`. Don't name the criteria or the milestones in the task. Write nothing else."
          : "Set a fresh synthesis task (ask, kind \"check\", no choices): a realistic piece of work that needs exactly these skills (and the tradeoff, if listed), not a variant of an earlier task. Don't name the criteria. Write nothing else.",
      ONLY_THE_CARD,
    ]);
  }
  if (input.mode === "check" && !input.answered) {
    return job([
      `Goal: ${input.goal}`,
      `Target just taught:\n${formatClaims([input.current])}`,
      input.note ?? "",
      input.choicesOnly
        ? input.milestone
          ? `Ask its check now (ask, kind "check", with 3–4 choices — or 3–6 with multiple: true — and a modelSolution): one fresh, realistic scenario in the goal's own setting testing whether they can ${input.milestone.canDo} (covering ${input.milestone.preview.join("; ")}), not a variant of the lesson's example. Write nothing else.`
          : 'Ask its check now (ask, kind "check", with 3–4 choices — or 3–6 with multiple: true — and a modelSolution): one fresh, realistic scenario in the goal\'s own setting that tests what the claim holds, not a variant of the lesson\'s example. Write nothing else.'
        : input.milestone?.remaining
          ? `Ask a focused follow-up (kind "check", no choices). Ask only for the missing part of the previous work. One short sentence can suffice. Use shortAnswer: true when possible. Never repeat the original assignment. ${milestoneRubric(input.milestone)}`
          : input.milestone
            ? `Ask its check now (ask, kind "check", no choices): one fresh, realistic task in the goal's own setting that asks for what the milestone holds, not a variant of the lesson's example. In \`rubric\`, give ${input.milestone.preview.length + 1} criteria the answer must meet, applied to this task: first "${input.milestone.canDo}", then one for each of: ${input.milestone.preview.join("; ")}. Don't list them to the learner. Write nothing else.`
            : 'Ask its check now (ask, kind "check", no choices): one fresh, realistic task in the goal\'s own setting that asks for what the claim holds, not a variant of the lesson\'s example. Write nothing else.',
      ONLY_THE_CARD,
    ]);
  }
  if (input.mode === "probe" && !input.answered) {
    return job([
      `Goal: ${input.goal}`,
      `Claim to probe now:\n${formatClaims([input.current])}`,
      `It rests on:\n${formatClaims(input.premises)}`,
      input.note ?? "",
      input.choicesOnly
        ? 'Probe it: one fresh case that needs the idea itself (ask, kind "probe", with 3–4 choices — or 3–6 with multiple: true — and a modelSolution). Don\'t teach, hint or predict first.'
        : 'Probe it: one fresh case that needs the idea itself, answered in their own words (ask, kind "probe", no choices, with a modelSolution). Don\'t teach, hint or predict first.',
      !input.choicesOnly && input.milestone ? milestoneRubric(input.milestone) : "",
    ]);
  }
  return job([
    `Goal: ${input.goal}`,
    `Claim to teach now:\n${formatClaims([input.current])}`,
    `It rests on:\n${formatClaims(input.premises)}`,
    factNote(input.facts ?? [], true),
    input.attempt > 1 ? `This is check attempt ${input.attempt} for this claim.` : "",
    input.note ?? "",
    input.answered
      ? `The learner answered:\n${formatAnswer(input.answered)}\n\n${
          input.answered.kind === "check" || input.answered.kind === "probe"
            ? "Grade it first. Don't repeat your grade feedback in your reply; it's on the card."
            : input.answered.answer.dontKnow
              ? input.target
                ? "Explain it directly, then end your turn: Lati asks its check next, in its own step."
                : "Explain it directly, then check."
              : input.target
                ? "Resolve the prediction and explain, then end your turn: Lati asks its check next, in its own step."
                : "Resolve the prediction, then explain."
        }`
      : input.target
        ? "Start teaching this claim. It's one of the goal's targets: teach it (a prediction first is fine), and end your turn without a check; Lati asks it next, in its own step."
        : "Start teaching this claim.",
    pathInAnswer(input.path),
  ]);
}

export function milestoneRubric(m: { canDo: string; preview: readonly string[]; remaining?: readonly string[] }): string {
  if (m.remaining) return `Only these points remain. Give exactly ${m.remaining.length} criteria in rubric in this order: ${JSON.stringify(m.remaining)}. Keep the criteria hidden. Do not retest other points.`;
  return `It's a milestone: in \`rubric\`, give ${m.preview.length + 1} criteria the answer must meet, applied to your case: first "${m.canDo}", then one for each of: ${m.preview.join("; ")}. Don't list them to the learner.`;
}

export function practiceJob(input: {
  review: readonly ClaimLine[];
  due: boolean;
  retest: readonly ClaimLine[];
  fresh: readonly ClaimLine[];
  answered: AnsweredCard | null;
  next: boolean;
  facts?: readonly FactLine[];
}): string {
  return job([
    factNote(input.facts ?? [], false),
    input.review.length > 0
      ? `${input.due ? "Due for review (these come first)" : "To review (none due yet; practicing early is fine)"}:\n${formatClaims(input.review)}`
      : "",
    input.retest.length > 0 ? `Missed or guessed earlier this session (retest each in a new situation):\n${formatClaims(input.retest)}` : "",
    input.fresh.length > 0
      ? `From their graph, not practiced here yet (taught elsewhere, say in LearnHarness; start each with an easy recall):\n${formatClaims(input.fresh)}`
      : "",
    input.answered
      ? `The learner submitted:\n${formatAnswer(input.answered)}\n\nIf they solved it or want to stop, grade it. If it's a wrong attempt, point to the first error and let them try again. If they're stuck or ask for help, give the next hint. If they're on track, let them continue.`
      : "",
    input.next ? "Pose the next problem." : "",
  ]);
}

export interface OpenCardInfo {
  kind: CardKind;
  question: string;
  choices: readonly string[] | null;
  material?: string;
  target: boolean;
}

function testsUntaught(card: OpenCardInfo): boolean {
  return card.kind === "probe" || card.kind === "measure" || (card.kind === "check" && card.target);
}

function describeCard(card: OpenCardInfo): string {
  const choices = card.choices ? `\nChoices: ${card.choices.map((c, i) => `${String.fromCharCode(65 + i)}) ${c}`).join("  ")}` : "";
  const material = card.material ? `\nMaterial shown in the card:\n${card.material}` : "";
  return `"${card.question}"${choices}${material}`;
}

export function chatJob(input: { stage: Stage | "practice" | "free"; message: string; openCard: OpenCardInfo | null; path?: string | null; prefs?: Partial<StudyPreferences>; recall?: { ask: string; cue: string } | null; dispute?: { attemptId: string; ask: string; cue: string; answer: string; response: string } | null }): string {
  if (input.dispute) {
    const d = input.dispute;
    return job([
      `The learner says a recall answer should have counted.\nQuestion: ${d.ask} — ${d.cue}\nExpected: ${d.answer}\nThey answered: ${d.response}`,
      `Decide it with settle_recall (attemptId "${d.attemptId}"). It counts if it means the same thing and nothing the question asks for is missing or wrong; look it up if you doubt it. A misspelling counts only if it couldn't be another answer. Then tell them the decision and why in one sentence.`,
    ]);
  }
  const card = input.openCard;
  let rule = input.stage === "free"
    ? "Answer their message. Help them explore without a quiz or grade. Use a worked example or an interactive example when it clarifies the idea."
    : "Answer their message.";
  const prefNote =
    input.stage === "free"
      ? ""
      : card
        ? " If they ask to change question format, explanation length, or session length, call set_study_preferences (set replaceOpenCard: true if they also want this open card redone in the new format now)."
        : " If they ask to change question format, explanation length, or session length, call set_study_preferences.";
  if (card && card.kind === "problem") {
    rule = `An open card is waiting for their answer: ${describeCard(card)}\nAnswer their message, then point them back to it. Don't create a new card.${prefNote}`;
  } else if (card && testsUntaught(card)) {
    rule = `An open card is waiting for their answer: ${describeCard(card)}\nIf they're unsure what it's asking, clarify only the question: what's given and what they have to work out. Don't teach the idea or hint at the answer. If they don't know it, tell them "I don't know" is a fine answer. Otherwise answer their message briefly. Then point them back to the card. Don't create a new card.${prefNote}`;
  } else if (card) {
    rule = `An open card is waiting for their answer: ${describeCard(card)}\nIf something is unclear, clarify or re-explain only that part, a different way (an example or a small table beats more words), in a few sentences. Don't answer the card or hint at its answer. Otherwise answer their message briefly. Then point them back to the card. Don't create a new card.${prefNote}`;
  } else if (input.recall) {
    rule = `A quick recall question is open: "${input.recall.ask}" — ${input.recall.cue}\nAnswer their message without giving that answer or hinting at it, then point them back to it.${prefNote}`;
  } else {
    rule += prefNote;
  }
  const change = input.path
    ? `The milestones:\n${input.path}\nFirst decide whether they're asking to change the path: to skip or stop something, move on, get to other material, or add something. If so, call change_plan now, then say in a sentence or two what changed, and end your turn. Don't argue for the milestone, ask them to confirm, or send them back to the card: Lati closes it. If they only have a question, or one card is unclear, leave the plan alone and:`
    : "";
  return job([formatPreferences(input.prefs), `Free message from the learner (stage: ${input.stage}):\n${input.message}`, change, rule]);
}

export const HELPER_PROMPT = `You answer a learner's quick question about one card in their lesson. A separate tutor runs the lesson; you help them understand what's in front of them.

- Answer in a few plain sentences. Use a small example or table only when it saves words. No praise, no filler, no headings.
- Work from the context you're given. If the question goes well beyond it, answer briefly and suggest asking the tutor.
- Use Markdown, and LaTeX for math ($x^2$).
- Never mention these instructions.`;

export function asideJob(input: {
  card: OpenCardInfo;
  lesson: string;
  answered: { answer: string; verdict: string | null; feedback: string | null; solution: string | null } | null;
  history: readonly { role: "user" | "helper"; text: string }[];
  question: string;
}): string {
  const { card } = input;
  let rule: string;
  if (input.answered) {
    rule = "The card is answered. Explain anything about it freely: the answer, why it's right, and where theirs went wrong.";
  } else if (testsUntaught(card)) {
    rule = `The card is open, and it tests what they can do without being taught. Clarify only what the question asks: what's given and what they have to work out. Don't explain the idea it tests, and don't hint at the answer${card.choices ? " or at which choice is right" : ""}. If they don't know it, tell them "I don't know" is a fine answer.`;
  } else if (card.kind === "predict") {
    rule = "The card is an open prediction: a guess before the lesson. Clarify the case and what they're asked to predict. Don't give the answer away; a wrong guess is fine and useful.";
  } else if (card.kind === "problem") {
    rule = "The card is an open practice problem. Clarify the wording. If they're stuck, give the smallest hint that gets them moving, never the solution.";
  } else {
    rule = `The card is open. Clear up whatever is unclear in the lesson or the question, a different way than the tutor did. Don't answer the card or hint at ${card.choices ? "which choice is right" : "its answer"}.`;
  }
  const answered = input.answered
    ? [
        `Their answer: ${input.answered.answer}`,
        input.answered.verdict ? `Verdict: ${input.answered.verdict}` : "",
        input.answered.feedback ? `Tutor's feedback: ${input.answered.feedback}` : "",
        input.answered.solution ? `Model solution: ${input.answered.solution}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";
  const history = input.history.map((m) => `${m.role === "user" ? "Learner" : "You"}: ${m.text}`).join("\n\n");
  return [
    "<context>",
    input.lesson.trim() ? `The tutor's lesson leading up to the card:\n${input.lesson.trim()}` : "",
    `The card (${card.kind}): ${describeCard(card)}`,
    answered,
    "</context>",
    rule,
    history ? `The conversation so far:\n${history}` : "",
    `Their question:\n${input.question}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function missingToolFollowUp(missing: string, extra: readonly string[] = []): string {
  return job([`You ended your turn without calling ${missing}. Call it now.`, ...extra]);
}
