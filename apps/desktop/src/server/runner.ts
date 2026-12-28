import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { Chat, JobKind, JobState, Message, MessagePart, ServerEvent } from "@lati/contracts";
import { MAX_TURNS_PER_JOB } from "@lati/learning-core";
import { ProviderFailure, type ProviderEvent, type TurnTool } from "@lati/providers";
import { Cause, Effect, Exit, Fiber, Option, Schedule, Stream } from "effect";
import { transaction } from "./db.ts";
import type { Repo } from "./repo.ts";
import type { Transcript } from "./transcript.ts";
import type { TurnRunner } from "./tutor.ts";

export const NOT_SENT = "not sent";
export const FINISHING = "Finishing up";
const RETRY_BUDGET_MS = 10 * 60_000;
export const DELTA_EVERY = "50 millis";

/** Overrides for tests. */
export interface Timing {
  stallMs: number;
  turnMs: number;
  retryBudgetMs: number;
  tickMs: number;
}

export type JobInput =
  | { type: "start" }
  | { type: "message"; text: string; messageId?: string; backgroundCardId?: string; note?: boolean; disputeId?: string; shaping?: { revision: number; leftOut: string[] } }
  | { type: "answer"; cardId: string }
  | { type: "next"; after?: "dontKnow" | "known"; fromCard?: string }
  | { type: "continue"; fromCard?: string; note?: "hard" | "known" | "reformat" }
  | { type: "expand"; milestoneId: string }
  | { type: "outline"; text: string };

/** One job, worked out and ready for the tutor. */
export interface Step {
  transcript: Transcript;
  kind: JobKind;
  promptVersions: Record<string, string>;
  systemPrompt: string;
  prompt(): string;
  tools(): TurnTool[];
  /** Tools the tutor still has to call before the step can end. */
  owed(): string[];
  /** The prompt for one more turn, asking for them. */
  followUp(owed: string[]): string;
  /** Held text is the tutor's answer after all: show it. */
  showsHeldText(): boolean;
  /** Both run inside the commit's transaction: before the step's writes become visible, and after. */
  beforeCommit(): void;
  afterCommit(): void;
  /** What to queue once it's committed. */
  next(): JobInput[];
}

export interface RunnerDeps {
  repo: Repo;
  tutor: TurnRunner;
  sessionsDir: string;
  emit: (event: ServerEvent) => void;
  timing?: Partial<Timing>;
  kindOf: (chat: Chat, input: JobInput) => JobKind | null;
  /** Null: there's nothing to run for this input any more. */
  prepare: (chat: Chat, input: JobInput, jobId: string, setPreview: (preview: JobState["preview"]) => void) => Step | null;
}

interface Running {
  jobId: string;
  input: JobInput;
  step: Step;
  state: JobState;
  turn: Fiber.Fiber<void, ProviderFailure> | null;
  stopping: "stopped" | "superseded" | null;
}

interface ChatRuntime {
  running: Running | null;
  queue: { input: JobInput; jobId: string }[];
  worker: { fiber: Fiber.Fiber<void> | null } | null;
}

const minutes = (ms: number) => {
  const n = Math.round(ms / 60_000);
  return n === 1 ? "1 minute" : `${n} minutes`;
};

const MARKERS = new Set(["superseded", "retired", NOT_SENT]);
// A provider can fail with any text: never store one that reads as our own marker.
const asErrorText = (message: string) => (MARKERS.has(message.trim().toLowerCase()) ? `Failed: ${message}` : message);

/** Runs each chat's jobs one at a time: the queue, the tutor's turns and their limits, stopping, and commit or discard. */
export class Runner {
  private readonly runtimes = new Map<string, ChatRuntime>();
  /** Steps being retired: a crash while that happens must not bring them back as a Retry. */
  private readonly retiring = new Set<string>();
  private shuttingDown = false;

  constructor(private readonly deps: RunnerDeps) {}

  private get repo() {
    return this.deps.repo;
  }

  state(chatId: string): JobState | null {
    return this.runtimes.get(chatId)?.running?.state ?? null;
  }

  queued(chatId: string): number {
    return this.runtimes.get(chatId)?.queue.length ?? 0;
  }

  busy(chatId: string): boolean {
    return this.state(chatId) !== null || this.queued(chatId) > 0;
  }

  anyRunning(): boolean {
    return [...this.runtimes.values()].some((rt) => rt.running);
  }

  anyBusy(): boolean {
    return [...this.runtimes.keys()].some((id) => this.busy(id));
  }

  /** The running job and what it has shown: its uncommitted writes can vouch for its own card. */
  current(chatId: string): { jobId: string; cardId: string | null } | null {
    const running = this.runtimes.get(chatId)?.running;
    return running ? { jobId: running.jobId, cardId: running.step.transcript.cardId } : null;
  }

  /** The running job's input, then the queued ones. */
  inputs(chatId: string): JobInput[] {
    const rt = this.runtimes.get(chatId);
    return rt ? [...(rt.running ? [rt.running.input] : []), ...rt.queue.map((q) => q.input)] : [];
  }

  enqueue(chatId: string, input: JobInput): string {
    const chat = this.repo.chat(chatId);
    const jobId = this.repo.insertJob(chatId, (chat && this.deps.kindOf(chat, input)) ?? "chat", {}, input, "queued");
    this.rt(chatId).queue.push({ input, jobId });
    this.deps.emit({ type: "chat.changed", chatId });
    this.startWorker(chatId);
    return jobId;
  }

  /** The learner moved on: the step under way goes without a trace. Side questions still get their answer. */
  supersede(chatId: string): void {
    const rt = this.rt(chatId);
    for (const q of rt.queue) if (q.input.type !== "message") this.repo.updateJob(q.jobId, { status: "cancelled", error: NOT_SENT });
    rt.queue = rt.queue.filter((q) => q.input.type === "message");
    if (rt.running && rt.running.state.kind !== "chat") {
      // Recorded now, so a quit before the step unwinds doesn't bring it back as a Retry.
      this.repo.updateJob(rt.running.jobId, { error: "superseded" });
      this.stop(rt.running, "superseded");
    }
    this.repo.retireFailedJobs(chatId);
  }

  /** Stops the chat and empties its queue. Returns how many of the learner's messages were never sent. */
  cancel(chatId: string): number {
    const rt = this.rt(chatId);
    const dropped = rt.queue.filter((q) => q.input.type === "message").length;
    for (const q of rt.queue) this.repo.updateJob(q.jobId, { status: "cancelled", error: NOT_SENT });
    rt.queue = [];
    if (rt.running) this.stop(rt.running, "stopped");
    return dropped;
  }

  /** For a chat already deleted. */
  forget(chatId: string): void {
    const rt = this.runtimes.get(chatId);
    if (!rt) return;
    rt.queue = [];
    if (rt.running) this.stop(rt.running, "stopped");
    else this.runtimes.delete(chatId);
  }

  recover(): void {
    for (const { jobId, chatId, retired } of this.repo.discardInterruptedJobs()) {
      if (!this.repo.chat(chatId)) continue;
      this.stripCards(chatId, jobId);
      this.repo.setProviderSession(chatId, null);
      if (!retired) this.repo.insertMessage(chatId, "system", [{ type: "notice", tone: "warning", text: "Lati closed during the last step, so it was undone. Retry to run it again." }]);
    }
    for (const { jobId, chatId, input } of this.repo.queuedJobs()) if (this.repo.chat(chatId)) this.rt(chatId).queue.push({ input: input as JobInput, jobId });
    this.startWorkers();
  }

  /** Stops every job and waits for them. True when all of them finished in time. */
  async shutdown(timeoutMs: number): Promise<boolean> {
    this.shuttingDown = true;
    const runtimes = [...this.runtimes.values()];
    for (const rt of runtimes) if (rt.running) this.stop(rt.running, "stopped");
    const workers = runtimes.flatMap((rt) => (rt.worker?.fiber ? [rt.worker.fiber] : []));
    return Option.isSome(await Effect.runPromise(Fiber.awaitAll(workers).pipe(Effect.timeoutOption(timeoutMs))));
  }

  /** The quit was called off. */
  resume(): void {
    this.shuttingDown = false;
    this.startWorkers();
  }

  private rt(chatId: string): ChatRuntime {
    let rt = this.runtimes.get(chatId);
    if (!rt) this.runtimes.set(chatId, (rt = { running: null, queue: [], worker: null }));
    return rt;
  }

  private changed(chatId: string): void {
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  private stop(running: Running, why: "stopped" | "superseded"): void {
    if (running.stopping !== "superseded") running.stopping = why;
    const turn = running.turn;
    // On a later tick: Effect would otherwise unwind this job, and start the next, inside the caller's own call.
    if (turn) Effect.runFork(Effect.yieldNow.pipe(Effect.andThen(Fiber.interrupt(turn))));
  }

  private startWorkers(): void {
    for (const chatId of this.runtimes.keys()) this.startWorker(chatId);
  }

  private startWorker(chatId: string): void {
    const rt = this.runtimes.get(chatId);
    if (!rt || rt.worker || rt.queue.length === 0 || this.shuttingDown) return;
    // Set before the fiber runs, so a worker that ends at once clears only its own mark, never a newer one's.
    const mark: { fiber: Fiber.Fiber<void> | null } = { fiber: null };
    rt.worker = mark;
    const hasWork = () => rt.queue.length > 0 && !this.shuttingDown && this.runtimes.get(chatId) === rt;
    mark.fiber = Effect.runFork(
      Effect.gen({ self: this }, function* () {
        while (hasWork()) {
          // Each job starts outside any transaction the caller holds.
          yield* Effect.yieldNow;
          if (!hasWork()) break;
          const { input, jobId } = rt.queue.shift()!;
          yield* Effect.suspend(() => {
            const running = this.begin(chatId, input, jobId);
            return running ? this.run(chatId, running) : Effect.void;
          }).pipe(Effect.catchCause((cause) => Effect.sync(() => this.crashed(chatId, jobId, cause))));
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (rt.worker !== mark) return;
            rt.worker = null;
            this.startWorker(chatId);
          }),
        ),
      ),
    );
  }

  private begin(chatId: string, input: JobInput, jobId: string): Running | null {
    const chat = this.repo.chat(chatId);
    if (!chat) return null;
    let running: Running | null = null;
    const setPreview = (preview: JobState["preview"]) => {
      if (!running || this.rt(chatId).running !== running) return;
      running.state = { ...running.state, preview };
      this.deps.emit({ type: "chat.changed", chatId });
    };
    const step = this.deps.prepare(chat, input, jobId, setPreview);
    if (!step) {
      this.repo.updateJob(jobId, { status: "done" });
      return null;
    }
    this.repo.startJob(jobId, step.kind, step.promptVersions);
    running = { jobId, input, step, state: { id: jobId, chatId, kind: step.kind, status: "running", activity: "Thinking", error: null }, turn: null, stopping: null };
    this.rt(chatId).running = running;
    this.changed(chatId);
    return running;
  }

  private run(chatId: string, running: Running): Effect.Effect<void> {
    const { step, jobId } = running;
    const turns = Effect.gen({ self: this }, function* () {
      let prompt = step.prompt();
      for (let turn = 1; ; turn++) {
        if (running.stopping) return yield* Effect.interrupt;
        this.repo.updateJob(jobId, { turns: turn });
        yield* this.turn(chatId, running, prompt, turn);
        const owed = step.owed();
        if (owed.length === 0) return;
        if (turn === MAX_TURNS_PER_JOB) {
          return yield* new ProviderFailure({
            failure: "validation_error",
            message: `The tutor didn't finish this step (it never called ${owed.join(", ")}). Retry, or rephrase in chat.`,
          });
        }
        prompt = step.followUp(owed);
      }
    });
    return Effect.gen({ self: this }, function* () {
      const fiber = yield* Effect.forkChild(turns);
      running.turn = fiber;
      if (running.stopping) yield* Fiber.interrupt(fiber);
      this.finish(chatId, running, yield* Fiber.await(fiber));
    });
  }

  private turn(chatId: string, running: Running, prompt: string, turn: number): Effect.Effect<void, ProviderFailure> {
    const { step } = running;
    const { transcript } = step;
    const { stallMs, turnMs, retryBudgetMs, tickMs }: Timing = { ...this.deps.tutor.limits(), retryBudgetMs: RETRY_BUDGET_MS, tickMs: 5_000, ...this.deps.timing };
    const live = { lastEventAt: Date.now(), retryingSince: null as number | null };
    const written = transcript.startTurn();
    const work = Effect.gen({ self: this }, function* () {
      const cwd = path.join(this.deps.sessionsDir, chatId);
      mkdirSync(cwd, { recursive: true });
      const tools = step.tools().map((tool) => this.guarded(chatId, running, tool));
      yield* Effect.forkScoped(Effect.sync(() => transcript.sendDelta()).pipe(Effect.repeat(Schedule.spaced(DELTA_EVERY))));
      const shouldStart = () => running.stopping === null;
      const run = (resumeSessionId: string | null, text: string) =>
        Stream.runForEach(this.deps.tutor.run("tutor", { cwd, resumeSessionId, systemPrompt: step.systemPrompt, prompt: text, tools, shouldStart }), (event) =>
          Effect.sync(() => {
            live.lastEventAt = Date.now();
            // Even while stopping: the provider waits on this.
            if (event.type === "barrier") return event.ack();
            if (running.stopping === null) this.onEvent(chatId, running, event, live);
          }),
        );
      const session = this.repo.providerSession(chatId);
      yield* run(session, session ? prompt : this.withRecap(chatId, transcript.id, prompt, turn)).pipe(
        Effect.catchIf(
          (failure) => failure.sessionLost === true && !this.complete(running),
          () =>
            Effect.suspend(() => {
              if (running.stopping) return Effect.interrupt;
              live.lastEventAt = Date.now();
              this.repo.setProviderSession(chatId, null);
              return run(null, this.withRecap(chatId, transcript.id, prompt, turn));
            }),
        ),
      );
    });
    const watchdog = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(tickMs);
        if (Date.now() - live.lastEventAt > stallMs) {
          return yield* new ProviderFailure({ failure: "stalled", message: `The tutor stopped responding for ${minutes(stallMs)}. Retry, or check the provider in Settings.` });
        }
        if (live.retryingSince !== null && Date.now() - live.retryingSince > retryBudgetMs) {
          return yield* new ProviderFailure({ failure: "provider_error", message: "The provider kept retrying for 10 minutes, so this step was stopped. Retry later." });
        }
      }
    });
    return Effect.raceFirst(Effect.scoped(work), watchdog).pipe(
      Effect.timeoutOrElse({
        duration: turnMs,
        orElse: () => Effect.fail(new ProviderFailure({ failure: "stalled", message: `This step ran for ${minutes(turnMs)} without finishing, so it was stopped. Retry it.` })),
      }),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (!this.repo.chat(chatId)) return;
          const failure = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined;
          if (failure?.discardText) written.discard();
          else if (running.stopping !== "superseded") written.keep();
        }),
      ),
    );
  }

  private guarded(chatId: string, running: Running, tool: TurnTool): TurnTool {
    return {
      ...tool,
      handler: async (input) => {
        // A call that arrives after the job ended must not write rows nobody will commit or discard.
        if (this.current(chatId)?.jobId !== running.jobId || running.stopping) return { text: "Error: this step has ended. Stop here.", isError: true };
        const { transcript } = running.step;
        const before = transcript.cardId;
        const result = await tool.handler(input);
        if (transcript.cardId !== before) {
          this.repo.insertJobEvent(chatId, running.jobId, "card_visible");
          this.setActivity(chatId, running, FINISHING);
        }
        return result;
      },
    };
  }

  private onEvent(chatId: string, running: Running, event: ProviderEvent, live: { retryingSince: number | null }): void {
    const { transcript } = running.step;
    switch (event.type) {
      case "session":
        return this.repo.setProviderSession(chatId, event.sessionId);
      case "text-delta":
        live.retryingSince = null;
        if (transcript.delta(event.text)) this.setActivity(chatId, running, null);
        return;
      case "text":
        return transcript.text(event.text);
      case "activity":
        return this.setActivity(chatId, running, transcript.cardId && !event.urgent ? FINISHING : event.label);
      case "retry":
        live.retryingSince ??= Date.now();
        return this.setActivity(chatId, running, event.message);
      case "done":
        live.retryingSince = null;
        return;
      case "heartbeat":
      case "barrier":
        return;
    }
  }

  private setActivity(chatId: string, running: Running, activity: string | null): void {
    if (running.state.activity === activity) return;
    running.state = { ...running.state, activity };
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /** The card is up and nothing is owed: the step stands, however its turn ends. */
  private complete({ step }: Running): boolean {
    return step.transcript.cardId !== null && step.owed().length === 0;
  }

  private finish(chatId: string, running: Running, exit: Exit.Exit<void, ProviderFailure>): void {
    const { jobId, step, stopping } = running;
    const outcome = this.outcome(running, exit);
    this.rt(chatId).running = null;
    if (!this.repo.chat(chatId)) {
      this.repo.discardJob(jobId, "cancelled", null);
      return this.forgetDeleted(chatId);
    }
    const brokeOff = Exit.isFailure(exit) && !Exit.hasInterrupts(exit);
    if (outcome.type !== "failed" && !brokeOff && stopping !== "superseded" && step.showsHeldText()) step.transcript.showHeld();
    if (stopping === "superseded") this.retire(chatId, jobId);
    else if (outcome.type === "stopped") {
      this.discard(chatId, jobId, "cancelled", null, {
        type: "notice",
        tone: "info",
        text: this.shuttingDown ? "Stopped when Lati quit. Retry to run this step again." : "Stopped. Retry to run this step again.",
      });
    } else if (outcome.type === "failed") {
      this.discard(chatId, jobId, "failed", asErrorText(outcome.message), { type: "notice", tone: "warning", text: outcome.message });
    } else {
      this.commit(chatId, running, exit);
    }
    this.deps.emit({ type: "graph.changed" });
    this.changed(chatId);
  }

  private outcome(running: Running, exit: Exit.Exit<void, ProviderFailure>): { type: "done" } | { type: "stopped" } | { type: "failed"; message: string } {
    if (Exit.isSuccess(exit)) return running.stopping === "stopped" && !this.complete(running) ? { type: "stopped" } : { type: "done" };
    const interrupted = Exit.hasInterrupts(exit);
    const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
    // A bug in Lati is never kept, even with its card on screen.
    if (!interrupted && !failure) {
      const defect = Cause.squash(exit.cause);
      return running.stopping === "stopped" ? { type: "stopped" } : { type: "failed", message: (defect instanceof Error ? defect.message : String(defect)) || "This step failed. Retry it." };
    }
    if (interrupted && !running.stopping) return { type: "failed", message: "This step was cut short. Retry it." };
    if (this.complete(running)) {
      if (failure) console.warn("[lati] the tutor's turn failed after its card was shown; keeping the step", failure.message);
      return { type: "done" };
    }
    if (running.stopping) return { type: "stopped" };
    return { type: "failed", message: failure?.message || "This step failed. Retry it." };
  }

  private commit(chatId: string, running: Running, exit: Exit.Exit<void, ProviderFailure>): void {
    const { jobId, step } = running;
    try {
      this.repo.commitJob(
        jobId,
        () => {
          if (!Exit.isSuccess(exit)) this.repo.setProviderSession(chatId, null);
          step.afterCommit();
        },
        () => step.beforeCommit(),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : `Couldn't save this step: ${String(error)}`;
      return this.discard(chatId, jobId, "failed", asErrorText(message), { type: "notice", tone: "warning", text: message });
    }
    if (step.transcript.cardId) this.repo.insertJobEvent(chatId, jobId, "card_answerable");
    if (running.stopping !== "stopped") for (const input of step.next()) this.enqueue(chatId, input);
  }

  private discard(chatId: string, jobId: string, status: "cancelled" | "failed", error: string | null, notice: MessagePart): void {
    transaction(this.repo.db, () => {
      this.repo.discardJob(jobId, status, error);
      this.stripCards(chatId, jobId);
      this.repo.setProviderSession(chatId, null);
      this.repo.insertMessage(chatId, "system", [notice]);
    });
  }

  private retire(chatId: string, jobId: string): void {
    this.retiring.add(jobId);
    const retire = (withMessages: boolean) =>
      transaction(this.repo.db, () => {
        this.repo.discardJob(jobId, "cancelled", "superseded");
        if (withMessages) for (const m of this.repo.messagesForJob(chatId, jobId)) this.repo.deleteMessage(m.id);
        this.repo.setProviderSession(chatId, null);
      });
    try {
      retire(true);
    } catch (error) {
      console.error("[lati] couldn't remove a retired step's messages", error);
      // Still retired, so it's never offered for Retry, even if its messages can't be deleted.
      retire(false);
      try {
        this.stripCards(chatId, jobId);
      } catch (stripError) {
        console.error("[lati] couldn't strip a retired step's cards", stripError);
      }
    }
    this.retiring.delete(jobId);
  }

  private crashed(chatId: string, jobId: string, cause: Cause.Cause<unknown>): void {
    console.error("[lati] job crashed", Cause.pretty(cause));
    const wasRetiring = this.retiring.delete(jobId);
    const rt = this.runtimes.get(chatId);
    if (rt?.running?.jobId === jobId) rt.running = null;
    if (!this.repo.chat(chatId)) return this.forgetDeleted(chatId);
    const status = this.repo.jobStatus(jobId);
    const settled = status !== "running" && status !== "queued";
    try {
      if (wasRetiring) {
        transaction(this.repo.db, () => {
          this.repo.discardJob(jobId, "cancelled", "superseded");
          this.repo.setProviderSession(chatId, null);
        });
      } else if (!settled) {
        this.discard(chatId, jobId, "failed", "Lati hit an error running this step.", { type: "notice", tone: "warning", text: "Lati hit an error running this step. Retry it." });
      }
    } catch (error) {
      console.error("[lati] couldn't record a crashed job", error);
    }
    if (settled) this.deps.emit({ type: "graph.changed" });
    this.changed(chatId);
  }

  private forgetDeleted(chatId: string): void {
    this.runtimes.delete(chatId);
    try {
      rmSync(path.join(this.deps.sessionsDir, chatId), { recursive: true, force: true });
    } catch (error) {
      console.warn("[lati] couldn't remove a deleted chat's folder", error);
    }
  }

  private stripCards(chatId: string, jobId: string): void {
    for (const m of this.repo.messagesForJob(chatId, jobId)) {
      const parts = m.parts.filter((p) => p.type !== "card");
      if (parts.length === m.parts.length) continue;
      if (parts.length === 0) this.repo.deleteMessage(m.id);
      else this.repo.updateMessageParts(m.id, parts);
    }
  }

  /** A fresh session knows nothing: it gets the conversation so far. This job's own message counts only in a later turn. */
  private withRecap(chatId: string, ownId: string | null, prompt: string, turn: number): string {
    const dropped = this.repo.droppedMessageIds(chatId);
    const history = this.repo.visibleMessages(chatId).filter((m) => (m.id !== ownId || turn > 1) && !dropped.has(m.id));
    return history.some((m) => m.role === "tutor") ? `${this.recap(history, ownId)}\n\n${prompt}` : prompt;
  }

  private recap(messages: Message[], ownId: string | null): string {
    const lines: string[] = [];
    for (const m of messages.slice(-30)) {
      for (const p of m.parts) {
        if (p.type === "text") lines.push(`${m.role}: ${m.id === ownId ? p.text : p.text.slice(0, 1500)}`);
        if (p.type === "outline") {
          const o = p.outline;
          const words = [o.reading, o.question].filter(Boolean).join(" ");
          lines.push(`tutor outline: ${o.subject}: ${o.milestones.map((x) => x.name).join(", ")}.${words ? ` ${words}` : ""}`);
        }
        if (p.type === "recall") {
          const { items } = p.round;
          const named = (want: (o: string | undefined) => boolean) => items.filter((i) => want(i.result?.outcome)).map((i) => i.cue).join(", ") || "none";
          lines.push(`Lati asked facts itself (${p.round.title || "quick recall"}): right: ${named((o) => o === "recalled")}; not yet: ${named((o) => o !== undefined && o !== "recalled")}`);
        }
        if (p.type === "card") {
          const a = p.card.answer;
          const said = !a
            ? p.card.pausedForBackground
              ? " — paused for background, ungraded"
              : ""
            : a.moveOn
              ? " — learner asked to move on, ungraded"
              : a.knownAlready
                ? ` — learner: said they already know this, so it was skipped${p.card.knownTap && !this.repo.evidenceStands(p.card.knownTap.evidenceId) ? " (then undid that)" : ""}`
                : ` — learner: ${a.text || a.choice || "(no text)"}`;
          const material = p.card.material ? ` [material: ${p.card.material.slice(0, 400)}]` : "";
          lines.push(`tutor card (${p.card.diagnostic ? `ungraded diagnostic on ${p.card.diagnostic}` : p.card.kind}): ${p.card.question.slice(0, 500)}${material}${said}`);
        }
      }
    }
    return `<recap>\nThis continues an earlier conversation. Steps that failed were undone, so trust the job below over anything here. So far:\n${lines.join("\n")}\n</recap>`;
  }
}
