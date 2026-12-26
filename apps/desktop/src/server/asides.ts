import { mkdirSync } from "node:fs";
import path from "node:path";
import type { AsideView, Card, Chat, Message, ServerEvent } from "@lati/contracts";
import { asideJob, HELPER_PROMPT, type OpenCardInfo } from "@lati/learning-core";
import { ProviderFailure } from "@lati/providers";
import { Effect, Exit, Fiber, Option, Schedule, Stream } from "effect";
import type { Repo } from "./repo.ts";
import { DELTA_EVERY } from "./runner.ts";
import type { TurnRunner } from "./tutor.ts";

const MAX_QUESTIONS = 20;

export interface AsidesDeps {
  repo: Repo;
  tutor: TurnRunner;
  sessionsDir: string;
  emit: (event: ServerEvent) => void;
  describe: (chat: Chat, card: Card) => OpenCardInfo;
}

/** Quick questions about one card, answered by the small model beside the lesson, never in its queue. */
export class Asides {
  private readonly runs = new Map<string, { fiber: Fiber.Fiber<void>; text: string }>();
  private closing = false;

  constructor(private readonly deps: AsidesDeps) {}

  get running(): boolean {
    return this.runs.size > 0;
  }

  view(chatId: string, cardId: string): AsideView {
    const run = this.runs.get(cardId);
    return { messages: this.deps.repo.asides(chatId, cardId), running: run !== undefined, streaming: run?.text ?? "" };
  }

  ask(chat: Chat, cardId: string, question: string): void {
    const { repo, emit } = this.deps;
    if (this.closing) throw new Error("Lati is closing.");
    const found = repo.findCard(chat.id, cardId);
    if (!found) throw new Error("That card no longer exists.");
    if (this.runs.has(cardId)) throw new Error("Wait for the answer to your last question.");
    const history = repo.asides(chat.id, cardId);
    if (history.filter((m) => m.role === "user").length >= MAX_QUESTIONS) throw new Error("That's a lot of questions on one card: ask the tutor in the chat instead.");
    const prompt = asideJob({
      card: this.deps.describe(chat, found.card),
      lesson: this.lessonBefore(chat.id, found.message, cardId),
      answered: answeredPart(found.card),
      history: history.flatMap((m) => (m.role === "error" ? [] : [{ role: m.role, text: m.text }])),
      question,
    });
    repo.insertAside(chat.id, cardId, "user", question);
    const settle = (exit: Exit.Exit<string, ProviderFailure>) => {
      this.runs.delete(cardId);
      if (Exit.hasInterrupts(exit) || !repo.chat(chat.id)) return;
      if (Exit.isSuccess(exit)) repo.insertAside(chat.id, cardId, exit.value ? "helper" : "error", exit.value || "The helper didn't answer. Ask again.");
      else repo.insertAside(chat.id, cardId, "error", Option.getOrUndefined(Exit.findErrorOption(exit))?.message.trim() || "The helper hit an error. Ask again.");
      emit({ type: "aside.changed", chatId: chat.id, cardId });
    };
    // Registered before it starts, so a second question can't slip in.
    const fiber = Effect.runFork(
      Effect.yieldNow.pipe(
        Effect.andThen(this.answer(chat.id, cardId, prompt)),
        Effect.onExit((exit) => Effect.sync(() => settle(exit))),
        Effect.exit,
        Effect.asVoid,
      ),
    );
    this.runs.set(cardId, { fiber, text: "" });
    emit({ type: "aside.changed", chatId: chat.id, cardId });
  }

  async shutdown(timeoutMs: number): Promise<boolean> {
    this.closing = true;
    const fibers = [...this.runs.values()].map((run) => run.fiber);
    return Option.isSome(await Effect.runPromise(Fiber.interruptAll(fibers).pipe(Effect.timeoutOption(timeoutMs))));
  }

  resume(): void {
    this.closing = false;
  }

  private answer(chatId: string, cardId: string, prompt: string): Effect.Effect<string, ProviderFailure> {
    const blocks: string[] = [];
    let current = "";
    let unsent = false;
    const shown = () => [...blocks, current].filter((t) => t.trim()).join("\n\n");
    const sendDelta = Effect.sync(() => {
      const run = this.runs.get(cardId);
      if (!unsent || !run) return;
      unsent = false;
      run.text = shown();
      this.deps.emit({ type: "aside.delta", chatId, cardId, text: run.text });
    });
    const work = Effect.gen({ self: this }, function* () {
      const cwd = path.join(this.deps.sessionsDir, chatId);
      mkdirSync(cwd, { recursive: true });
      yield* Effect.forkScoped(sendDelta.pipe(Effect.repeat(Schedule.spaced(DELTA_EVERY))));
      yield* Stream.runForEach(
        this.deps.tutor.run("quick", { cwd, resumeSessionId: null, systemPrompt: HELPER_PROMPT, prompt, tools: [], noWeb: true, ephemeral: true }),
        (event) =>
          Effect.sync(() => {
            if (event.type === "barrier") return event.ack();
            if (event.type === "text-delta") current += event.text;
            else if (event.type === "text") {
              blocks.push(event.text);
              current = "";
            } else return;
            unsent = true;
          }),
      );
      return shown().trim();
    });
    return Effect.scoped(work).pipe(
      Effect.timeoutOrElse({
        duration: this.deps.tutor.limits().quickMs,
        orElse: () => Effect.fail(new ProviderFailure({ failure: "stalled", message: "The helper took too long to answer. Ask again." })),
      }),
    );
  }

  /** The tutor's words that led up to a card: earlier in its own message, or the tutor message before it. */
  private lessonBefore(chatId: string, message: Message, cardId: string): string {
    const textOf = (parts: Message["parts"]) => parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");
    const own = textOf(message.parts.slice(0, message.parts.findIndex((p) => p.type === "card" && p.card.id === cardId)));
    if (own.trim()) return own;
    const messages = this.deps.repo.visibleMessages(chatId);
    const before = messages.slice(0, messages.findIndex((m) => m.id === message.id)).findLast((m) => m.role === "tutor");
    return before ? textOf(before.parts) : "";
  }
}

function answeredPart(card: Card): Parameters<typeof asideJob>[0]["answered"] {
  const { answer, verdict } = card;
  if (!answer || (card.kind === "problem" && verdict === null)) return null;
  const said = answer.knownAlready
    ? "(they said they already know this idea, so it was skipped)"
    : answer.dontKnow
      ? "I don't know"
      : [answer.choice, answer.text, answer.reasoning].filter((x) => x?.trim()).join(" · ") || "(no text)";
  // An answer still waiting for its grade mustn't be told the solution.
  return { answer: said, verdict, feedback: card.feedback, solution: verdict === null ? null : card.modelSolution };
}
