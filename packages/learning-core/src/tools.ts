import { CardKind, type JobKind, Verdict } from "@lati/contracts";
import { z } from "zod";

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
  set_scope: {
    subject: z.string().trim().min(2).max(80).describe("The subject the learner asked about, in 2–6 words."),
    areas: z
      .array(
        z.object({
          id: z.string().regex(/^[a-z0-9-]{1,40}$/, "a short lowercase slug").describe("A short slug, kept when re-mapping."),
          name: z.string().trim().min(1).max(60).describe("2–5 words."),
          line: z.string().trim().min(3).max(200).describe("One sentence: what the area covers."),
          aim: z.string().trim().min(1).max(200).optional().describe("What the learner wants from it, if they said."),
        }),
      )
      .min(1)
      .max(10),
    suggested: z.array(z.string().min(1)).max(3).describe("Ids of up to 3 areas to suggest for this goal."),
  },
  confirm_scope: {
    areaIds: z.array(z.string().min(1)).min(1).max(3).describe("The areas the learner picked, by id."),
  },
  add_draft_tree: {
    targets: z
      .array(
        z.union([
          z.string().min(1),
          z.object({
            key: z.string().min(1),
            area: z.string().min(1).describe("The id of the chosen area this target covers."),
            canDo: z.string().trim().min(3).max(200).describe("The target claim phrased as something the learner will be able to do."),
          }),
        ]),
      )
      .min(1)
      .max(3)
      .describe("The target claims, one per chosen area: what the learner will hold when the goal is reached."),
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
  },
  propose_premise: {
    claimId: z.string().min(1).describe("The claim the learner is stuck on."),
    ...claimText,
  },
} satisfies Record<string, z.ZodRawShape>;

export type ToolName = keyof typeof ToolInputs;
export type ToolInput<N extends ToolName> = z.infer<z.ZodObject<(typeof ToolInputs)[N]>>;

export const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  search_claims: "Search the learner's knowledge graph for claims with a similar meaning. Returns ids, names, statements and status.",
  get_claim: "Read one claim with its premises, dependents and evidence.",
  set_scope: "Write the subject down as areas and suggest which this goal should cover. Lati shows the learner the areas to pick from.",
  confirm_scope: "Confirm the areas the learner picked in their message. Lati then builds the plan for them.",
  add_draft_tree:
    "Submit the whole draft tree in one call: target claims, the claims they rest on, and premise → claim edges. Reuse existing claims with existingId.",
  ask: "Show the learner a question card. They answer in the card with their confidence (and, on choice cards, an optional reason). End your turn after calling it.",
  grade: "Grade the learner's answer on a card. Lati records the evidence and replies with what to do next.",
  propose_premise:
    "Propose a missing premise under a claim the learner is still stuck on after repairs. Lati teaches it next, then returns to the claim.",
};

export const TOOLS_BY_JOB: Record<JobKind, readonly ToolName[]> = {
  scope: ["search_claims", "set_scope", "confirm_scope"],
  draft: ["search_claims", "get_claim", "add_draft_tree", "ask"],
  measure: ["search_claims", "get_claim", "ask", "grade"],
  teach: ["get_claim", "ask", "grade", "propose_premise"],
  practice: ["get_claim", "ask", "grade"],
  chat: ["search_claims", "get_claim"],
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
