import { CardKind, ExplanationLength, type JobKind, QuestionFormat, Verdict } from "@lati/contracts";
import { z } from "zod";
import { MAX_FACTS_PER_CALL } from "./facts.ts";
import { MAX_MILESTONES } from "./outline.ts";

const claimText = {
  name: z.string().trim().min(1).max(80).describe("2–5 word label, like a glossary headword."),
  statement: z.string().trim().min(3).max(600).describe("One plain sentence, true as stated."),
};

export const ToolInputs = {
  search_claims: {
    query: z.string().trim().min(1).max(300).describe("Words describing the idea to look for."),
  },
  get_claim: {
    claimId: z.string().min(1),
  },
  set_outline: {
    subject: z.string().trim().min(2).max(48, "Shorten the subject to 48 characters or fewer: it names the goal everywhere.").describe("The subject, in 2–6 words, as the learner would say it."),
    capstone: z
      .object({
        name: z.string().trim().min(1).max(80).describe("2–6 words."),
        statement: z.string().trim().min(3).max(600).describe("One plain sentence: what holding the whole subject together amounts to."),
        canDo: z.string().trim().min(3).max(200).describe("What they'll be able to do at the end, in a line."),
      })
      .nullable()
      .describe("The goal's top claim, learned last through one written task. null for a narrow goal (one milestone), and for a goal made only of facts."),
    milestones: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z0-9-]{1,40}$/, "a short lowercase slug").describe("A short slug, kept across revisions."),
          name: z.string().trim().min(1).max(60).describe("2–5 words."),
          statement: z.string().trim().min(3).max(600).describe("One plain sentence: the milestone's central idea, true as stated."),
          canDo: z.string().trim().min(3).max(200).describe("What they'll be able to do once it's reached."),
          preview: z.array(z.string().trim().min(2).max(120)).min(2).max(3).describe("Two or three short lines on what it covers."),
          after: z.array(z.string().min(1)).max(MAX_MILESTONES - 1).describe("Keys of milestones it comes after (order only)."),
          facts: z
            .object({
              name: z.string().trim().min(2).max(60).describe("The set as the learner would say it, with its size and scope: '20 element symbols from your notes'."),
              only: z.boolean().describe("true: the milestone is nothing but these facts (capitals, vocabulary, dates), with no idea to reason out. false: it also teaches ideas that use them."),
            })
            .optional()
            .describe("Only when the learner must produce agreed names, symbols, dates or values from memory. Leave it out when they'd have a reference at hand."),
        }),
      )
      .min(1)
      .max(MAX_MILESTONES),
    insight: z.string().trim().min(10).max(700).optional().describe("Start teaching immediately with a short, concrete worked example of the subject. No quiz or planning here."),
    reading: z
      .string()
      .trim()
      .min(10)
      .max(400)
      .optional()
      .describe("To the learner, 1–2 sentences: the assumption about them that most shaped the list and that you're least sure of. On a revision: what you changed and why, in terms of what they told you."),
    question: z.string().trim().min(5).max(200).optional().describe("Your one question about that assumption. Omit it on a revision unless a real fork remains."),
    replies: z
      .array(z.string().trim().min(1).max(40))
      .min(1)
      .max(3)
      .optional()
      .describe("Only with a question: up to 3 short answers they might tap, in their voice, each a real answer to it that differs from what you assumed. Never 'as it is' or 'looks good' (Start means that), never a plain yes."),
  },
  add_draft_tree: {
    targets: z.array(z.string().min(1)).min(1).max(3).describe("The target's key: the milestone itself, as Lati says."),
    claims: z
      .array(
        z.union([
          z.object({ key: z.string().min(1).max(40), ...claimText }),
          z.object({
            key: z.string().min(1).max(40),
            existingId: z.string().min(1).describe("Reuse a claim already in the learner's graph."),
          }),
        ]),
      )
      .min(1)
      .max(60),
    edges: z
      .array(
        z.object({
          premise: z.string().min(1).describe("Key of the claim that is rested on."),
          claim: z.string().min(1).describe("Key of the claim that rests on it."),
        }),
      )
      .max(120),
  },
  add_facts: {
    name: z.string().trim().min(2).max(60).describe("The set's name: 'Element symbols'. The same name again adds to that set."),
    ask: z.string().trim().min(3).max(120).describe("The question every cue answers, without the cue: 'What is the chemical symbol?'"),
    askBack: z.string().trim().min(3).max(120).optional().describe("Only if the goal needs the other direction too: the question asked when the answer is shown and the cue is wanted ('Which element is this?'). Doubles the reviews."),
    exact: z.boolean().optional().describe("true when capitals or accents matter (Co is not CO)."),
    source: z.string().trim().max(200).optional().describe("Where the list and its scope come from: the learner's notes, a named reference and its date."),
    shown: z.boolean().optional().describe("Teach only: you just told the learner these, so Lati first asks them tomorrow."),
    facts: z
      .array(
        z.union([
          z.object({
            cue: z.string().trim().min(1).max(160).describe("What's shown: 'Iron'. Specific enough that only one answer fits."),
            answer: z.string().trim().min(1).max(160).describe("What they must produce: 'Fe'."),
            accept: z.array(z.string().trim().min(1).max(160)).max(8).optional().describe("Other answers you'd count as fully right (agreed spellings, short forms). Never near misses."),
            cueAccept: z.array(z.string().trim().min(1).max(160)).max(8).optional().describe("The same for the cue, when askBack is set."),
            lookalikes: z.array(z.string().trim().min(1).max(160)).max(4).optional().describe("Plausible wrong answers, for learners on multiple choice. Needed when the set has fewer than three different answers."),
            note: z.string().trim().max(240).optional().describe("One line of context shown after they answer: an origin, a contrast, a memory aid."),
            usedIn: z.array(z.string().min(1)).max(12).optional().describe("The ideas that use it: draft keys or claim ids. Omit it for the milestone itself."),
          }),
          z.object({
            existingId: z.string().min(1).describe("A fact search_claims returned that asks the same thing."),
            usedIn: z.array(z.string().min(1)).max(12).optional(),
          }),
        ]),
      )
      .min(1)
      .max(MAX_FACTS_PER_CALL),
  },
  ask: {
    kind: CardKind.describe("measure: a \"Where you are\" click. probe: a written question to settle what they hold, asked when Lati says so. predict / check: Teach cycle. problem: Practice."),
    question: z.string().trim().min(3).max(8_000).describe("Markdown; LaTeX for math."),
    diagnostic: z.string().trim().min(2).max(100).optional().describe("Teach only, kind predict: name one suspected prerequisite. Ask a small ungraded question about it using the current claim id."),
    material: z
      .string()
      .trim()
      .min(1)
      .max(3_000)
      .optional()
      .describe("Markdown shown in the card above the question: the table, list, code or excerpt the question uses. Up to 3,000 characters."),
    multiple: z.boolean().optional().describe("Select all that apply. Use with choices for two or more correct options, never for measure."),
    shortAnswer: z.boolean().optional().describe("One phrase or sentence in their own words, without choices."),
    choices: z
      .array(z.string().trim().min(1).max(500))
      .min(2)
      .max(6)
      .optional()
      .describe(
        "Multiple-choice options. Measure: required, three or four. Probe, and any check on a goal's target: not allowed unless this thread is set to multiple choice only. Elsewhere: omit for a free answer unless multiple choice only is active. Lati shuffles them, so each must stand alone: never refer to a choice by letter or position, here or in modelSolution.",
      ),
    claimIds: z.array(z.string().min(1)).min(1).max(8).describe("Every claim this question is about."),
    modelSolution: z
      .string()
      .trim()
      .min(1)
      .max(8_000)
      .optional()
      .describe("The answer you'd accept and why (problem: your worked solution). Required for measure, probe and problem cards. Hidden until graded."),
    rubric: z
      .array(z.string().trim().min(3).max(300))
      .min(1)
      .max(5)
      .optional()
      .describe("A milestone's probe or check: the criteria the answer must meet, as Lati asks (hidden until graded)."),
    tradeoff: z
      .string()
      .trim()
      .min(3)
      .max(300)
      .optional()
      .describe("The final task, when Lati asks: the one concrete tradeoff between milestones the task makes them weigh."),
  },
  grade: {
    cardId: z.string().min(1),
    moveOn: z.boolean().optional().describe("For a check or probe when the learner asks to stop repeating or move on instead of answering. No grade or verdict."),
    verdict: Verdict.optional().describe("measure / probe / check: the verdict on the answer."),
    results: z
      .array(z.object({ claimId: z.string().min(1), verdict: Verdict }))
      .min(1)
      .max(8)
      .optional()
      .describe("problem: one verdict per claim the problem exercised."),
    feedback: z.string().trim().max(2_000).optional().describe("One or two sentences shown on the card."),
    rubric: z
      .array(z.object({ id: z.string().min(1), met: z.boolean() }))
      .min(1)
      .max(10)
      .optional()
      .describe("A card with criteria: one result per criterion id. Lati works out the verdict from them."),
    missedFacts: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .optional()
      .describe("Ids of listed facts they got wrong or had to be given. Lati brings those back on their own, so leave them out of the verdict: grade only the reasoning."),
  },
  settle_recall: {
    attemptId: z.string().min(1),
    counts: z.boolean().describe("true when their answer is right by any fair reading."),
    accept: z.boolean().optional().describe("With counts: also accept this answer from now on."),
  },
  propose_premise: {
    claimId: z.string().min(1).describe("The claim the learner is stuck on."),
    reason: z.string().trim().min(8).max(300).optional().describe("Required for an early proposal. Tell the learner in one sentence why this specific foundation will help with the current lesson. No answers or private reasoning."),
    ...claimText,
  },
  change_plan: {
    drop: z.array(z.string().min(1)).max(MAX_MILESTONES).optional().describe("Keys of milestones to take off the plan."),
    start: z.string().min(1).optional().describe("Key of the milestone to go to now, when they name one (even if it comes after others). Omit it and, if the current milestone is dropped, Lati starts the next one."),
    add: z.string().trim().min(3).max(500).optional().describe("What to add to the plan (or a dropped milestone to bring back), in the learner's words. Lati adds it in its own step."),
  },
  set_study_preferences: {
    questionFormat: QuestionFormat.optional().describe('Set to "choices" for multiple choice only, or "mixed" for the default mix of choices and writing.'),
    explanationLength: ExplanationLength.optional().describe('Set to "brief" for shorter explanations, or "standard" for the default length.'),
    target: z.number().int().min(1).max(10).optional().describe("Questions per session (1–10)."),
    replaceOpenCard: z
      .boolean()
      .optional()
      .describe("Set true only when an unanswered open question card does not match the new format and the learner wants it redone right now."),
    reason: z.string().trim().min(3).max(200).describe("One short clause naming what the learner asked for."),
  },
} satisfies Record<string, z.ZodRawShape>;

export type ToolName = keyof typeof ToolInputs;
export type ToolInput<N extends ToolName> = z.infer<z.ZodObject<(typeof ToolInputs)[N]>>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  search_claims: "Search the learner's knowledge graph for claims with a similar meaning, and for saved facts. Returns ids, names, statements and status.",
  get_claim: "Read one claim with its premises, dependents and evidence.",
  set_outline: "Write the goal's outline: the subject, its final claim (capstone) and its milestones in order. Lati shows it to the learner to shape and start.",
  add_draft_tree:
    "Submit the whole draft tree in one call: target claims, the claims they rest on, and premise → claim edges. Reuse existing claims with existingId.",
  ask: "Show the learner a question card. They answer in the card with their confidence, and what they said aloud while reading comes with it. End your turn after calling it.",
  grade: "Grade the learner's answer on a card. Lati records the evidence and replies with what to do next.",
  add_facts:
    "Save facts the learner should be able to recall, each a cue and its answer, linked to the ideas that use them. Lati asks them in short rounds, grades them itself and brings each back on its own schedule.",
  settle_recall: "Decide a recall answer the learner says should have counted.",
  propose_premise:
    "Add a missing prerequisite under the current teaching claim when the learner identifies it, their reasoning shows it, or Lati requests it. Teach it next, then return.",
  change_plan:
    "Change the learner's path because they asked: drop milestones, go to another one now, or add something. Lati applies it when your turn ends, closes the open question of a milestone they leave, and starts the next one.",
  set_study_preferences:
    "Update this thread's study preferences (question format, explanation length, session length) when the learner explicitly asks for a change. Applies immediately and updates the UI.",
};

export const TOOLS_BY_JOB: Record<JobKind, readonly ToolName[]> = {
  scope: ["search_claims", "set_outline", "set_study_preferences"],
  draft: ["search_claims", "get_claim", "add_draft_tree", "add_facts", "ask", "set_study_preferences"],
  measure: ["search_claims", "get_claim", "ask", "grade", "change_plan", "set_study_preferences"],
  teach: ["search_claims", "get_claim", "ask", "grade", "propose_premise", "add_facts", "change_plan", "set_study_preferences"],
  practice: ["get_claim", "ask", "grade", "set_study_preferences"],
  chat: ["search_claims", "get_claim", "change_plan", "settle_recall", "set_study_preferences"],
};

export const CARD_KINDS_BY_JOB: Record<JobKind, readonly CardKind[]> = {
  scope: [],
  draft: ["measure", "probe"],
  measure: ["measure", "probe"],
  teach: ["predict", "check", "probe"],
  practice: ["problem"],
  chat: [],
};

export function choiceKey(choice: string): string {
  const shown = choice
    .split(/(`[^`]*`|\$[^$]*\$)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\\([!-/:-@[-`{-~])/g, "$1")))
    .join("");
  return shown.replace(/\s+/g, " ").replace(/[\s.]+$/, "").trim();
}

export function parseToolInput<N extends ToolName>(name: N, input: unknown): ToolInput<N> {
  return z.object(ToolInputs[name]).parse(input) as unknown as ToolInput<N>;
}

export function formatZodError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues
      .map((i) => `${i.path.length > 0 ? i.path.join(".") : "input"}: ${i.message}`)
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}
