import type { CardAnswer, CardKind, ClaimStatus, GoalScope, JobKind, ScopeArea, Stage } from "@lati/contracts";

/**
 * Job instructions: the <job> user turn Lati sends the Tutor. Code steers,
 * the agent fills in. Kept terse; the method lives in the prompts.
 */

export interface ClaimLine {
  id: string;
  name: string;
  statement: string;
  status: ClaimStatus;
  target?: boolean;
  /** What "Where you are" found here: "placed" (the floor), "missed", "past the edge", "untested". */
  tag?: string;
  premiseIds?: string[];
}

export interface AnsweredCard {
  id: string;
  kind: CardKind;
  question: string;
  choices: string[] | null;
  answer: CardAnswer;
  answerKey: string | null;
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
  if (a.reasoning.trim()) lines.push(`Their thinking: ${a.reasoning.trim()}`);
  if (card.answerKey) lines.push(`Your answer key: ${card.answerKey}`);
  return lines.join("\n");
}

function job(body: string[]): string {
  return `<job>\n${body.filter((l) => l !== "").join("\n\n")}\n</job>`;
}

function formatAreas(areas: readonly ScopeArea[], mark?: (a: ScopeArea) => string): string {
  return areas.map((a) => `- ${a.id}: ${a.name}: ${a.line}${a.aim ? ` (they want: ${a.aim})` : ""}${mark ? mark(a) : ""}`).join("\n");
}

/**
 * Map the subject (no scope yet), or act on the learner's message while they pick areas: answer it, map again, or
 * confirm what they picked. `finished`: a finished goal from before areas, mapped after the fact (no picking).
 */
export function scopeJob(input: { goal: string; scope: GoalScope | null; reached: readonly string[]; message: string | null; finished?: boolean }): string {
  if (input.finished) {
    return job([
      `A goal the learner finished: ${input.goal}`,
      "Write its subject down as areas with set_scope, so they can see what else there is to learn. Suggest none (suggested: []). Don't ask anything.",
    ]);
  }
  if (!input.scope) {
    return job([
      `Goal, in the learner's words: ${input.goal}`,
      input.message ? `Learner's latest message: ${input.message}` : "",
      "Map the subject with set_scope, unless the goal first needs one clarifying question.",
    ]);
  }
  const reached = new Set(input.reached);
  return job([
    `Goal, in the learner's words: ${input.goal}`,
    `The areas they're picking from (subject: ${input.scope.subject}):\n${formatAreas(input.scope.areas, (a) => (reached.has(a.id) ? " [already reached in an earlier goal]" : ""))}`,
    `Suggested: ${input.scope.suggested.join(", ") || "none"}`,
    `Their message: ${input.message ?? ""}`,
    "If it clearly picks areas (or says the suggestion is fine), call confirm_scope. If it asks for a different map, call set_scope again, keeping the ids of areas that stay. Otherwise just answer it in a sentence or two; the picker stays open.",
  ]);
}

export function draftJob(input: { goal: string; learnerMessage: string | null; subject?: string; areas?: readonly ScopeArea[] }): string {
  return job([
    `Goal, in the learner's words: ${input.goal}`,
    input.learnerMessage ? `Learner's latest message: ${input.learnerMessage}` : "",
    input.areas && input.areas.length > 0
      ? `The learner picked these areas of ${input.subject}:\n${formatAreas(input.areas)}\n\nBuild the claim tree for them: one target per area (each with its area id and canDo), and submit it with add_draft_tree.`
      : "Draft the claim tree for this goal and submit it with add_draft_tree, unless the goal first needs one clarifying question.",
  ]);
}

export function measureJob(input: {
  goal: string;
  claims: readonly ClaimLine[];
  answered: AnsweredCard | null;
  /** The last question got "I don't know", which Lati recorded itself (no grading needed). */
  skippedLast?: boolean;
  /** What to ask now, as Lati worked it out. */
  next: string;
}): string {
  return job([
    `Goal: ${input.goal}`,
    `Draft claims:\n${formatClaims(input.claims)}`,
    input.answered ? `The learner answered:\n${formatAnswer(input.answered)}\n\nGrade it first.` : "",
    input.skippedLast && !input.answered ? "They answered \"I don't know\" to your last question; Lati recorded it." : "",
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
  /**
   * "probe": find out first whether they hold it, in their own words, before any teaching. "check": a goal's target was
   * just taught; ask its check, and nothing else.
   */
  mode?: "probe" | "teach" | "check";
  /** The claim is one of the goal's targets: its check comes in its own step, after the lesson. */
  target?: boolean;
}): string {
  if (input.mode === "check" && !input.answered) {
    return job([
      `Goal: ${input.goal}`,
      `Target just taught:\n${formatClaims([input.current])}`,
      'Ask its check now (ask, kind "check", no choices): one fresh, realistic task in the goal\'s own setting that asks for what the claim holds, not a variant of the lesson\'s example. Write nothing else.',
    ]);
  }
  if (input.mode === "probe" && !input.answered) {
    return job([
      `Goal: ${input.goal}`,
      `Claim to probe now:\n${formatClaims([input.current])}`,
      `It rests on:\n${formatClaims(input.premises)}`,
      input.note ?? "",
      'Probe it: one fresh case that needs the idea itself, answered in their own words (ask, kind "probe", no choices, with a modelSolution). Don\'t teach, hint or predict first.',
    ]);
  }
  return job([
    `Goal: ${input.goal}`,
    `Claim to teach now:\n${formatClaims([input.current])}`,
    `It rests on:\n${formatClaims(input.premises)}`,
    input.attempt > 1 ? `This is check attempt ${input.attempt} for this claim.` : "",
    input.note ?? "",
    input.answered
      ? `The learner answered:\n${formatAnswer(input.answered)}\n\n${
          input.answered.kind === "check" || input.answered.kind === "probe"
            ? "Grade it first."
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
  ]);
}

export function practiceJob(input: {
  review: readonly ClaimLine[];
  /** Whether any review is actually due (otherwise they're early practice on scheduled ideas, or retests). */
  due: boolean;
  /** Missed (or guessed) earlier this session: retest each in a new situation. */
  retest: readonly ClaimLine[];
  fresh: readonly ClaimLine[];
  answered: AnsweredCard | null;
  next: boolean;
}): string {
  return job([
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

export function chatJob(input: { stage: Stage | "practice" | "free"; message: string; openCard: string | null }): string {
  return job([
    `Free message from the learner (stage: ${input.stage}):\n${input.message}`,
    input.openCard
      ? `An open card is waiting for their answer: "${input.openCard}". Answer their message, then point them back to it. Don't create a new card.`
      : "Answer their message.",
  ]);
}

export function missingToolFollowUp(missing: string): string {
  return job([`You ended your turn without calling ${missing}. Call it now.`]);
}

export const JOB_FOR_STAGE: Record<Stage, JobKind | null> = {
  draft: "draft",
  measure: "measure",
  plan: null,
  teach: "teach",
  done: null,
};
