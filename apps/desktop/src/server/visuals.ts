import { mkdirSync } from "node:fs";
import type { VisualProblem } from "@lati/contracts";
import { VISUAL_PROMPT, visualFaults, visualFrom, visualJob, visualRepairJob } from "@lati/learning-core";
import { ProviderFailure } from "@lati/providers";
import { Effect, Stream } from "effect";
import type { Role, TurnRunner } from "./tutor.ts";

/** Runs a visual and reports what breaks. Without one, only the written rules are checked. */
export type VisualCheck = (html: string) => Promise<VisualProblem[]>;

export interface VisualDraft {
  reply: string;
  html: string | null;
  problems: VisualProblem[];
}

export interface MadeVisual {
  /** The visual to show, or null: none of the drafts is fit to show, so the lesson keeps its words. */
  html: string | null;
  /** What was written, in order: the first try and, if that had problems, the repair. */
  drafts: VisualDraft[];
}

export interface VisualDeps {
  tutor: TurnRunner;
  /** Where the agent runs; nothing is kept there. */
  cwd: string;
  check?: VisualCheck;
}

const NO_VISUAL = 'The reply holds no visual: write one fenced lati-html block with a <figure class="k-fig"> and then a <script>.';
const shown = (draft: VisualDraft) => draft.html !== null && !draft.problems.some((p) => p.fatal);

/**
 * Writes the visual for one idea. The first draft is checked; if anything is wrong the model gets one chance to repair it,
 * and the better of the two is kept. A draft with a fatal problem is never shown.
 */
export const makeVisual = Effect.fn("makeVisual")(function* (deps: VisualDeps, input: { idea: string; lesson?: string; role?: Role }): Effect.fn.Return<MadeVisual, ProviderFailure> {
  const first = yield* draft(deps, input.role ?? "tutor", visualJob(input));
  if (!first.problems.length) return { html: first.html, drafts: [first] };
  const second = yield* draft(deps, input.role ?? "tutor", visualRepairJob({ ...input, reply: first.reply, problems: first.problems }));
  // The repair wins a tie: it is the one written knowing what to avoid.
  const best = [second, first].filter(shown).toSorted((a, b) => a.problems.length - b.problems.length)[0];
  return { html: best?.html ?? null, drafts: [first, second] };
});

const draft = Effect.fnUntraced(function* (deps: VisualDeps, role: Role, prompt: string): Effect.fn.Return<VisualDraft, ProviderFailure> {
  const reply = yield* write(deps, role, prompt);
  const html = visualFrom(reply);
  if (html === null) return { reply, html, problems: [{ text: NO_VISUAL, fatal: true }] };
  const faults = visualFaults(html);
  const { check } = deps;
  if (!check || faults.some((p) => p.fatal)) return { reply, html, problems: faults };
  const broken = yield* Effect.tryPromise(() => check(html)).pipe(
    // A check that could not run says nothing about the visual.
    Effect.catch((error) => Effect.logWarning("The visual check could not run", error).pipe(Effect.as<VisualProblem[]>([]))),
  );
  return { reply, html, problems: [...faults, ...broken] };
});

function write(deps: VisualDeps, role: Role, prompt: string): Effect.Effect<string, ProviderFailure> {
  const { tutor, cwd } = deps;
  const limits = tutor.limits();
  return Effect.suspend(() => {
    mkdirSync(cwd, { recursive: true });
    const blocks: string[] = [];
    return Stream.runForEach(tutor.run(role, { cwd, resumeSessionId: null, systemPrompt: VISUAL_PROMPT, prompt, tools: [], noWeb: true, ephemeral: true }), (event) =>
      Effect.sync(() => {
        if (event.type === "barrier") event.ack();
        else if (event.type === "text") blocks.push(event.text);
      }),
    ).pipe(Effect.map(() => blocks.join("\n\n").trim()));
  }).pipe(
    Effect.timeoutOrElse({
      duration: role === "quick" ? limits.quickMs : limits.turnMs,
      orElse: () => Effect.fail(new ProviderFailure({ failure: "stalled", message: "The visual took too long to write." })),
    }),
  );
}
