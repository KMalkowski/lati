import type { Card, ProviderStatus, ServerEvent } from "@lati/contracts";
import { ProviderFailure, type ProviderEvent, type ProviderService, type TurnInput } from "@lati/providers";
import { Effect, Stream } from "effect";
import { afterEach, expect } from "vitest";
import { type LatiApp } from "./app.ts";
import type { Timing } from "./runner.ts";
import { LIMITS, idle, openApp, tempDir } from "./test-support.ts";


/** One scripted provider turn: may say text and call tools in order; the returned text comes last. */
export type Script = (turn: {
  input: TurnInput;
  /** Fires when Lati interrupts the turn (Stop, quitting, moving on). */
  signal: AbortSignal;
  /** Streams a piece of text, as Claude does before a block completes. */
  stream: (text: string) => Promise<void>;
  /** Claude retrying a request, as the SDK reports it. */
  retry: () => Promise<void>;
  call: (name: string, args: unknown) => Promise<string>;
  say: (text: string) => Promise<void>;
  /** Any other provider event (say an activity), resolved once the engine has consumed it. */
  emit: (event: ProviderEvent) => Promise<void>;
}) => Promise<string>;

// A failed expectation inside a script only fails that turn's job, so it's raised again once the test is over.
const scriptFailures: Error[] = [];
afterEach(() => {
  const [first] = scriptFailures.splice(0);
  if (first) throw first;
});

export class FakeProvider implements ProviderService {
  readonly limits = LIMITS;
  scripts: Script[] = [];
  prompts: string[] = [];
  inputs: TurnInput[] = [];

  detect(): Effect.Effect<ProviderStatus> {
    return Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, ready: true, message: null });
  }

  /** The scripted turn as a stream; the script's signal fires when the stream is interrupted or ends. */
  runTurn(input: TurnInput): Stream.Stream<ProviderEvent, ProviderFailure> {
    return Stream.unwrap(
      Effect.gen({ self: this }, function* () {
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (c) => Effect.sync(() => c.abort()),
        );
        return Stream.fromAsyncIterable(
          this.events(input, controller.signal),
          (error) => {
            if (error instanceof ProviderFailure) return error;
            const message = error instanceof Error ? error.message : String(error);
            return new ProviderFailure({ failure: "unknown", message, ...(/no conversation found/i.test(message) ? { sessionLost: true } : {}) });
          },
        );
      }),
    );
  }

  private async *events(input: TurnInput, signal: AbortSignal): AsyncIterable<ProviderEvent> {
    this.prompts.push(input.prompt);
    this.inputs.push(input);
    const script = this.scripts.shift();
    if (!script) throw new Error(`No script left for prompt:\n${input.prompt}`);
    // Events the script emits are yielded in order; `say` resolves once the engine has consumed it.
    const queue: { event: ProviderEvent; consumed: () => void }[] = [];
    let wake: (() => void) | null = null;
    let finished = false;
    let failure: unknown = null;
    const push = (event: ProviderEvent) =>
      new Promise<void>((consumed) => {
        queue.push({ event, consumed });
        wake?.();
      });
    const call = async (name: string, args: unknown) => {
      const tool = input.tools.find((t) => t.name === name);
      if (!tool) throw new Error(`Tool ${name} not offered in this job`);
      const res = await tool.handler(args);
      if (res.isError) throw new Error(res.text);
      return res.text;
    };
    void script({ input, signal, call, say: (text) => push({ type: "text", text }), stream: (text) => push({ type: "text-delta", text }), retry: () => push({ type: "retry", attempt: 1, maxRetries: 10, message: "Retrying (1/10)" }), emit: push }).then(
      async (text) => {
        if (text) await push({ type: "text", text });
        finished = true;
        wake?.();
      },
      (error: unknown) => {
        if (error instanceof Error && error.name === "AssertionError") scriptFailures.push(error);
        failure = error;
        finished = true;
        wake?.();
      },
    );
    yield { type: "session", sessionId: "s1" };
    while (true) {
      const next = queue.shift();
      if (next) {
        yield next.event;
        next.consumed();
        continue;
      }
      if (finished) break;
      await new Promise<void>((r) => (wake = r));
      wake = null;
    }
    if (failure) throw failure;
    yield { type: "done" };
  }
}

export function setup(timing?: Partial<Timing>) {
  const dir = tempDir();
  const provider = new FakeProvider();
  const events: ServerEvent[] = [];
  const app = openApp(provider, { dir, emit: (e) => events.push(e), ...(timing ? { timing } : {}) });
  return { app, provider, dir, events };
}

export const aborted = (signal: AbortSignal) => new Promise<void>((r) => signal.addEventListener("abort", () => r()));

export const partsOf = (app: LatiApp, chatId: string) => app.repo.messages(chatId).flatMap((m) => m.parts);
export const textsOf = (app: LatiApp, chatId: string) => partsOf(app, chatId).flatMap((p) => (p.type === "text" ? [p.text] : []));
export const noticesOf = (app: LatiApp, chatId: string) => partsOf(app, chatId).flatMap((p) => (p.type === "notice" ? [p.text] : []));

export function lastCard(app: LatiApp, chatId: string): Card {
  const card = partsOf(app, chatId).findLast((p) => p.type === "card");
  if (!card) throw new Error("no card");
  return card.card;
}

export type JobRow = { kind: string; status: string; error: string | null };
export const jobsOf = (app: LatiApp, chatId: string) =>
  (app.repo.db.prepare("SELECT kind, status, error FROM jobs WHERE chat_id = ? ORDER BY id").all(chatId) as JobRow[]).map((j) => ({ ...j }));

/** The chat's last notice, and its last job. */
export const outcome = (app: LatiApp, chatId: string) => ({
  notice: partsOf(app, chatId).findLast((p) => p.type === "notice"),
  status: jobsOf(app, chatId).at(-1)!,
});

/** The goal's claims, by name. */
export const idsByName = (app: LatiApp, chatId: string) =>
  Object.fromEntries(app.repo.claims(app.repo.goalClaims(app.repo.chat(chatId)!.goalId!).map((r) => r.claimId)).map((c) => [c.name, c.id])) as Record<string, string>;

export type DraftClaim = { key: string; name: string; statement: string } | { key: string; existingId: string };

export type MilestoneSpec = { key: string; name: string; statement: string; canDo: string; preview: string[]; after: string[] };
export const milestone = (key: string, name: string, after: string[] = []): MilestoneSpec => ({
  key,
  name,
  statement: `${name} holds as stated.`,
  canDo: `Use ${name}`,
  preview: [`${name}: one part`, `${name}: another part`],
  after,
});
export const WORDS = { reading: "You want the whole picture, so it starts from the basics.", question: "How much do you know already?" };
export const CAPSTONE = { name: "The whole", statement: "The parts hold together as one.", canDo: "Do the whole thing" };

export const outlineScript =
  (ms: MilestoneSpec[]): Script =>
  async ({ call }) => {
    await call("set_outline", { ...WORDS, subject: "The subject", capstone: ms.length >= 2 ? CAPSTONE : null, milestones: ms });
    return "";
  };

/** A goal outlined and started through the engine: the scripts already queued begin at the first milestone's branch. */
export async function treeGoal(app: LatiApp, provider: FakeProvider, text: string, ms: MilestoneSpec[] = [milestone("main", "Main")]): Promise<{ chatId: string; goalId: string }> {
  provider.scripts.unshift(outlineScript(ms));
  const chatId = app.engine.createGoal(text);
  await idle(app, chatId);
  const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
  app.engine.startOutline(goal.id, goal.outlineRevision, goal.outline!.milestones.map((m) => m.key));
  return { chatId, goalId: goal.id };
}

/** The current milestone's claim. */
export const current = (app: LatiApp, goalId: string) => app.repo.goal(goalId)!.currentMilestoneId!;
export const rubric3 = (prefix: string) => [`${prefix}: the skill`, `${prefix}: first part`, `${prefix}: second part`];
export const allMet = (card: Card, met = true) => card.rubric!.map((r) => ({ id: r.id, met }));

/** After a grade, the check comes in its own follow-up turn, once the lesson is on screen. */
export const askCheck = (args: () => { question: string; claimIds: string[]; modelSolution?: string; material?: string }): Script => async ({ call, input }) => {
  expect(input.prompt).toContain("Your lesson is on screen");
  await call("ask", { kind: "check", ...args() });
  return "";
};

/** A whole Teach step on an idea that isn't a milestone: its lesson, then its check. */
export const teachIdea = (claimId: () => string, question = "Check it"): Script => async ({ call, say, input }) => {
  expect(input.prompt).toContain(`Claim to teach now:\n- [${claimId()}]`);
  await say("Here it is, explained from what you already hold, step by step.");
  await call("ask", { kind: "check", question, claimIds: [claimId()] });
  return "";
};

/** A milestone's check, in the step after its lesson. */
export const checkMilestone = (claimId: () => string, question = "Check the milestone"): Script => async ({ call, input }) => {
  expect(input.prompt).toContain("Ask its check now");
  await call("ask", { kind: "check", question, claimIds: [claimId()], modelSolution: "x", rubric: rubric3("It") });
  return "";
};

export const answer = (confidence: number, text = "because…") => ({
  text,
  choice: null,
  confidence,
  reasoning: "my reasoning",
  dontKnow: false,
});
export const DONT_KNOW = { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true };
export const measureCard = (claimId: string) => ({ kind: "measure", question: "Which holds?", choices: ["This", "That", "Neither"], claimIds: [claimId], modelSolution: "This" });
export const seededCard = (id: string, kind: Card["kind"], claimId: string): Card => ({
  id: id.padEnd(26, "0"),
  kind,
  claimIds: [claimId],
  question: `${id}?`,
  choices: kind === "measure" ? ["a", "b", "c"] : null,
  answer: null,
  verdict: null,
  feedback: null,
  modelSolution: "Because.",
});
