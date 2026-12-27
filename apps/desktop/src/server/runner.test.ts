import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Card, ServerEvent } from "@lati/contracts";
import { Provider, ProviderFailure, type ProviderService } from "@lati/providers";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { Lati } from "./app.ts";
import { turnModel } from "./tutor.ts";
import { LIMITS, idle, openApp, seedTree, sleep, tempDir, testHost, until } from "./test-support.ts";
import { aborted, FakeProvider, jobsOf, noticesOf, outcome, partsOf, setup, teachIdea, textsOf } from "./test-tutor.ts";

describe("the runner on Effect", () => {
  it("sends streaming text to the renderer at most every 50ms, and keeps it as the block when the turn ends mid-stream", async () => {
    const { app, provider, events } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ stream }) => {
      for (const piece of ["Packets ", "find ", "their ", "way."]) await stream(piece);
      await sleep(120);
      await stream(" Hop by hop.");
      return "";
    });
    app.engine.send(chatId, "How do packets travel?");
    await idle(app, chatId);
    const deltas = events.filter((e): e is Extract<ServerEvent, { type: "chat.delta" }> => e.type === "chat.delta");
    expect(deltas.length).toBeGreaterThanOrEqual(1);
    expect(deltas.length).toBeLessThan(5);
    expect(deltas[0]!.text.startsWith("Packets find their way.")).toBe(true);
    const parts = partsOf(app, chatId);
    expect(parts.some((p) => p.type === "text" && p.text === "Packets find their way. Hop by hop.")).toBe(true);
  });

  it("builds the server as a layer: recovers on build, closes the database on dispose", async () => {
    const dir = tempDir();
    const runtime = ManagedRuntime.make(
      Lati.layer({ dataDir: dir, env: Promise.resolve({}), host: testHost(dir), emit: () => {} }).pipe(Layer.provide(Layer.succeed(Provider, new FakeProvider()))),
    );
    const server = await runtime.runPromise(Lati.use((s) => Effect.succeed(s)));
    expect(server.repo.claimCount()).toBe(0);
    await runtime.dispose();
    expect(() => server.repo.claimCount()).toThrow();
    await expect(server.handle("chats.list", {})).rejects.toThrow(/closing/);
  });

  it("stops a turn that goes quiet, closing the provider's process, and offers Retry", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const chatId = app.engine.createFree();
    let closed = false;
    provider.scripts.push(async ({ signal }) => {
      await aborted(signal);
      closed = true;
      return "";
    });
    app.engine.send(chatId, "Anyone there?");
    await idle(app, chatId);
    expect(outcome(app, chatId).notice).toMatchObject({ tone: "warning", text: expect.stringContaining("stopped responding") });
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
    await sleep(20);
    expect(closed).toBe(true);
  });

  it("stops a turn that keeps retrying past the budget, and one that runs past the turn limit", async () => {
    const budget = setup({ retryBudgetMs: 60, tickMs: 10 });
    const one = budget.app.engine.createFree();
    budget.provider.scripts.push(async ({ retry, signal }) => {
      await retry();
      await aborted(signal);
      return "";
    });
    budget.app.engine.send(one, "Hello?");
    await idle(budget.app, one);
    expect(outcome(budget.app, one).notice).toMatchObject({ text: expect.stringContaining("kept retrying") });

    const limit = setup({ turnMs: 120, tickMs: 10 });
    const two = limit.app.engine.createFree();
    limit.provider.scripts.push(async ({ stream, signal }) => {
      // Busy all along (so never stalled), but never done.
      while (!signal.aborted) {
        await stream(".");
        await sleep(10);
      }
      return "";
    });
    limit.app.engine.send(two, "Go on.");
    await idle(limit.app, two);
    expect(outcome(limit.app, two).notice).toMatchObject({ text: expect.stringContaining("without finishing") });
    expect(outcome(limit.app, two).status.status).toBe("failed");
  });

  it("runs a turn once more, from a recap, when its session is gone", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    app.repo.setProviderSession(chatId, "gone");
    provider.scripts.push(
      async ({ input }) => {
        expect(input.resumeSessionId).toBe("gone");
        throw new Error("No conversation found with session ID: gone");
      },
      async ({ input }) => {
        expect(input.resumeSessionId).toBeNull();
        return "Answered from a fresh session.";
      },
    );
    app.engine.send(chatId, "Still there?");
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(partsOf(app, chatId).some((p) => p.type === "text" && p.text === "Answered from a fresh session.")).toBe(true);
  });

  it("drops a step's half-streamed text when the learner moves on, and stops a turn whose chat is deleted", async () => {
    const { app, provider, events } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "measure", ideas: { A: ["T"] } });
    provider.scripts.push(async ({ stream, signal }) => {
      await stream("Half of an explanation that");
      await aborted(signal);
      return "";
    }, teachIdea(() => ids.A!));
    app.engine.retry(chatId);
    await until(() => events.some((e) => e.type === "chat.delta"));
    app.engine.skipMeasure(goalId);
    await idle(app, chatId);
    expect(textsOf(app, chatId).some((t) => t.includes("Half of an explanation"))).toBe(false);

    let closed = false;
    const free = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await aborted(signal);
      closed = true;
      return "";
    });
    const started = provider.prompts.length;
    app.engine.send(free, "A question");
    // Wait for the turn itself (not just the job): a delete during setup never starts it, so nothing would close.
    await until(() => provider.prompts.length > started);
    await app.handle("chats.delete", { chatIds: [free] });
    await sleep(30);
    expect(closed).toBe(true);
    expect(app.engine.jobState(free)).toBeNull();
  });

  it("lets the caller finish before a stopped step unwinds: Stop keeps its notices in order", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await aborted(signal);
      return "";
    });
    app.engine.send(chatId, "first");
    await until(() => app.engine.jobState(chatId) !== null);
    app.engine.send(chatId, "second");
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(noticesOf(app, chatId)).toEqual([expect.stringContaining("wasn't sent"), expect.stringContaining("Stopped")]);
  });

  it("starts the next step only after the last one's provider has closed", async () => {
    const order: string[] = [];
    const slow: ProviderService = {
      limits: LIMITS,
      detect: () => Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, ready: true, message: null }),
      runTurn: (input) =>
        Stream.unwrap(
          Effect.gen(function* () {
            order.push(`start ${input.prompt.includes("second") ? "second" : "first"}`);
            yield* Effect.acquireRelease(Effect.void, () => Effect.sleep("40 millis").pipe(Effect.andThen(Effect.sync(() => order.push("closed")))));
            return input.prompt.includes("second") ? Stream.make({ type: "text", text: "Done." } as const, { type: "done" } as const) : Stream.never;
          }),
        ),
    };
    const app = openApp(slow);
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "first");
    await until(() => app.engine.jobState(chatId) !== null);
    await sleep(10);
    app.engine.cancel(chatId);
    app.engine.send(chatId, "second");
    await idle(app, chatId);
    expect(order).toEqual(["start first", "closed", "start second", "closed"]);
  });

  it("keeps a committed step when something fails after the commit, and cleans up a chat deleted with text held", async () => {
    const provider = new FakeProvider();
    let throwOnce = true;
    const app = openApp(provider, {
      emit: (e) => {
        if (e.type === "graph.changed" && throwOnce) {
          throwOnce = false;
          throw new Error("renderer went away");
        }
      },
    });
    const chatId = app.engine.createFree();
    provider.scripts.push(async () => "Saved answer.");
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(textsOf(app, chatId)).toContain("Saved answer.");
    expect(noticesOf(app, chatId).some((t) => t.includes("Lati hit an error"))).toBe(false);

    // An outline turn holds its text; the chat is deleted mid-turn.
    provider.scripts.push(async ({ say, signal }) => {
      await say("Some notes before any outline.");
      await aborted(signal);
      return "";
    });
    const goalChat = app.engine.createGoal("Learn S");
    await until(() => app.engine.jobState(goalChat) !== null);
    await sleep(20);
    await app.handle("chats.delete", { chatIds: [goalChat] });
    await sleep(30);
    expect(app.engine.jobState(goalChat)).toBeNull();
    expect(app.engine.queued(goalChat)).toBe(0);
    await expect(app.handle("constructor" as "chats.list", {})).rejects.toThrow(/Unknown method/);
  });

  it("keeps a stopped step stopped when a notification fails after, and never opens a fresh session once stopped", async () => {
    const provider = new FakeProvider();
    let failNext = false;
    const app = openApp(provider, {
      emit: (e) => {
        if (failNext && e.type === "graph.changed") {
          failNext = false;
          throw new Error("renderer went away");
        }
      },
    });
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await aborted(signal);
      return "";
    });
    app.engine.send(chatId, "first");
    await until(() => app.engine.jobState(chatId) !== null);
    failNext = true;
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const notices = partsOf(app, chatId).filter((p) => p.type === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ text: expect.stringContaining("Stopped") });
    expect(jobsOf(app, chatId).map((j) => j.status)).toEqual(["cancelled"]);

    // A lost session reported just as the learner stops: no fresh session is opened for it.
    app.repo.setProviderSession(chatId, "gone");
    provider.scripts.length = 0;
    provider.scripts.push(async () => {
      await sleep(20);
      throw new Error("No conversation found with session ID: gone");
    });
    app.engine.send(chatId, "second");
    await until(() => app.engine.jobState(chatId) !== null);
    const before = provider.prompts.length;
    app.engine.cancel(chatId);
    await idle(app, chatId);
    await sleep(40);
    expect(provider.prompts.length).toBe(before);
  });

  it("never launches Claude for a step stopped during its setup, and keeps a stopped outline turn stopped when the renderer errors", async () => {
    const provider = new FakeProvider();
    let releaseEnv!: () => void;
    const env = new Promise<Record<string, string | undefined>>((resolve) => (releaseEnv = () => resolve({})));
    let failChat = false;
    const app = openApp(provider, {
      env,
      emit: (e) => {
        if (failChat && e.type === "chat.changed") {
          failChat = false;
          throw new Error("renderer went away");
        }
      },
    });
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "first");
    await until(() => app.engine.jobState(chatId) !== null);
    // The environment settles in the same tick as Stop: the turn must not launch.
    app.engine.cancel(chatId);
    releaseEnv();
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(0);
    expect(partsOf(app, chatId).filter((p) => p.type === "notice").at(-1)).toMatchObject({ text: expect.stringContaining("Stopped") });

    // An outline turn with text held back is stopped, and the renderer errors while it's announced.
    provider.scripts.push(async ({ say, signal }) => {
      await say("A question back before any outline.");
      await aborted(signal);
      return "";
    });
    const goalChat = app.engine.createGoal("Learn S");
    await until(() => provider.prompts.length > 0);
    await sleep(20);
    failChat = true;
    app.engine.cancel(goalChat);
    await idle(app, goalChat);
    expect(outcome(app, goalChat).status.status).toBe("cancelled");
    expect(noticesOf(app, goalChat)).toEqual([expect.stringContaining("Stopped")]);
  });

  it("retires a step the learner moved on from during its setup without launching it, even when its leftovers won't delete", async () => {
    const provider = new FakeProvider();
    let releaseEnv!: () => void;
    const env = new Promise<Record<string, string | undefined>>((resolve) => (releaseEnv = () => resolve({})));
    const events: ServerEvent[] = [];
    const app = openApp(provider, { env, emit: (e) => events.push(e) });
    const measureJob = (chatId: string) => jobsOf(app, chatId).find((j) => j.kind === "measure");
    const deleteMessage = app.repo.deleteMessage.bind(app.repo);
    let failOnce = true;
    app.repo.deleteMessage = (id: string) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("disk full");
      }
      deleteMessage(id);
    };

    // Skipped while the step is still setting up: it never launches, and there's nothing of its to delete.
    const first = seedTree(app.repo, { at: "measure", ideas: { A: ["T"] } });
    app.engine.retry(first.chatId);
    await until(() => app.engine.jobState(first.chatId)?.kind === "measure");
    provider.scripts.push(teachIdea(() => first.ids.A!));
    app.engine.skipMeasure(first.goalId);
    releaseEnv();
    await idle(app, first.chatId);
    expect(provider.prompts).toEqual([expect.stringContaining("Claim to teach now")]);
    expect(measureJob(first.chatId)).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.engine.resumable(first.chatId)?.kind).not.toBe("retry");
    expect(noticesOf(app, first.chatId).some((t) => /Stopped|error/.test(t))).toBe(false);
    expect(failOnce).toBe(true);

    // Skipped after it streamed some text.
    const second = seedTree(app.repo, { at: "measure", milestones: ["U"], ideas: { B: ["U"] } });
    provider.scripts.push(async ({ stream, signal }) => {
      await stream("Half a question about");
      await aborted(signal);
      return "";
    }, teachIdea(() => second.ids.B!));
    app.engine.retry(second.chatId);
    await until(() => events.some((e) => e.type === "chat.delta"));
    app.engine.skipMeasure(second.goalId);
    await idle(app, second.chatId);
    expect(failOnce).toBe(false);
    expect(measureJob(second.chatId)).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.engine.resumable(second.chatId)?.kind).not.toBe("retry");
    const view = await app.handle("chats.get", { chatId: second.chatId });
    expect(JSON.stringify(view.messages)).not.toContain("Half a question");
  });

  it("never mistakes a provider's failure text for one of Lati's markers, and counts no card a superseded step left", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ say }) => {
      await say("Part of an answer.");
      throw new Error("superseded");
    });
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    expect(outcome(app, chatId).status).toMatchObject({ status: "failed", error: "Failed: superseded" });
    expect(app.engine.resumable(chatId)?.kind).toBe("retry");
    expect(app.repo.visibleMessages(chatId).flatMap((m) => m.parts).some((p) => p.type === "text" && p.text === "Part of an answer.")).toBe(true);

    // A question a superseded step left behind (its cleanup failed) isn't counted, say towards a measuring budget.
    const jobId = app.repo.insertJob(chatId, "measure", {}, { type: "continue" }, "cancelled");
    app.repo.updateJob(jobId, { error: "superseded" });
    const card: Card = { id: "01M91000000000000000000009", kind: "measure", claimIds: [], question: "Which?", choices: ["A", "B", "C"], answer: null, verdict: null, feedback: null, modelSolution: "A" };
    app.repo.insertMessage(chatId, "tutor", [{ type: "card", card }], jobId);
    expect(app.repo.cards(chatId, "measure")).toHaveLength(0);
    expect(app.repo.openCard(chatId)).toBeNull();
  });

  it("treats a provider failure with no message as a failure, never a commit", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ say }) => {
      await say("Something before the failure.");
      throw new Error("");
    });
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(partsOf(app, chatId).filter((p) => p.type === "notice").at(-1)).toMatchObject({ text: "This step failed. Retry it." });
  });

  it("closes a job that broke Lati's own code as failed, freeing the chat", async () => {
    const { app } = setup();
    const chatId = app.engine.createFree();
    app.prompts.body = () => {
      throw new Error("boom");
    };
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    expect(app.engine.jobState(chatId)).toBeNull();
    expect(outcome(app, chatId).notice).toMatchObject({ text: expect.stringContaining("Lati hit an error") });
  });
});

describe("provider-neutral turns (Antigravity)", () => {
  it("drops the text a turn streamed when the provider says it was its own error", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ stream, say }) => {
      await say("A real paragraph.");
      await stream("Error 429: quota exhausted");
      throw new ProviderFailure({ failure: "usage_limit", message: "You've reached your quota.", discardText: true });
    });
    app.engine.send(chatId, "hello");
    await idle(app, chatId);
    const texts = app.repo.messages(chatId).filter((m) => m.role === "tutor").flatMap((m) => m.parts).filter((p) => p.type === "text");
    expect(texts).toEqual([]);
    expect(JSON.stringify(app.repo.messages(chatId))).not.toContain("quota exhausted");
  });

  it("acknowledges a barrier only after the text before it is in the message", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    let partsAtAck = -1;
    provider.scripts.push(async ({ say, emit }) => {
      await say("Before the tool.");
      await new Promise<void>((resolve) => {
        void emit({
          type: "barrier",
          ack: () => {
            partsAtAck = app.repo.messages(chatId).flatMap((m) => (m.role === "tutor" ? m.parts : [])).length;
            resolve();
          },
        });
      });
      return "";
    });
    app.engine.send(chatId, "hello");
    await idle(app, chatId);
    expect(partsAtAck).toBe(1);
  });

  it("acknowledges a barrier that arrives while the turn is stopping", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    let acked = false;
    provider.scripts.push(async ({ emit, signal }) => {
      await emit({ type: "activity", label: "Working" });
      app.engine.cancel(chatId);
      void emit({ type: "barrier", ack: () => (acked = true) });
      await aborted(signal);
      return "";
    });
    app.engine.send(chatId, "hello");
    await idle(app, chatId);
    expect(acked).toBe(true);
  });

  it("counts queued work and Asks as busy, and refuses a provider switch then", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.scripts.push(async () => {
      await gate;
      return "done";
    });
    app.engine.send(chatId, "first");
    await until(() => provider.prompts.length > 0);
    expect(app.engine.anyBusy()).toBe(true);
    // No Antigravity in this build: the switch is refused either way; Claude to Claude is fine.
    await expect(app.handle("settings.save", { provider: "antigravity" })).rejects.toThrow();
    release();
    await idle(app, chatId);
    expect(app.engine.anyBusy()).toBe(false);
    expect((await app.handle("settings.save", { provider: "claude" })).provider).toBe("claude");
  });

  it("sends Claude's model and effort, and no model or effort for Antigravity", () => {
    const base = { tutorModel: "claude-opus-5-5", tutorEffort: "high", quickModel: "claude-haiku-5-5", quickEffort: "auto", claudeConnection: "auto", claudeProxyUrl: null, claudeProxyTokenSet: false, antigravityTutorThinking: "auto", antigravityQuickThinking: "low", defaultQuestionFormat: "mixed", defaultExplanationLength: "standard" } as const;
    expect(turnModel({ ...base, provider: "claude", antigravityTutorModel: "g", antigravityQuickModel: null }, "tutor")).toEqual({ model: "claude-opus-5-5", effort: "high" });
    expect(turnModel({ ...base, provider: "claude", antigravityTutorModel: "g", antigravityQuickModel: null }, "quick")).toEqual({ model: "claude-haiku-5-5" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: "g", antigravityQuickModel: null }, "tutor")).toEqual({ model: "g" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: "g", antigravityQuickModel: null }, "quick")).toEqual({ model: null, effort: "low" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: null, antigravityQuickModel: null, antigravityTutorThinking: "medium" }, "tutor")).toEqual({ model: null, effort: "medium" });
  });
});

describe("deleting chats", () => {
  it("deletes a goal whose first job hasn't started, and nothing brings its runtime back", async () => {
    const { app } = setup();
    const chatId = app.engine.createGoal("Understand routing");
    await app.handle("chats.delete", { chatIds: [chatId] });
    await sleep(20);
    expect(app.repo.chat(chatId)).toBeNull();
    expect(app.engine["runner"]["runtimes"].size).toBe(0);
  });

  it("deletes several chats at once, with their goals and tutor folders, and leaves the rest", async () => {
    const { app, dir } = setup();
    const { chatId, goalId, ids } = seedTree(app.repo, { at: "teach" });
    const practice = app.repo.insertChat("practice", "Practice");
    const kept = app.repo.insertChat("free", "Keep me");
    for (const id of [chatId, practice.id]) mkdirSync(path.join(dir, "sessions", id), { recursive: true });

    await app.handle("chats.delete", { chatIds: [chatId, practice.id] });
    expect(app.repo.chat(chatId)).toBeNull();
    expect(app.repo.chat(practice.id)).toBeNull();
    expect(app.repo.goal(goalId)).toBeNull();
    expect(app.repo.chat(kept.id)).not.toBeNull();
    expect(existsSync(path.join(dir, "sessions", chatId))).toBe(false);
    expect(app.engine["runner"]["runtimes"].size).toBe(0);
    expect(app.repo.claim(ids.T!)).not.toBeNull();
    await expect(app.handle("chats.delete", { chatIds: [chatId] })).rejects.toThrow(/not found/);
  });
});
