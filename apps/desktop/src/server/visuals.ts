import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Chat, ServerEvent, VisualProblem, VisualView } from "@lati/contracts";
import { VISUAL_PROMPT, visualFaults, visualFrom, visualJob, visualOffers, visualRepairJob, withoutExamples } from "@lati/learning-core";
import { ProviderFailure } from "@lati/providers";
import { Effect, Exit, Fiber, Option, Stream } from "effect";
import type { Repo } from "./repo.ts";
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
  check?: VisualCheck | undefined;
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

export interface VisualsDeps {
  repo: Repo;
  tutor: TurnRunner;
  sessionsDir: string;
  emit: (event: ServerEvent) => void;
  check?: VisualCheck | undefined;
}

const LESSON_LIMIT = 6_000;
const GAVE_UP = "The tutor couldn't get this picture to work. The explanation still stands on its own.";

/** The visuals a lesson offers, each drawn beside the lesson when the learner asks for it, never in its queue. */
export class Visuals {
  private readonly runs = new Map<string, Fiber.Fiber<void>>();
  /** Why the last try at a visual came to nothing. Forgotten on restart: the offer is simply there again. */
  private readonly failed = new Map<string, string>();
  private closing = false;

  constructor(private readonly deps: VisualsDeps) {}

  get running(): boolean {
    return this.runs.size > 0;
  }

  view(messageId: string, idea: string): VisualView {
    const key = keyOf(messageId, idea);
    const html = this.deps.repo.lessonVisual(messageId, idea);
    if (html !== null) return { state: "ready", html, error: null };
    if (this.runs.has(key)) return { state: "making", html: null, error: null };
    const error = this.failed.get(key) ?? null;
    return { state: error === null ? "none" : "failed", html: null, error };
  }

  make(chat: Chat, messageId: string, idea: string): void {
    const { repo, emit } = this.deps;
    if (this.closing) throw new Error("Lati is closing.");
    const key = keyOf(messageId, idea);
    if (this.runs.has(key) || repo.lessonVisual(messageId, idea) !== null) return;
    const message = repo.visibleMessages(chat.id).find((m) => m.id === messageId && m.role === "tutor");
    const texts = message?.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])) ?? [];
    if (!texts.some((text) => visualOffers(text).some((offer) => offer.idea === idea))) throw new Error("That visual isn't on offer any more.");
    this.failed.delete(key);
    const lesson = texts.map(withoutExamples).join("\n\n").slice(0, LESSON_LIMIT);
    const settle = (exit: Exit.Exit<MadeVisual, ProviderFailure>) => {
      this.runs.delete(key);
      if (Exit.hasInterrupts(exit) || !repo.chat(chat.id)) return;
      if (Exit.isSuccess(exit) && exit.value.html !== null) repo.saveLessonVisual(messageId, idea, exit.value.html);
      else this.failed.set(key, Exit.isSuccess(exit) ? GAVE_UP : Option.getOrUndefined(Exit.findErrorOption(exit))?.message.trim() || "The visual couldn't be drawn. Try again.");
      emit({ type: "visual.changed", chatId: chat.id, messageId });
    };
    // Registered before it starts, so a second press can't start another.
    const fiber = Effect.runFork(
      Effect.yieldNow.pipe(
        Effect.andThen(makeVisual({ tutor: this.deps.tutor, cwd: path.join(this.deps.sessionsDir, chat.id), check: this.deps.check }, { idea, lesson })),
        Effect.onExit((exit) => Effect.sync(() => settle(exit))),
        Effect.exit,
        Effect.asVoid,
      ),
    );
    this.runs.set(key, fiber);
    emit({ type: "visual.changed", chatId: chat.id, messageId });
  }

  async shutdown(timeoutMs: number): Promise<boolean> {
    this.closing = true;
    return Option.isSome(await Effect.runPromise(Fiber.interruptAll([...this.runs.values()]).pipe(Effect.timeoutOption(timeoutMs))));
  }

  resume(): void {
    this.closing = false;
  }
}

const keyOf = (messageId: string, idea: string) => `${messageId}\n${idea}`;
