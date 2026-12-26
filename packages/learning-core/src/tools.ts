import { CardKind, type JobKind, Verdict } from "@lati/contracts";
import { z } from "zod";
import { MAX_MILESTONES } from "./outline.ts";

/**
 * Tutor tool schemas (served over MCP by the desktop app). Every call is
 * validated against these; a bad call returns a clear error so the agent can
 * fix it and retry in the same turn.
 */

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
    subject: z.string().trim().min(2).max(80).describe("The subject, in 2–6 words, as the learner would say it."),
    capstone: z
      .object({
        name: z.string().trim().min(1).max(80).describe("2–6 words."),
        statement: z.string().trim().min(3).max(600).describe("One plain sentence: what holding the whole subject together amounts to."),
        canDo: z.string().trim().min(3).max(200).describe("What they'll be able to do at the end, in a line."),
      })
      .nullable()
      .describe("The goal's top claim, learned last through one written task. null for a narrow goal (one milestone)."),
    milestones: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z0-9-]{1,40}$/, "a short lowercase slug").describe("A short slug, kept across revisions."),
          name: z.string().trim().min(1).max(60).describe("2–5 words."),
          statement: z.string().trim().min(3).max(600).describe("One plain sentence: the milestone's central idea, true as stated."),
          canDo: z.string().trim().min(3).max(200).describe("What they'll be able to do once it's reached."),
          preview: z.array(z.string().trim().min(2).max(120)).min(2).max(3).describe("Two or three short lines on what it covers."),
          after: z.array(z.string().min(1)).max(MAX_MILESTONES - 1).describe("Keys of milestones it comes after (order only)."),
        }),
      )
      .min(1)
      .max(MAX_MILESTONES),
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
  ask: {
    kind: CardKind.describe("measure: a \"Where you are\" click. probe: a written question to settle what they hold, asked when Lati says so. predict / check: Teach cycle. problem: Practice."),
    question: z.string().trim().min(3).max(8_000).describe("Markdown; LaTeX for math."),
    material: z
      .string()
      .trim()
      .min(1)
      .max(3_000)
      .optional()
      .describe("Markdown shown in the card above the question: the table, list, code or excerpt the question uses. Up to 3,000 characters."),
    choices: z
      .array(z.string().trim().min(1).max(500))
      .min(2)
      .max(6)
      .optional()
      .describe(
        "Multiple-choice options. Measure: required, three or four. Probe, and any check on a goal's target: not allowed. Elsewhere: omit for a free answer. Lati shuffles them, so each must stand alone: never refer to a choice by letter or position, here or in modelSolution.",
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
      .min(2)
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
  },
  propose_premise: {
    claimId: z.string().min(1).describe("The claim the learner is stuck on."),
    ...claimText,
  },
  change_plan: {
    drop: z.array(z.string().min(1)).max(MAX_MILESTONES).optional().describe("Keys of milestones to take off the plan."),
    start: z.string().min(1).optional().describe("Key of the milestone to go to now, when they name one (even if it comes after others). Omit it and, if the current milestone is dropped, Lati starts the next one."),
    add: z.string().trim().min(3).max(500).optional().describe("What to add to the plan (or a dropped milestone to bring back), in the learner's words. Lati adds it in its own step."),
  },
} satisfies Record<string, z.ZodRawShape>;

export type ToolName = keyof typeof ToolInputs;
export type ToolInput<N extends ToolName> = z.infer<z.ZodObject<(typeof ToolInputs)[N]>>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  search_claims: "Search the learner's knowledge graph for claims with a similar meaning. Returns ids, names, statements and status.",
  get_claim: "Read one claim with its premises, dependents and evidence.",
  set_outline: "Write the goal's outline: the subject, its final claim (capstone) and its milestones in order. Lati shows it to the learner to shape and start.",
  add_draft_tree:
    "Submit the whole draft tree in one call: target claims, the claims they rest on, and premise → claim edges. Reuse existing claims with existingId.",
  ask: "Show the learner a question card. They answer in the card with their confidence, and can think aloud in a box above the answer. End your turn after calling it.",
  grade: "Grade the learner's answer on a card. Lati records the evidence and replies with what to do next.",
  propose_premise:
    "Propose a missing premise under a claim the learner is still stuck on after repairs. Lati teaches it next, then returns to the claim.",
  change_plan:
    "Change the learner's path because they asked: drop milestones, go to another one now, or add something. Lati applies it when your turn ends, closes the open question of a milestone they leave, and starts the next one.",
};

/** `change_plan` is offered only on a started goal with milestones, and in measure and teach only when the learner wrote something. */
export const TOOLS_BY_JOB: Record<JobKind, readonly ToolName[]> = {
  scope: ["search_claims", "set_outline"],
  draft: ["search_claims", "get_claim", "add_draft_tree", "ask"],
  measure: ["search_claims", "get_claim", "ask", "grade", "change_plan"],
  teach: ["get_claim", "ask", "grade", "propose_premise", "change_plan"],
  practice: ["get_claim", "ask", "grade"],
  chat: ["search_claims", "get_claim", "change_plan"],
};

/** Which card kinds a job may create. */
export const CARD_KINDS_BY_JOB: Record<JobKind, readonly CardKind[]> = {
  scope: [],
  draft: ["measure", "probe"],
  measure: ["measure", "probe"],
  teach: ["predict", "check", "probe"],
  practice: ["problem"],
  chat: [],
};

/**
 * A choice as the learner sees it, for spotting repeats: spacing, a closing full stop, and Markdown escapes in prose
 * (`Yes\.` renders as `Yes.`) don't make two choices different. Everything else may carry meaning, so it counts:
 * case (MB vs Mb), signs and operators (-1 vs 1, C vs C++), and anything inside code or math (`\n` vs `n`).
 */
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
