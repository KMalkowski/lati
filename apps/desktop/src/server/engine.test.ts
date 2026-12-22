import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Card, ProviderStatus, ServerEvent } from "@lati/contracts";
import { Provider, ProviderFailure, type ProviderEvent, type ProviderService, type TurnInput } from "@lati/providers";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { Lati, LatiApp } from "./app.ts";
import { turnModel, type Timing } from "./engine.ts";
import { autoTitle, nowIso, openDb } from "./db.ts";
import { planDelete } from "./graph-delete.ts";
import { deriveGoal } from "./goal-state.ts";
import { depthsFromTargets } from "@lati/learning-core";

/** One scripted provider turn: may say text and call tools in order; the returned text comes last. */
type Script = (turn: {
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

class FakeProvider implements ProviderService {
  readonly id = "claude" as const;
  scripts: Script[] = [];
  prompts: string[] = [];
  inputs: TurnInput[] = [];

  detect(): Effect.Effect<ProviderStatus> {
    return Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, message: null });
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

function setup(timing?: Partial<Timing>) {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-test-"));
  const provider = new FakeProvider();
  const events: ServerEvent[] = [];
  const app = new LatiApp(
    dir,
    provider,
    Promise.resolve({}),
    { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null },
    (e) => events.push(e),
    timing ? { timing } : {},
  );
  return { app, provider, dir, events };
}

async function idle(app: LatiApp, chatId: string) {
  for (let i = 0; i < 200; i++) {
    if (!app.engine.jobState(chatId) && app.engine.queued(chatId) === 0) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("engine never went idle");
}

function lastCard(app: LatiApp, chatId: string): Card {
  const msgs = app.repo.messages(chatId);
  for (const m of msgs.toReversed()) {
    for (const p of m.parts.toReversed()) if (p.type === "card") return p.card;
  }
  throw new Error("no card");
}

/** The chat's last notice, and its job's status. */
const outcome = (app: LatiApp, chatId: string) => ({
  notice: app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice").at(-1),
  status: app.repo.db.prepare("SELECT status, error FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId) as { status: string; error: string | null },
});

const ids = (app: LatiApp, goalId: string) => {
  const byName = new Map(app.repo.claims(app.repo.goalClaims(goalId).map((r) => r.claimId)).map((c) => [c.name, c.id]));
  return (name: string) => byName.get(name)!;
};

const ids2 = (app: LatiApp, chatId: string) =>
  Object.fromEntries(app.repo.claims(app.repo.goalClaims(app.repo.chat(chatId)!.goalId!).map((r) => r.claimId)).map((c) => [c.name, c.id])) as Record<string, string>;

type DraftTree = {
  targets: string[];
  claims: ({ key: string; name: string; statement: string } | { key: string; existingId: string })[];
  edges: { premise: string; claim: string }[];
};

/**
 * A goal from before milestones, as old data has it: its tree drafted (targets and what they rest on) and now
 * measuring. Its next step is queued.
 */
function legacyGoal(app: LatiApp, text: string, draft: DraftTree): string {
  const chat = app.repo.insertChat("goal", text);
  const goal = app.repo.insertGoal(chat.id, text);
  app.repo.setChatGoal(chat.id, goal.id);
  app.repo.insertMessage(chat.id, "user", [{ type: "text", text }]);
  const idOf = new Map<string, string>();
  for (const c of draft.claims) {
    if ("existingId" in c) {
      idOf.set(c.key, c.existingId);
      continue;
    }
    const claim = app.repo.insertClaim({ name: c.name, statement: c.statement, jobId: null });
    app.repo.addSource(claim.id, "chat", chat.id, text, null);
    idOf.set(c.key, claim.id);
  }
  for (const e of draft.edges) app.repo.insertEdge(idOf.get(e.premise)!, idOf.get(e.claim)!, null);
  const targets = draft.targets.map((k) => idOf.get(k)!);
  const depths = depthsFromTargets(targets, [...idOf.values()], app.repo.allEdges(null));
  for (const id of new Set(idOf.values())) app.repo.addGoalClaim(goal.id, id, targets.includes(id) ? "target" : "draft", depths.get(id) ?? 0, null);
  app.repo.updateGoal(goal.id, { stage: "measure" });
  app.engine["enqueue"](chat.id, { type: "continue" });
  return chat.id;
}

type MilestoneSpec = { key: string; name: string; statement: string; canDo: string; preview: string[]; after: string[] };
const milestone = (key: string, name: string, after: string[] = []): MilestoneSpec => ({
  key,
  name,
  statement: `${name} holds as stated.`,
  canDo: `Use ${name}`,
  preview: [`${name}: one part`, `${name}: another part`],
  after,
});
/** The tutor's words a new outline needs before Start (ignored after). */
const WORDS = { reading: "You want the whole picture, so it starts from the basics.", question: "How much do you know already?" };
const CAPSTONE = { name: "The whole", statement: "The parts hold together as one.", canDo: "Do the whole thing" };

/** The outline step, writing these milestones (and a capstone for two or more). */
const outlineScript =
  (ms: MilestoneSpec[]): Script =>
  async ({ call }) => {
    await call("set_outline", { ...WORDS, subject: "The subject", capstone: ms.length >= 2 ? CAPSTONE : null, milestones: ms });
    return "";
  };

/** A new tree goal, outlined and started with every milestone: the scripts queued for it start at the first branch. */
async function treeGoal(app: LatiApp, provider: FakeProvider, text: string, ms: MilestoneSpec[] = [milestone("main", "Main")]): Promise<{ chatId: string; goalId: string }> {
  provider.scripts.unshift(outlineScript(ms));
  const chatId = app.engine.createGoal(text);
  await idle(app, chatId);
  const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
  app.engine.startOutline(goal.id, goal.outlineRevision, goal.outline!.milestones.map((m) => m.key));
  return { chatId, goalId: goal.id };
}

/** The current milestone's claim. */
const current = (app: LatiApp, goalId: string) => app.repo.goal(goalId)!.currentMilestoneId!;

/** After a grade, the check comes in its own follow-up turn, once the lesson is on screen. */
const askCheck = (args: () => { question: string; claimIds: string[]; modelSolution?: string; material?: string }): Script => async ({ call, input }) => {
  expect(input.prompt).toContain("Your lesson is on screen");
  await call("ask", { kind: "check", ...args() });
  return "";
};

const answer = (confidence: number, text = "because…") => ({
  text,
  choice: null,
  confidence,
  reasoning: "my reasoning",
  dontKnow: false,
});

describe("engine: the learning loop", () => {
  it("drafts, places the edge by click, probes the target in writing, teaches with the ladder, and reaches the goal", async () => {
    const { app, provider } = setup();
    let goalId = "";
    let id: (n: string) => string = () => "";
    const measureA: Script = async ({ call }) => {
      // A target is never asked by click, and clicks go where Lati says.
      await expect(call("ask", { kind: "measure", choices: ["Forwards", "Stores", "Drops"], question: "What does a router do?", claimIds: [id("Routing")], modelSolution: "Forwards" })).rejects.toThrow(/this claim alone/);
      await expect(call("ask", { kind: "measure", question: "How does data travel?", claimIds: [id("Packets")], modelSolution: "Yes" })).rejects.toThrow(/choices/);
      await expect(call("ask", { kind: "measure", question: "How?", choices: ["In packets", "In packets ", "As a stream"], claimIds: [id("Packets")], modelSolution: "Yes" })).rejects.toThrow(/three or four/);
      await expect(call("ask", { kind: "measure", question: "How?", choices: ["In packets", "As a stream", "By post"], claimIds: [id("Packets")] })).rejects.toThrow(/modelSolution/);
      await call("ask", { kind: "measure", choices: ["In packets", "As one stream", "By post", "In packets?"], question: "How does an email travel?", claimIds: [id("Packets")], modelSolution: "In packets" });
      return "";
    };
    provider.scripts.push(measureA);

    const chatId = legacyGoal(app, "Understand how routing works", {
      targets: ["t"],
      claims: [
        { key: "t", name: "Routing", statement: "Routers forward packets hop by hop toward their destination." },
        { key: "a", name: "Packets", statement: "All internet data travels in packets." },
        { key: "l", name: "Bits", statement: "Digital data is a sequence of bits." },
      ],
      edges: [
        { premise: "a", claim: "t" },
        { premise: "l", claim: "a" },
      ],
    });
    goalId = app.repo.chat(chatId)!.goalId!;
    id = (n) => ids(app, goalId)(n);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("measure");
    expect(lastCard(app, chatId).kind).toBe("measure");

    // Right on Packets: it's placed (not known), Bits under it is covered, and Routing's written probe is due.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain('kind "probe"');
      expect(res).toContain(id("Routing"));
      await expect(call("ask", { kind: "probe", question: "Route it", choices: ["A", "B", "C"], claimIds: [id("Routing")], modelSolution: "x" })).rejects.toThrow(/own words/);
      await call("ask", { kind: "probe", question: "A packet leaves your laptop for a server across the world. Who decides its path, and how?", claimIds: [id("Routing")], modelSolution: "Each router, hop by hop." });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "In packets", text: "" });
    await idle(app, chatId);
    expect(app.repo.knownSet([id("Packets")]).has(id("Packets"))).toBe(false);
    // A written probe can't be answered with a pick alone: in their own words.
    expect(() => app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(4), text: "" })).toThrow(/own words/);

    // The probe misses: Routing stays to learn; nothing else is open, so measuring ends.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("Measuring is complete");
      await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Maybe"], question: "One more?", claimIds: [id("Bits")], modelSolution: "Yes" })).rejects.toThrow(/Measuring is complete/);
      return "That's all the questions.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "The sender plans the whole route."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("plan");
    const plan = app.goal(goalId)!;
    expect(plan.plan.filter((p) => p.needed && p.status === "unknown").map((p) => p.claim.name)).toEqual(["Routing"]);
    expect(plan.plan.find((p) => p.claim.name === "Packets")!.placed).toBe(true);
    expect(plan.plan.find((p) => p.claim.name === "Bits")!.covered).toBe(true);

    // Teach Routing: predict, then three missed checks.
    provider.scripts.push(async ({ call, input, say }) => {
      expect(input.prompt).toContain("Claim to teach now");
      expect(input.prompt).toContain("placed: rely on it");
      await say("Two networks, one packet.");
      await call("ask", { kind: "predict", question: "Guess: how does a packet find its way?", claimIds: [id("Routing")] });
      return "";
    });
    app.engine.startTeaching(goalId, null);
    await idle(app, chatId);

    // Routing is the target: its lesson ends with no card, and its check comes in its own step.
    const checkStep = (question: string): Script => async ({ call, input }) => {
      expect(input.prompt).toContain("Ask its check now");
      // A check step shows nothing outside the card: what the task needs goes in its material.
      expect(input.prompt).toContain("`material`");
      await call("ask", { kind: "check", question, claimIds: [id("Routing")], modelSolution: "hop by hop", material: "| Router | Next hop |\n|---|---|\n| R1 | R2 |" });
      return "";
    };
    provider.scripts.push(async ({ call }) => {
      await expect(call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).rejects.toThrow(/Predictions aren't graded/);
      await expect(call("ask", { kind: "check", question: "Check 1", claimIds: [id("Routing")] })).rejects.toThrow(/its own step/);
      return "";
    }, async ({ say }) => {
      await say("Each router reads the destination and hands the packet one hop closer. Nobody plans the whole route.");
      return "";
    }, async ({ call }) => {
      // A check on the goal's target is answered in their own words.
      await expect(call("ask", { kind: "check", question: "Check 1", choices: ["A", "B", "C"], claimIds: [id("Routing")], modelSolution: "x" })).rejects.toThrow(/own words/);
      await call("ask", { kind: "check", question: "Check 1", claimIds: [id("Routing")], modelSolution: "hop by hop" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(3), confidence: null });
    await idle(app, chatId);

    for (const n of [1, 2]) {
      provider.scripts.push(async ({ call, say }) => {
        const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
        expect(res).toContain("Not held yet");
        expect(res).toContain("its own step");
        await say("Your answer assumes a central map of the network. There isn't one; each hop decides locally.");
        return "";
      }, checkStep(`Check ${n + 1}`));
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }

    // Rechecks used up: before a missing premise, the placed part it rests on gets a written probe.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("only clicked through");
      expect(res).toContain(id("Packets"));
      await expect(call("ask", { kind: "check", question: "Packets?", claimIds: [id("Packets")] })).rejects.toThrow(/written probe/);
      await call("ask", { kind: "probe", question: "An email leaves your laptop. What happens to it before the first router?", claimIds: [id("Packets")], modelSolution: "It's split into packets." });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(3));
    await idle(app, chatId);

    // The probe passes: Packets is known now; back to Routing.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Routing");
      await say("You have packets. Now: each router only looks one hop ahead, and picks the next one.");
      return "";
    }, checkStep("Routing again?"));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5, "Split into packets, each addressed."));
    await idle(app, chatId);
    expect(app.repo.knownSet([id("Packets")]).has(id("Packets"))).toBe(true);

    // Still missed with nothing placed left under it: now a missing premise.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("propose_premise");
      await say("Something underneath is missing: how a router even knows where a packet is going.");
      await expect(call("ask", { kind: "check", question: "too early", claimIds: [id("Routing")] })).rejects.toThrow(/propose_premise first/);
      expect(await call("propose_premise", { claimId: id("Routing"), name: "Addresses", statement: "Every packet carries a destination address." })).toContain("end your turn");
      // The premise's lesson comes in this turn, its check in the next.
      await expect(call("ask", { kind: "check", question: "What does a packet carry?", claimIds: [id("Addresses")] })).rejects.toThrow(/end your turn/);
      await say("Every packet carries the address it is going to, the way a letter carries one on its envelope.");
      return "";
    }, async ({ call, input }) => {
      expect(input.prompt).toContain("Your lesson is on screen");
      expect(input.prompt).toContain(id("Addresses"));
      await call("ask", { kind: "check", question: "What does a packet carry?", claimIds: [id("Addresses")] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(3));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === id("Addresses"))!.role).toBe("remediation");

    // Premise learned → back to Routing; then Routing held in writing → goal reached.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Routing");
      await say("With an address on every packet, each router can pick the next hop by looking it up.");
      return "";
    }, checkStep("Now routing?"));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);

    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("goal is reached");
      return "You now hold routing.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("done");
    // Known claims entered the practice schedule; a click alone never did.
    expect(app.repo.schedule(id("Routing"))).not.toBeNull();
    expect(app.repo.schedule(id("Packets"))).not.toBeNull();
    expect(app.repo.schedule(id("Bits"))).toBeNull();
  });

  it("discards pending graph writes when a job fails", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", name: "X", statement: "X is a thing that holds." }],
        edges: [{ premise: "x", claim: "m" }],
      });
      throw new Error("provider crashed");
    });
    const started = await treeGoal(app, provider, "Learn X");
    goalId = started.goalId;
    const chatId = started.chatId;
    await idle(app, chatId);
    // Only the milestone itself (made at Start) is left.
    expect(app.repo.claimCount()).toBe(1);
    expect(app.repo.db.prepare("SELECT count(*) AS n FROM claims").get()).toEqual({ n: 1 });
    expect(app.repo.goal(goalId)!.stage).toBe("draft");
    const notices = app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice");
    expect(notices.at(-1)).toMatchObject({ tone: "warning" });
  });

  it("sends one follow-up when a required tool is missing", async () => {
    const { app, provider } = setup();
    provider.scripts.push(
      async () => "Here is a tree in prose instead.",
      async ({ input, call }) => {
        expect(input.prompt).toContain("without calling add_draft_tree");
        await call("add_draft_tree", {
          targets: ["m"],
          claims: [
            { key: "m", existingId: current(app, app.repo.chat(chatId)!.goalId!) },
            { key: "b", name: "YBase", statement: "Y's base holds always." },
          ],
          edges: [{ premise: "b", claim: "m" }],
        });
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Y?", claimIds: [ids2(app, chatId).YBase!], modelSolution: "Yes" });
        return "";
      },
    );
    const { chatId } = await treeGoal(app, provider, "Learn Y");
    await idle(app, chatId);
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("measure");
  });

  it("runs practice: problem, grade, reschedule, and keeps a miss available for a retest", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const b = app.repo.insertClaim({ name: "Routing", statement: "Routers forward packets hop by hop.", jobId: null });
    const past = new Date(Date.now() - 86_400_000).toISOString();
    const later = new Date(Date.now() + 5 * 86_400_000).toISOString();
    app.repo.setSchedule(a.id, 2, past);
    app.repo.setSchedule(b.id, 1, later);

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain(a.id);
      expect(input.prompt).not.toContain(b.id);
      await expect(call("ask", { kind: "problem", question: "A file is sent…", claimIds: [a.id] })).rejects.toThrow(/modelSolution/);
      await call("ask", { kind: "problem", question: "A file is sent across the internet. What happens to it?", claimIds: [a.id], modelSolution: "Split into packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);

    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "wrong" }] });
      expect(res).toContain("model solution");
      return "You were stuck at how the data is divided.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "It goes as one big stream", choice: null, confidence: 3, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    // A miss sends the claim back to one day and makes it unknown again.
    const sched = app.repo.schedule(a.id)!;
    expect(sched.step).toBe(0);
    expect(app.repo.knownSet([a.id]).has(a.id)).toBe(false);

    // Not due any more, but still listed in this session for the retest.
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain(a.id);
      expect(input.prompt).toContain("Pose the next problem");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "problem", question: "Retest", claimIds: [a.id], modelSolution: "x" });
      return "";
    });
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
  });

  it("leaves a card ungraded when the job fails after grading, so Retry works", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does Z's base hold?", claimIds: [ids2(app, chatId).ZBase!], modelSolution: "Yes" });
      return "";
    });
    const chatId = legacyGoal(app, "Learn Z", {
      targets: ["t"],
      claims: [
        { key: "t", name: "Z", statement: "Z always holds." },
        { key: "b", name: "ZBase", statement: "Z's base always holds." },
      ],
      edges: [{ premise: "b", claim: "t" }],
    });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    const zId = card.claimIds[0]!;

    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "wrong" });
      throw new Error("provider exited");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(zId)).toHaveLength(0);
    expect(app.repo.providerSession(chatId)).toBeNull();

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("<recap>");
      const res = await call("grade", { cardId: card.id, verdict: "wrong" });
      expect(res).toContain("Measuring is complete");
      return "That's the questions done.";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBe("wrong");
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("plan");
  });

  it("skips stages with nothing to do", async () => {
    const { app, provider } = setup();
    const known = app.repo.insertClaim({ name: "K", statement: "K is already known.", jobId: null });
    app.repo.insertEvidence({ claimId: known.id, type: "checked_correct", confidence: 5, chatId: null, goalId: null, cardKind: "check", written: true, note: null, jobId: null });
    const chatId = legacyGoal(app, "Learn K", { targets: ["k"], claims: [{ key: "k", existingId: known.id }], edges: [] });
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // Nothing to ask and the target already reached: done right away, no agent call.
    expect(app.repo.goal(goalId)!.stage).toBe("done");
    expect(provider.scripts).toHaveLength(0);
  });

  it("keeps one chat's pending claims invisible to another", async () => {
    const { app, provider } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let pendingId = "";
    let firstGoal = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, firstGoal) }, { key: "p", name: "Photons", statement: "Light comes in photons." }], edges: [{ premise: "p", claim: "m" }] });
      pendingId = app.repo.pendingClaimIds().values().next().value!;
      await gate;
      throw new Error("first chat fails");
    });
    const one = await treeGoal(app, provider, "Learn photons", [milestone("photons", "Photon picture")]);
    firstGoal = one.goalId;
    const first = one.chatId;
    await new Promise((r) => setTimeout(r, 20));
    let secondGoal = "";
    provider.scripts.push(outlineScript([milestone("light", "Light picture")]));
    const second = app.engine.createGoal("Learn light");
    await idle(app, second);
    secondGoal = app.repo.chat(second)!.goalId!;
    provider.scripts.push(async ({ call }) => {
      expect(await call("search_claims", { query: "photons light" })).toContain("No similar claims");
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, secondGoal) }, { key: "p", existingId: pendingId }], edges: [{ premise: "p", claim: "m" }] }),
      ).rejects.toThrow(/No existing claim/);
      return "Which part of light?";
    });
    app.engine.startOutline(secondGoal, 1, ["light"]);
    await idle(app, second);
    release();
    await idle(app, first);
    // Only the two milestones (made at Start).
    expect(app.repo.claimCount()).toBe(2);
  });

  it("only lets a card speak for the claims the rules allow", async () => {
    const { app, provider } = setup();
    provider.scripts.push(
      async ({ call }) => {
        const byName = ids2(app, chatId);
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Both?", claimIds: [byName.Top, byName.Base], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Top?", claimIds: [byName.Top], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await expect(call("ask", { kind: "probe", question: "Top in words?", claimIds: [byName.Top], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Base?", claimIds: [byName.Base], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = legacyGoal(app, "Learn top", {
      targets: ["t"],
      claims: [
        { key: "t", name: "Top", statement: "The top claim holds." },
        { key: "b", name: "Base", statement: "The base claim holds." },
      ],
      edges: [{ premise: "b", claim: "t" }],
    });
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("measure");
  });

  it("after a proposed premise is held, returns to the original claim, not another ready branch", async () => {
    const { app, provider } = setup();
    // Measure: both leaves wrong (the target itself is never asked by click).
    const measure = (name: string): Script => async ({ call }) => {
      await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: `Do you know ${name}?`, claimIds: [ids2(app, chatId)[name]!], modelSolution: "Yes" });
      return "";
    };
    const gradeThen = (next: string | null): Script => async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      if (next) await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: `Do you know ${next}?`, claimIds: [ids2(app, chatId)[next]!], modelSolution: "Yes" });
      return "";
    };
    provider.scripts.push(measure("LeafX"));
    const chatId = legacyGoal(app, "Learn the target", {
      targets: ["t"],
      claims: [
        { key: "t", name: "Target", statement: "The target claim holds." },
        { key: "x", name: "LeafX", statement: "Leaf X holds." },
        { key: "z", name: "LeafZ", statement: "Leaf Z holds." },
      ],
      edges: [
        { premise: "x", claim: "t" },
        { premise: "z", claim: "t" },
      ],
    });
    await idle(app, chatId);
    for (const next of ["LeafZ", null]) {
      provider.scripts.push(gradeThen(next));
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }
    const goalId = app.repo.chat(chatId)!.goalId!;
    expect(app.repo.goal(goalId)!.stage).toBe("plan");
    const id = ids2(app, chatId);

    // Teach X: three missed checks, then a premise P.
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("LeafX");
      await say("Here is why leaf X holds, built up from what you know.");
      await call("ask", { kind: "check", question: "Check X", claimIds: [id.LeafX!] });
      return "";
    });
    app.engine.startTeaching(goalId, null);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) {
      provider.scripts.push(async ({ call, say }) => {
        await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
        await say("A repair of the gap your reasoning shows, before the next check.");
        return "";
      }, askCheck(() => ({ question: "Check X again", claimIds: [id.LeafX!] })));
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }
    let pId = "";
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      await call("propose_premise", { claimId: id.LeafX!, name: "PremiseP", statement: "Premise P holds." });
      pId = ids2(app, chatId).PremiseP!;
      await say("Underneath X there is P. Here is P, explained from the ground up.");
      return "";
    }, askCheck(() => ({ question: "Check P", claimIds: [pId] })));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);

    // Next job: the answer is about P (not LeafZ, which also became ready). Held → back to X.
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("PremiseP");
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Held.");
      expect(res).toContain("LeafX");
      expect(res).not.toContain("LeafZ");
      return "Now back to X.";
    }, async ({ call, say }) => {
      await say("With P in hand, X follows: here is the step from P to X.");
      await call("ask", { kind: "check", question: "Check X once more", claimIds: [id.LeafX!] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(id.LeafX);
  });

  it("keeps a failed learning step retryable across a restart, even after a failed side question", async () => {
    const { app, provider, dir } = setup();
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does W's base hold?", claimIds: [ids2(app, chatId).WBase!], modelSolution: "Yes" });
      return "";
    });
    const chatId = legacyGoal(app, "Learn W", {
      targets: ["t"],
      claims: [
        { key: "t", name: "W", statement: "W always holds." },
        { key: "b", name: "WBase", statement: "W's base always holds." },
      ],
      edges: [{ premise: "b", claim: "t" }],
    });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    provider.scripts.push(async () => {
      throw new Error("usage limit");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    provider.scripts.push(async () => {
      throw new Error("side question failed too");
    });
    app.engine.send(chatId, "What does W mean?");
    await idle(app, chatId);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: card.id } });

    // "Restart": a fresh app on the same data directory still knows what to retry.
    const again = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    again.start();
    expect(again.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: card.id } });
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "wrong" });
      return "Noted.";
    });
    again.engine.retry(chatId);
    await idle(again, chatId);
    expect(again.repo.goal(again.repo.chat(chatId)!.goalId!)!.stage).toBe("plan");
    // The side question was never answered, so it is still offered.
    expect(again.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "message", text: "What does W mean?" } });
  });

  it("setting aside the claim being taught retires its open card and moves on", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    app.repo.insertEdge(b.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    for (const [id, role] of [[t.id, "target"], [a.id, "draft"], [b.id, "draft"]] as const) app.repo.addGoalClaim(goal.id, id, role, role === "target" ? 0 : 1, null);
    for (const id of [t.id, a.id, b.id]) app.repo.insertEvidence({ claimId: id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });

    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const cardA = lastCard(app, chat.id);
    expect(cardA.claimIds).toEqual([a.id]);

    provider.scripts.push(async ({ input, call, say }) => {
      expect(input.prompt).toContain("[" + b.id + "]");
      await say("Here is B, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check B", claimIds: [b.id] });
      return "";
    });
    await app.handle("goals.planAction", { goalId: goal.id, claimId: a.id, action: "park" });
    await idle(app, chat.id);
    expect(app.repo.findCard(chat.id, cardA.id)).toBeNull();
    expect(lastCard(app, chat.id).claimIds).toEqual([b.id]);
  });

  it("refuses a card on a claim set aside while the job runs, and points to the next claim", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    app.repo.insertEdge(b.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    for (const [id, role] of [[t.id, "target"], [a.id, "draft"], [b.id, "draft"]] as const) app.repo.addGoalClaim(goal.id, id, role, role === "target" ? 0 : 1, null);
    for (const id of [t.id, a.id, b.id]) app.repo.insertEvidence({ claimId: id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });

    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      // The learner sets A aside while this job is still running.
      await app.handle("goals.planAction", { goalId: goal.id, claimId: a.id, action: "park" });
      const err = await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] }).catch((e: Error) => e.message);
      expect(err).toContain("Move on to [" + b.id + "]");
      // B hasn't been explained yet, so a check on it right away is refused.
      await expect(call("ask", { kind: "check", question: "Check B now", claimIds: [b.id] })).rejects.toThrow(/Teach before you check/);
      await say("Then on to B, built from what you already hold, one step at a time.");
      await call("ask", { kind: "check", question: "Check B", claimIds: [b.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([b.id]);
    expect(app.repo.goal(goal.id)!.currentClaimId).toBe(b.id);
  });

  /** A goal teaching A (a premise of the target T), its first check on A asked and waiting. */
  async function checkOnA(app: LatiApp, provider: FakeProvider) {
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, a.id, "draft", 1, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    return { chatId: chat.id, a, t, check: lastCard(app, chat.id) };
  }

  it("repairs a check that wasn't held in writing, straight to a new check: no prediction to skip the repair", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: check.id, verdict: "partial" })).toContain("your thinking isn't shown");
      // A repair kept to the tutor's thinking leaves no text above the check, and a prediction can't stand in for it.
      await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] })).rejects.toThrow(/thinking isn't shown/);
      await expect(call("ask", { kind: "predict", question: "Guess what A does here?", claimIds: [a.id] })).rejects.toThrow(/This is a repair/);
      await say("You had the first half; the second half follows because A holds in every case like this.");
      // The repair's check waits for the next turn, once the repair is on screen.
      await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] })).rejects.toThrow(/end your turn/);
      return "";
    }, askCheck(() => ({ question: "Check A again", claimIds: [a.id] })));
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId)).toMatchObject({ kind: "check", question: "Check A again" });
  });

  /** A goal teaching A, then B (both premises of the target T), its first check on A asked and waiting. */
  async function checkOnAthenB(app: LatiApp, provider: FakeProvider) {
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    app.repo.insertEdge(b.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    for (const [id, role] of [[t.id, "target"], [a.id, "draft"], [b.id, "draft"]] as const) app.repo.addGoalClaim(goal.id, id, role, role === "target" ? 0 : 1, null);
    for (const id of [t.id, a.id, b.id]) app.repo.insertEvidence({ claimId: id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    return { chatId: chat.id, goalId: goal.id, a, b, t, check: lastCard(app, chat.id) };
  }

  it("after a grade, teaches in one turn and asks the check in the next, with the same tools, in one message", async () => {
    const { app, provider } = setup();
    const { chatId, b, check } = await checkOnAthenB(app, provider);
    const table = "| Principle | Guideline |\n|---|---|\n| 1 Perceivable | 1.1 Text alternatives |";
    provider.scripts.push(
      async ({ call, say }) => {
        const res = await call("grade", { cardId: check.id, verdict: "correct" });
        expect(res).toContain("Next claim");
        expect(res).toContain("Lati asks you for the check next");
        await expect(call("ask", { kind: "check", question: "Use B.", claimIds: [b.id] })).rejects.toThrow(/end your turn/);
        await say(`B follows from A in one move. Here is how the numbers line up:\n\n${table}`);
        return "";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain("Your lesson is on screen");
        expect(input.prompt).toContain(`[${b.id}] B`);
        // A prediction now would come after its lesson.
        await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [b.id] })).rejects.toThrow(/can only open the step/);
        await expect(call("ask", { kind: "check", question: "Too long", claimIds: [b.id], material: "x".repeat(3_001) })).rejects.toThrow(/3000|3,000/);
        await call("ask", { kind: "check", question: "Which guideline covers alt text? One reason.", claimIds: [b.id], material: table });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    const [first, second] = provider.inputs.slice(-2);
    expect(second!.tools.map((t) => t.name)).toEqual(first!.tools.map((t) => t.name));
    const card = lastCard(app, chatId);
    expect(card).toMatchObject({ kind: "check", claimIds: [b.id], material: table });
    // The lesson and the card are one message, the lesson above the card.
    const message = app.repo.messages(chatId).find((m) => m.parts.some((p) => p.type === "card" && p.card.id === card.id))!;
    expect(message.parts.map((p) => p.type)).toEqual(["text", "card"]);
    // Grading, side questions and a fresh session's recap all see the material.
    const engine = app.engine as unknown as { recap: (m: unknown[]) => string; openCardInfo: (chat: unknown, card: Card) => { material?: string } };
    expect(engine.recap(app.repo.visibleMessages(chatId))).toContain("[material: | Principle | Guideline |");
    expect(engine.openCardInfo(app.repo.chat(chatId), card).material).toBe(table);
    // And the grade of its answer.
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain(`Material shown in the card:\n${table}`);
      return "";
    }, async () => "");
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
  });

  it("lets a prediction open the step after a grade, with no second turn", async () => {
    const { app, provider } = setup();
    const { chatId, b, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: check.id, verdict: "correct" })).toContain("or open with a prediction");
      await say("Here is a case where A alone doesn't settle it.");
      await call("ask", { kind: "predict", question: "What happens here?", claimIds: [b.id] });
      return "";
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 1);
    expect(lastCard(app, chatId).kind).toBe("predict");
  });

  it("asks for a grade still owed with the plain follow-up, and keeps today's wording after the first turn", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async () => "Let me look at your answer.",
      async ({ call, say, input }) => {
        expect(input.prompt).toContain("without calling grade and ask");
        expect(input.prompt).not.toContain("Your lesson is on screen");
        // Before its grade the step may move to another claim, so the follow-up names none.
        expect(input.prompt).not.toContain("The claim being taught");
        expect(await call("grade", { cardId: check.id, verdict: "partial" })).toContain("ask a new check in a different form");
        await say("You had the first half; the second half follows because A holds in every case like this.");
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("needs a lesson on a proposed premise before its check, even after prose written for the old claim", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const goalId = app.repo.chat(chatId)!.goalId!;
    for (let i = 0; i < 2; i++) app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId, goalId, cardKind: "check", note: null, jobId: null });
    provider.scripts.push(
      async ({ call, say }) => {
        expect(await call("grade", { cardId: check.id, verdict: "wrong" })).toContain("propose_premise");
        await say("Your answer shows a gap under A that more repair of A won't close.");
        return "";
      },
      async ({ call, say }) => {
        // Turn 2: the premise was owed. The prose above was about A, so the premise's check needs its own lesson.
        expect(await call("propose_premise", { claimId: a.id, name: "P", statement: "P holds underneath A." })).toContain("Teach it now, then Lati returns");
        const p = ids2(app, chatId).P!;
        await expect(call("ask", { kind: "check", question: "Check P", claimIds: [p] })).rejects.toThrow(/Teach before you check/);
        await say("Underneath A there is P. Here is P, explained from the ground up.");
        await call("ask", { kind: "check", question: "Check P", claimIds: [p] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(lastCard(app, chatId).question).toBe("Check P");
  });

  it("ends a target's turn when the premise it proposes is already known, with no loop", async () => {
    const { app, provider } = setup();
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    const k = app.repo.insertClaim({ name: "K", statement: "K holds underneath T.", jobId: null });
    app.repo.insertEvidence({ claimId: k.id, type: "self_reported", confidence: null, chatId: null, goalId: null, note: "I know this", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: t.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    for (let i = 0; i < 2; i++) app.repo.insertEvidence({ claimId: t.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "check", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan", checkDue: t.id });
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Check T", claimIds: [t.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: card.id, verdict: "wrong" })).toContain("propose_premise");
      const res = await call("propose_premise", { claimId: t.id, name: "K", statement: "K holds underneath T." });
      expect(res).toContain("already known");
      expect(res).toContain("end your turn with no card");
      await say("You already hold K. T follows from K directly: whenever K holds, so does T, here and everywhere.");
      return "";
    }, async ({ call, input }) => {
      // The lesson ended with no card, so the target's check comes in its own step.
      expect(input.prompt).toContain("Ask its check now");
      await call("ask", { kind: "check", question: "Check T again", claimIds: [t.id] });
      return "";
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chat.id, card.id, answer(4));
    await idle(app, chat.id);
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(outcome(app, chat.id).status.status).toBe("done");
    expect(lastCard(app, chat.id).question).toBe("Check T again");
  });

  it("discards the grade when the learner stops between the lesson and its check, and Retry runs the step again", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      app.engine.cancel(chatId);
      return "";
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 1);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "answer", cardId: check.id } });
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a.id] })),
    );
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("recaps the lesson this step already wrote when its session is lost before the check", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const lesson = `You had the first half; the second half follows because A holds in every case like this. ${"More detail. ".repeat(150)}End of lesson.`;
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say(lesson);
        return "";
      },
      async () => {
        throw new Error("No conversation found with session ID: s1");
      },
      async ({ call, input }) => {
        expect(input.resumeSessionId).toBeNull();
        expect(input.prompt).toContain("End of lesson.");
        expect(input.prompt).toContain(`[${a.id}] A`);
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("tells a tutor whose lesson is already up to end the turn, and keeps the plain follow-up after a short first turn", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        await expect(call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] })).rejects.toThrow(/Your lesson is on screen: end your turn now/);
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a.id] })),
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    const again = lastCard(app, chatId);
    // A first turn that wrote under 40 characters gets the plain follow-up, and the floor still wants a lesson.
    provider.scripts.push(
      async ({ call }) => {
        await call("grade", { cardId: again.id, verdict: "partial" });
        return "Close.";
      },
      async ({ call, say, input }) => {
        expect(input.prompt).not.toContain("Your lesson is on screen");
        expect(input.prompt).toContain(`The claim being taught:\n- [${a.id}] A`);
        await expect(call("ask", { kind: "check", question: "Check A, third", claimIds: [a.id] })).rejects.toThrow(/Teach before you check/);
        await say("The half you missed: A holds in every case like this one, so the second step follows.");
        await call("ask", { kind: "check", question: "Check A, third", claimIds: [a.id] });
        return "";
      },
    );
    app.engine.answerCard(chatId, again.id, answer(4));
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A, third");
  });

  it("lets a claim the learner moves to in the check turn open with a prediction, after its own setup", async () => {
    const { app, provider } = setup();
    const { chatId, goalId, b, t, check } = await checkOnAthenB(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "correct" });
        await say("B follows from A in one move: whatever A gives you here, B adds the one step after it.");
        return "";
      },
      async ({ call, say }) => {
        // The learner sets B aside while its check is being written: the step moves on to T, which needs its own lesson.
        await app.handle("goals.planAction", { goalId, claimId: b.id, action: "park" });
        await expect(call("ask", { kind: "check", question: "Use B.", claimIds: [b.id] })).rejects.toThrow(/Move on to/);
        // The claim it moved to has had no lesson yet.
        await expect(call("ask", { kind: "predict", question: "What does T say here?", claimIds: [t.id] })).rejects.toThrow(/Set up the new case/);
        await say("Here is a case where A alone doesn't settle T.");
        await call("ask", { kind: "predict", question: "What does T say here?", claimIds: [t.id] });
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(5));
    await idle(app, chatId);
    expect(lastCard(app, chatId)).toMatchObject({ kind: "predict", claimIds: [t.id] });
  });

  it("fails a step that hangs after its lesson, before the check, and Retry runs it again", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say, signal }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("You had the first half; the second half follows because A holds in every case like this.");
        return "";
      },
      askCheck(() => ({ question: "Check A again", claimIds: [a.id] })),
    );
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(lastCard(app, chatId).question).toBe("Check A again");
  });

  it("drops the lesson and the grade when the learner moves on during the check turn", async () => {
    const { app, provider } = setup();
    const { chatId, check } = await checkOnA(app, provider);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: check.id, verdict: "partial" });
        await say("A lesson the learner moves on from before its check.");
        return "";
      },
      async ({ signal }) => {
        app.engine["supersede"](chatId);
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        return "";
      },
    );
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    const texts = app.repo.visibleMessages(chatId).flatMap((m) => m.parts).flatMap((p) => (p.type === "text" ? [p.text] : []));
    expect(texts.some((x) => x.includes("moves on from"))).toBe(false);
  });

  it("points a repair whose claim the learner just set aside to the next claim, not to the repair", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await app.handle("goals.planAction", { goalId, claimId: a.id, action: "park" });
      const err = await call("ask", { kind: "predict", question: "Guess what A does here?", claimIds: [a.id] }).catch((e: Error) => e.message);
      expect(err).toContain("Move on to");
      expect(err).not.toContain("This is a repair");
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
  });

  it("refuses a prediction in a target's repair with the target's own next move: end the turn, no card", async () => {
    const { app, provider } = setup();
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: t.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(
      async ({ say }) => {
        await say("Here is T, explained from what you already hold, step by step.");
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "check", question: "Check T", claimIds: [t.id], modelSolution: "T" });
        return "";
      },
    );
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const check = lastCard(app, chat.id);
    expect(check.kind).toBe("check");
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "wrong" });
      const err = await call("ask", { kind: "predict", question: "Guess?", claimIds: [t.id] }).catch((e: Error) => e.message);
      expect(err).toContain("This is a repair");
      expect(err).toContain("end your turn with no card");
      await say("Your answer missed why T holds: it follows from the case itself, every time.");
      return "";
    });
    app.engine.answerCard(chat.id, check.id, answer(4));
    await idle(app, chat.id);
    expect(app.repo.findCard(chat.id, check.id)?.card.verdict).toBe("wrong");
  });

  it("keeps a step whose card was shown when the provider then goes quiet, grade included", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, a, t, check } = await checkOnA(app, provider);
    const activity: (string | null | undefined)[] = [];
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call, emit, signal }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
      activity.push(app.engine.jobState(chatId)?.activity);
      // The ask's own label can arrive after its result; then Claude starts the request that ends the turn, and no
      // reply ever comes.
      await emit({ type: "activity", label: "Writing a question" });
      activity.push(app.engine.jobState(chatId)?.activity);
      await emit({ type: "activity", label: "Thinking" });
      activity.push(app.engine.jobState(chatId)?.activity);
      // Claude's usage limit still shows through.
      await emit({ type: "activity", label: "Claude usage limit reached. It resets at 18:00." });
      activity.push(app.engine.jobState(chatId)?.activity);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(activity).toEqual(["Finishing up", "Finishing up", "Finishing up", "Claude usage limit reached. It resets at 18:00."]);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.messages(chatId).flatMap((m) => m.parts).some((p) => p.type === "notice" && p.tone === "warning")).toBe(false);
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId)).toMatchObject({ kind: "check", question: "Check A again", verdict: null });
    // That session stopped mid-turn: the next step starts a fresh one, from a recap that has the kept card.
    expect(app.repo.providerSession(chatId)).toBeNull();
    const again = lastCard(app, chatId);
    provider.scripts.push(async ({ input, call, say }) => {
      expect(input.resumeSessionId).toBeNull();
      expect(input.prompt.match(/<recap>[\s\S]*<\/recap>/)?.[0]).toContain("tutor card (check): Check A again");
      expect(await call("grade", { cardId: again.id, verdict: "correct" })).toContain("Next claim");
      // A is held: on to the target T, taught with no card (its check comes in its own step).
      await say("T builds on A: since A holds in every case like this, T follows directly.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check T", claimIds: [t.id], modelSolution: "T" });
      return "";
    });
    app.engine.answerCard(chatId, again.id, answer(5));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(app.repo.findCard(chatId, again.id)?.card.verdict).toBe("correct");
    expect(lastCard(app, chatId).question).toBe("Check T");
  });

  /** A's check graded partial and repaired; the next turn shows a new check, then hangs. */
  const hangsAfterCard = (app: LatiApp, chatId: string, a: { id: string }, check: Card, shown: () => void): Script[] => [
    async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    },
    async ({ call, signal }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
      shown();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    },
  ];

  it("keeps a step whose card was shown when the learner stops the hung turn, but not when they move on", async () => {
    const { app, provider } = setup();
    const one = await checkOnA(app, provider);
    provider.scripts.push(...hangsAfterCard(app, one.chatId, one.a, one.check, () => app.engine.cancel(one.chatId)));
    app.engine.answerCard(one.chatId, one.check.id, answer(4));
    await idle(app, one.chatId);
    expect(outcome(app, one.chatId).status.status).toBe("done");
    expect(app.repo.messages(one.chatId).flatMap((m) => m.parts).some((p) => p.type === "notice" && p.text.startsWith("Stopped"))).toBe(false);
    expect(app.repo.findCard(one.chatId, one.check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, one.chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(one.chatId)).toBeNull();

    // Stop wins over an error the provider sends before the interrupt lands.
    const race = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: race.check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [race.a.id] });
      app.engine.cancel(race.chatId);
      throw new Error("API Error: socket closed");
    });
    app.engine.answerCard(race.chatId, race.check.id, answer(4));
    await idle(app, race.chatId);
    expect(outcome(app, race.chatId).status.status).toBe("done");
    expect(app.repo.findCard(race.chatId, race.check.id)?.card.verdict).toBe("partial");

    // The learner sets A aside (its new card goes with it), then stops: the step is kept, and nothing more starts.
    const parked = await checkOnA(app, provider);
    const parkedGoal = app.repo.chat(parked.chatId)!.goalId!;
    let parking: Promise<unknown> = Promise.resolve();
    provider.scripts.push(
      ...hangsAfterCard(app, parked.chatId, parked.a, parked.check, () => {
        parking = app.handle("goals.planAction", { goalId: parkedGoal, claimId: parked.a.id, action: "park" }).then(() => app.engine.cancel(parked.chatId));
      }),
    );
    const prompts = provider.prompts.length;
    app.engine.answerCard(parked.chatId, parked.check.id, answer(4));
    await idle(app, parked.chatId);
    await parking;
    await idle(app, parked.chatId);
    expect(outcome(app, parked.chatId).status.status).toBe("done");
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(app.engine.resumable(parked.chatId)).toMatchObject({ kind: "continue" });

    // Moving on still drops what the step wrote.
    const two = await checkOnA(app, provider);
    provider.scripts.push(...hangsAfterCard(app, two.chatId, two.a, two.check, () => app.engine["supersede"](two.chatId)));
    app.engine.answerCard(two.chatId, two.check.id, answer(4));
    await idle(app, two.chatId);
    expect(outcome(app, two.chatId).status).toMatchObject({ status: "cancelled", error: "superseded" });
    expect(app.repo.findCard(two.chatId, two.check.id)?.card.verdict).toBeNull();
    expect(lastCard(app, two.chatId).id).toBe(two.check.id);
  });

  it("keeps a step whose card was shown when Lati quits during its ending", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    let quit: Promise<boolean> = Promise.resolve(true);
    provider.scripts.push(...hangsAfterCard(app, chatId, a, check, () => (quit = app.engine.shutdown())));
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(await quit).toBe(true);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(chatId)).toBeNull();
  });

  it("keeps a step whose session is reported lost after its card, rather than running the turn again", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      return "";
    }, async ({ call }) => {
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
      throw new Error("No conversation found with session ID: s1");
    });
    const prompts = provider.prompts.length;
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(prompts + 2);
    expect(outcome(app, chatId).status.status).toBe("done");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBe("partial");
    expect(lastCard(app, chatId).question).toBe("Check A again");
    expect(app.repo.providerSession(chatId)).toBeNull();
  });

  it("never keeps a step that hit a bug in Lati after its card", async () => {
    const { app, provider } = setup();
    const { chatId, a, check } = await checkOnA(app, provider);
    // A bug while handling an event after the card (a defect, not a provider failure).
    const engine = app.engine as unknown as { onProviderEvent: (ctx: unknown, event: ProviderEvent, s: unknown) => void };
    const original = engine.onProviderEvent.bind(app.engine);
    engine.onProviderEvent = (ctx, event, s) => {
      if (event.type === "activity" && event.label === "boom") throw new Error("a bug in Lati");
      original(ctx, event, s);
    };
    provider.scripts.push(async ({ call, say, emit }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
      await emit({ type: "activity", label: "boom" });
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(lastCard(app, chatId).id).toBe(check.id);
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
  });

  it("still fails a step that goes quiet before its card, leaving the answer ungraded for Retry", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const { chatId, check } = await checkOnA(app, provider);
    provider.scripts.push(async ({ call, say, signal }) => {
      await call("grade", { cardId: check.id, verdict: "partial" });
      await say("You had the first half; the second half follows because A holds in every case like this.");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    app.engine.answerCard(chatId, check.id, answer(4));
    await idle(app, chatId);
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(outcome(app, chatId).notice).toMatchObject({ tone: "warning", text: expect.stringContaining("stopped responding") });
    expect(app.repo.findCard(chatId, check.id)?.card.verdict).toBeNull();
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
  });

  it("after a prediction, the job has to end on a check", async () => {
    const { app, provider } = setup();
    // A is a premise of the target T (a target's check comes in its own step instead).
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, a.id, "draft", 1, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call, say }) => {
      await say("A case to start from.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    provider.scripts.push(async ({ call, say }) => {
      await say("Your guess was close; here is what A says and why it has to be so.");
      await expect(call("ask", { kind: "predict", question: "Another guess?", claimIds: [a.id] })).rejects.toThrow(/then ask a check/);
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { ...answer(3), confidence: null });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("check");
  });

  it("keeps queued messages across a restart and runs them in order", async () => {
    const { app, provider, dir } = setup();
    const chatId = app.engine.createFree();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.scripts.push(async () => {
      await gate;
      return "first answer";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "second");
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    expect(app.engine.queued(chatId)).toBe(1);
    // Quit while the first runs: a fresh app on the same data discards it and runs "second".
    const again = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    provider.scripts.length = 0;
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).toContain("second");
      return "second answer";
    });
    again.start();
    await idle(again, chatId);
    expect(again.repo.messages(chatId).flatMap((m) => m.parts).some((p) => p.type === "text" && p.text === "second answer")).toBe(true);
    // (The old instance's turn stays blocked; it stands in for the process that quit.)
    void release;
  });

  it("lets 'I know this' win over an answer that is being graded", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, a.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    // A (the target) was taught in the step before: its check is due.
    app.repo.updateGoal(goal.id, { stage: "plan", checkDue: a.id });
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      // While this answer is being graded, the learner taps "I know this".
      await app.handle("goals.planAction", { goalId: goal.id, claimId: a.id, action: "know" });
      const res = await call("grade", { cardId: card.id, verdict: "wrong" });
      expect(res).toContain("isn't graded");
      return "Fine, moving on.";
    });
    app.engine.answerCard(chat.id, card.id, answer(5));
    await idle(app, chat.id);
    expect(app.repo.knownSet([a.id]).has(a.id)).toBe(true);
    expect(app.repo.goal(goal.id)!.stage).toBe("done");
  });

  it("never retries or recaps a message that Stop dropped", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    provider.scripts.push(async () => {
      await gate;
      return "first answer";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "dropped question");
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    app.engine.cancel(chatId);
    release();
    await idle(app, chatId);
    // Retry offers the stopped first message, never the dropped one.
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry", input: { type: "message", text: "first" } });
    app.repo.setProviderSession(chatId, null);
    provider.scripts.push(async ({ input }) => {
      expect(input.prompt).not.toContain("dropped question");
      return "ok";
    });
    app.engine.send(chatId, "later");
    await idle(app, chatId);
  });

  it("a set-aside that lands after the grade call still wins at commit", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, a.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    // A (the target) was taught in the step before: its check is due.
    app.repo.updateGoal(goal.id, { stage: "plan", checkDue: a.id });
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "correct" });
      // After grading, before the job commits, the learner taps "I know this".
      await app.handle("goals.planAction", { goalId: goal.id, claimId: a.id, action: "know" });
      return "Held.";
    });
    app.engine.answerCard(chat.id, card.id, answer(5));
    await idle(app, chat.id);
    expect(app.repo.findCard(chat.id, card.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(a.id).map((e) => e.type)).toEqual(["checked_wrong", "self_reported"]);
  });

  it("a late 'I know this' also undoes the premise the job proposed under that claim", async () => {
    const { app, provider } = setup();
    const x = app.repo.insertClaim({ name: "X", statement: "X holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn X");
    const goal = app.repo.insertGoal(chat.id, "Learn X");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, x.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: x.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    // Two missed checks already: the next miss asks for a premise.
    for (let i = 0; i < 2; i++) app.repo.insertEvidence({ claimId: x.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "check", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan", checkDue: x.id });
    provider.scripts.push(async ({ call, say }) => {
      await say("One more try at X, built from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check X", claimIds: [x.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(async ({ call, say }) => {
      expect(await call("grade", { cardId: card.id, verdict: "wrong" })).toContain("propose_premise");
      await call("propose_premise", { claimId: x.id, name: "P", statement: "P holds underneath X." });
      await say("Underneath X there is P. Here is P, explained from the ground up.");
      return "";
    }, async ({ call }) => {
      const pId = app.repo.goalClaims(goal.id).find((r) => r.role === "remediation")!.claimId;
      await call("ask", { kind: "check", question: "Check P", claimIds: [pId] });
      // Before this job commits, the learner taps "I know this" on X.
      await app.handle("goals.planAction", { goalId: goal.id, claimId: x.id, action: "know" });
      return "";
    });
    app.engine.answerCard(chat.id, card.id, answer(5));
    await idle(app, chat.id);
    // The job committed, but without the premise it proposed under X, and without its card.
    expect(app.repo.db.prepare("SELECT status FROM jobs ORDER BY id DESC LIMIT 1").get()).toEqual({ status: "done" });
    expect(app.repo.goalClaims(goal.id).map((r) => r.claimId)).toEqual([x.id]);
    expect(app.repo.claimCount()).toBe(1);
    expect(lastCard(app, chat.id).id).toBe(card.id);
    expect(app.repo.knownSet([x.id]).has(x.id)).toBe(true);
    expect(app.repo.goal(goal.id)!.stage).toBe("done");
  });

  it("a park the rules decide survives the commit, and teaching moves on", async () => {
    const { app, provider } = setup();
    const x = app.repo.insertClaim({ name: "X", statement: "X holds here.", jobId: null });
    const p = app.repo.insertClaim({ name: "P", statement: "P holds underneath X.", jobId: null });
    app.repo.insertEdge(p.id, x.id, null);
    const chat = app.repo.insertChat("goal", "Learn X");
    const goal = app.repo.insertGoal(chat.id, "Learn X");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, x.id, "target", 0, null);
    // P is a proposed premise: it can't propose its own, so its third miss parks it.
    app.repo.addGoalClaim(goal.id, p.id, "remediation", 1, null, x.id);
    for (const id of [x.id, p.id]) app.repo.insertEvidence({ claimId: id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    for (let i = 0; i < 2; i++) app.repo.insertEvidence({ claimId: p.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "check", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });

    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("[" + p.id + "]");
      await say("One more look at P, built from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check P", claimIds: [p.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: card.id, verdict: "wrong" });
      expect(res).toContain("parked");
      expect(res).toContain("[" + x.id + "]");
      await say("We'll come back to P. Now X, stated as an assumption on P for now, built step by step.");
      // X is the target: its lesson ends here, and its check comes in its own step.
      return "";
    });
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Check X", claimIds: [x.id] });
      return "";
    });
    app.engine.answerCard(chat.id, card.id, answer(5));
    await idle(app, chat.id);
    expect(app.repo.parkedSet(goal.id).has(p.id)).toBe(true);
    expect(app.repo.checkAttempts(goal.id, p.id)).toBe(3);
    expect(app.repo.findCard(chat.id, card.id)!.card.verdict).toBe("wrong");
    expect(app.repo.goal(goal.id)!.currentClaimId).toBe(x.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([x.id]);
  });

  it("setting a claim aside while its answer is graded moves on without a Continue click", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    app.repo.insertEdge(b.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    for (const [id, role] of [[t.id, "target"], [a.id, "draft"], [b.id, "draft"]] as const) app.repo.addGoalClaim(goal.id, id, role, role === "target" ? 0 : 1, null);
    for (const id of [t.id, a.id, b.id]) app.repo.insertEvidence({ claimId: id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    provider.scripts.push(
      async ({ call, say }) => {
        await call("grade", { cardId: card.id, verdict: "wrong" });
        await say("A repair of the gap your reasoning shows, before the next check.");
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "check", question: "Check A again", claimIds: [a.id] });
        // The learner sets A aside before this job commits: its new card is stale the moment it lands.
        await app.handle("goals.planAction", { goalId: goal.id, claimId: a.id, action: "park" });
        return "";
      },
      // The automatic next step teaches B.
      async ({ input, call, say }) => {
        expect(input.prompt).toContain("[" + b.id + "]");
        await say("Now B, explained from what you already hold, one step at a time.");
        await call("ask", { kind: "check", question: "Check B", claimIds: [b.id] });
        return "";
      },
    );
    app.engine.answerCard(chat.id, card.id, answer(5));
    await idle(app, chat.id);
    await new Promise((r) => setTimeout(r, 20));
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([b.id]);
  });

  it("shutdown stops the running turn as 'stopped' and keeps queued input for the next launch", async () => {
    const { app, provider } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    app.engine.send(chatId, "first");
    app.engine.send(chatId, "second");
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    await app.engine.shutdown(1000);
    const jobs = app.repo.db.prepare("SELECT status FROM jobs ORDER BY id").all() as { status: string }[];
    expect(jobs.map((j) => j.status)).toEqual(["cancelled", "queued"]);
    const lastNotice = app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice").at(-1);
    expect(lastNotice).toMatchObject({ text: expect.stringContaining("when Lati quit") });
    // If the quit is called off, the queue picks up again.
    provider.scripts.push(async () => "second answer");
    app.engine.resume();
    await idle(app, chatId);
    expect((app.repo.db.prepare("SELECT status FROM jobs ORDER BY id").all() as { status: string }[]).map((j) => j.status)).toEqual(["cancelled", "done"]);
  });

  it("only a due review moves the practice interval up", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
    app.repo.setSchedule(a.id, 1, later);
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 5, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    expect(app.repo.schedule(a.id)).toEqual({ step: 1, dueAt: later });
  });

  it("catches exact duplicates by normalized statement, not search rank", async () => {
    const { app, provider } = setup();
    for (let i = 0; i < 12; i++) app.repo.insertClaim({ name: `Light ${i}`, statement: `Light ${i} light light travels light.`, jobId: null });
    app.repo.insertClaim({ name: "Speed", statement: "Light travels fast.", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "f", name: "Fast light", statement: "light   travels FAST" }], edges: [{ premise: "f", claim: "m" }] }),
      ).rejects.toThrow(/already exists/);
      return "Which part of light?";
    });
    const started = await treeGoal(app, provider, "Learn light");
    goalId = started.goalId;
    await idle(app, started.chatId);
  });

  it("makes each practice problem cover a due review while one is waiting", async () => {
    const { app, provider } = setup();
    const due = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(due.id, 1, new Date(Date.now() - 1000).toISOString());
    const fresh = app.repo.insertClaim({ name: "DNS", statement: "DNS maps names to addresses.", jobId: null });
    app.repo.insertEvidence({ claimId: fresh.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Due for review");
      expect(input.prompt).toContain("not practiced here yet");
      await expect(call("ask", { kind: "problem", question: "How does a name become an address?", claimIds: [fresh.id], modelSolution: "DNS." })).rejects.toThrow(/due for review/);
      await call("ask", { kind: "problem", question: "A file crosses the internet by name. How?", claimIds: [due.id, fresh.id], modelSolution: "DNS, then packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([due.id, fresh.id]);
  });

  it("practices ideas from the graph that no goal taught", async () => {
    const { app, provider } = setup();
    // Imported from LearnHarness: taught there, never scheduled here.
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.insertEvidence({ claimId: a.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    // Only missed while measuring a goal: not learned, so not practiced.
    const b = app.repo.insertClaim({ name: "Routing", statement: "Routers forward packets hop by hop.", jobId: null });
    app.repo.insertEvidence({ claimId: b.id, type: "checked_wrong", confidence: 5, chatId: null, goalId: null, note: null, jobId: null });
    // Imported, then missed while measuring a goal: not held, so not practiced either.
    const c = app.repo.insertClaim({ name: "Checksums", statement: "A checksum catches most corrupted packets.", jobId: null });
    app.repo.insertEvidence({ claimId: c.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported from LearnHarness", jobId: null });
    app.repo.insertEvidence({ claimId: c.id, type: "checked_wrong", confidence: 4, chatId: null, goalId: null, note: null, jobId: null });
    expect(app.repo.practiceSummary(new Date().toISOString())).toMatchObject({ due: 0, available: 1, fresh: 1 });

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Packets");
      expect(input.prompt).not.toContain("Routing");
      expect(input.prompt).not.toContain("Checksums");
      await expect(call("ask", { kind: "problem", question: "How do routers work?", claimIds: [b.id], modelSolution: "Hop by hop." })).rejects.toThrow(/aren't in this practice session/);
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 4, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    // Practising it scheduled it like any other idea.
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.practiceSummary(new Date().toISOString())).toMatchObject({ available: 1, fresh: 0 });
  });

  it("brings a correct guess back for a retest", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 2, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "correct" }] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "In packets", choice: null, confidence: 1, reasoning: "", dontKnow: false });
    await idle(app, chatId);
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.missedInChat(chatId)).toEqual([a.id]);
  });

  // ─── Quicker goal setup ────────────────────────────────────────────────

  /** A goal in Measure over a chain t <- a <- b (and c under b): t is the target, nothing measured yet. */
  function measuringGoal(app: LatiApp, chain = ["T", "A", "B", "C"]) {
    const claims = chain.map((name) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null }));
    for (let i = 1; i < claims.length; i++) app.repo.insertEdge(claims[i]!.id, claims[i - 1]!.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    claims.forEach((c, i) => app.repo.addGoalClaim(goal.id, c.id, i === 0 ? "target" : "draft", i, null));
    app.repo.updateGoal(goal.id, { stage: "measure" });
    return { chat, goal, claims };
  }
  const measureCard = (claimId: string) => ({ kind: "measure", question: "Which holds?", choices: ["This", "That", "Neither"], claimIds: [claimId], modelSolution: "This" });

  it("asks the first measure question in the drafting turn, without a second job", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await expect(call("ask", measureCard("x"))).rejects.toThrow(/Submit the draft tree first/);
      const res = await call("add_draft_tree", {
        targets: ["m"],
        claims: [
          { key: "m", existingId: current(app, goalId) },
          { key: "a", name: "Packets", statement: "All internet data travels in packets." },
        ],
        edges: [{ premise: "a", claim: "m" }],
      });
      expect(res).toContain("Ask the next \"Where you are\" question about this claim alone");
      await call("ask", measureCard(res.match(/\[([0-9A-Z]{26})\] Packets/)![1]!));
      return "";
    });
    const started = await treeGoal(app, provider, "Understand routing");
    goalId = started.goalId;
    const chatId = started.chatId;
    await idle(app, chatId);
    // The outline, then the branch (which asks the first question itself): no measuring job in between.
    expect(provider.prompts.length).toBe(2);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect(goal.stage).toBe("measure");
    expect(app.engine.openCardId(chatId)).toBe(lastCard(app, chatId).id);
  });

  it("records \"I don't know\" while measuring at once, and asks the next question", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    // The chain T ← A ← B ← C is bisected: B first.
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[2]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("I don't know");
      expect(input.prompt).not.toContain("Grade it first");
      // A miss on B puts A past the edge: the search narrows down to C.
      await call("ask", measureCard(claims[3]!.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    // Graded by code, before any tutor turn.
    expect(app.repo.findCard(chat.id, lastCard(app, chat.id).id)!.card.verdict).toBe("wrong");
    expect(app.repo.evidence(claims[2]!.id).some((e) => e.goalId === goal.id && e.cardKind === "measure")).toBe(true);
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([claims[3]!.id]);
  });

  it("stops measuring after the question budget, and plans with the rest to learn", async () => {
    const { app } = setup();
    const chain = Array.from({ length: 9 }, (_, i) => `N${i}`);
    const { chat, goal, claims } = measuringGoal(app, chain);
    // Six questions asked and missed, top-down.
    for (let i = 0; i < 6; i++) {
      app.repo.insertMessage(chat.id, "tutor", [{ type: "card", card: { id: `card${i}`.padEnd(26, "0").toUpperCase().replace(/[ILOU]/g, "0"), kind: "measure", claimIds: [claims[i]!.id], question: "Q?", choices: ["a", "b", "c"], answer: null, verdict: "wrong", feedback: null, modelSolution: "a" } }]);
      app.repo.insertEvidence({ claimId: claims[i]!.id, type: "checked_wrong", confidence: 4, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    }
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
    const notice = (id: string) => app.repo.messages(id).flatMap((m) => m.parts).findLast((p) => p.type === "notice");
    expect(notice(chat.id)).toMatchObject({ text: expect.stringContaining("That's enough questions") });
    // When the sixth click also leaves nothing open, measuring simply ended: no "enough questions".
    const done = measuringGoal(app, chain.slice(0, 7));
    for (let i = 1; i < 7; i++) {
      app.repo.insertMessage(done.chat.id, "tutor", [{ type: "card", card: { id: `done${i}`.padEnd(26, "0").toUpperCase().replace(/[ILOU]/g, "0"), kind: "measure", claimIds: [done.claims[i]!.id], question: "Q?", choices: ["a", "b", "c"], answer: null, verdict: "wrong", feedback: null, modelSolution: "a" } }]);
      app.repo.insertEvidence({ claimId: done.claims[i]!.id, type: "checked_wrong", confidence: 4, chatId: done.chat.id, goalId: done.goal.id, cardKind: "measure", note: null, jobId: null });
    }
    app.engine["enqueue"](done.chat.id, { type: "continue" });
    await idle(app, done.chat.id);
    expect(app.repo.goal(done.goal.id)!.stage).toBe("plan");
    expect(notice(done.chat.id)).toMatchObject({ text: "Measuring is done. Your plan is ready." });
  });

  it("skips the rest of measuring on request, closing the open question", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    await app.handle("goals.skipMeasure", { goalId: goal.id });
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
    expect(app.engine.openCardId(chat.id)).toBeNull();
    await expect(app.handle("goals.skipMeasure", { goalId: goal.id })).rejects.toThrow(/isn't asking/);
  });

  it("redrafts with a change of scope, dropping the old draft's own claims but not reused ones", async () => {
    const { app, provider } = setup();
    const reused = app.repo.insertClaim({ name: "Bits", statement: "Digital data is a sequence of bits.", jobId: null });
    app.repo.insertEvidence({ claimId: reused.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported", jobId: null });
    provider.scripts.push(async () => "");
    const chatId = legacyGoal(app, "The internet", {
      targets: ["t"],
      claims: [{ key: "t", name: "History", statement: "ARPANET first linked four sites in 1969." }, { key: "b", existingId: reused.id }],
      edges: [{ premise: "b", claim: "t" }],
    });
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    const history = app.repo.goalClaims(goalId).map((r) => r.claimId).find((id) => id !== reused.id)!;
    provider.scripts.length = 0;
    // An old goal redrafted is outlined afresh: the words go to the outline step.
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Change of scope: just how packets move");
      await call("set_outline", { ...WORDS, subject: "How packets move", capstone: null, milestones: [milestone("packets", "Packets")] });
      return "";
    });
    await app.handle("goals.rescope", { goalId, text: "just how packets move" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outline!.subject).toBe("How packets move");
    expect(app.repo.goal(goalId)!.stage).toBe("draft");
    expect(app.repo.claim(history)).toBeNull();
    expect(app.repo.claim(reused.id)).not.toBeNull();
    expect(app.repo.goalClaims(goalId)).toEqual([]);
    // The question budget starts over for the new scope.
    expect(app.repo.goal(goalId)!.measureFrom).not.toBeNull();
  });

  it("places an idea on a right click without making it known, and probes the target in writing once a direct part is placed", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    const [t, a, b] = [claims[0]!, claims[1]!, claims[2]!];
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(b.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    // Right on B: placed; C under it is covered; A is the one left open.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toContain(`claimIds ["${a.id}"]`);
      await call("ask", measureCard(a.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 4, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(app.repo.knownSet([b.id]).has(b.id)).toBe(false);
    // Right on A, directly under the target: its written probe is due.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toContain('kind "probe"');
      await call("ask", { kind: "probe", question: "Put it together: why does T hold here?", claimIds: [t.id], modelSolution: "Because A." });
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 5, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("measure");
    // A pass in writing settles the target: the goal is reached right here, no Plan, no Teach.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toContain("Measuring is complete");
      return "That's it.";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, answer(5, "T holds because A does, and A because B."));
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("done");
    expect(app.repo.messages(chat.id).flatMap((m) => m.parts).some((p) => p.type === "notice" && p.text === "Goal reached.")).toBe(true);
    // Clicks never made anything known; the written probe did.
    expect([...app.repo.knownSet(claims.map((c) => c.id))]).toEqual([t.id]);
  });

  it("treats a right guess as a miss for the search", async () => {
    const { app, provider } = setup();
    const { chat, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[2]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      await call("ask", measureCard(claims[3]!.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 2, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([claims[3]!.id]);
  });

  it("skips silently while the tutor is mid-turn: no Stopped notice, no Retry", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    let release: () => void = () => {};
    provider.scripts.push(async ({ call }) => {
      await new Promise<void>((r) => (release = r));
      await call("ask", measureCard(claims[0]!.id)).catch(() => {});
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await new Promise((r) => setTimeout(r, 20));
    await app.handle("goals.skipMeasure", { goalId: goal.id });
    release();
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
    const texts = app.repo.messages(chat.id).flatMap((m) => m.parts.map((p) => (p.type === "notice" ? p.text : "")));
    expect(texts.some((t) => t.startsWith("Stopped"))).toBe(false);
    expect(app.engine.resumable(chat.id)).toBeNull();
    expect(app.engine.openCardId(chat.id)).toBeNull();
  });

  it("still asks a target's written probe that the last click makes due, past the question budget", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    // B already placed; five clicks spent elsewhere.
    app.repo.insertEvidence({ claimId: claims[2]!.id, type: "checked_correct", confidence: 4, chatId: chat.id, goalId: goal.id, cardKind: "measure", written: false, note: null, jobId: null });
    for (let i = 0; i < 5; i++) {
      app.repo.insertMessage(chat.id, "tutor", [{ type: "card", card: { id: `Q${i}`.padEnd(26, "0"), kind: "measure", claimIds: [claims[2]!.id], question: "Q?", choices: ["a", "b", "c"], answer: null, verdict: "correct", feedback: null, modelSolution: "a", targetId: claims[0]!.id } }]);
    }
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[1]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toContain('kind "probe"');
      await call("ask", { kind: "probe", question: "Put it together: why does T hold?", claimIds: [claims[0]!.id], modelSolution: "Because A." });
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 5, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("probe");
    // "I don't know" on the probe is settled by code; nothing's left to ask, so the plan is next.
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
  });

  it("doesn't let the tutor grade a hint request as the end of a problem", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 2, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      await expect(call("grade", { cardId: lastCard(app, chatId).id, results: [{ claimId: a.id, verdict: "wrong" }] })).rejects.toThrow(/asked for a hint/);
      await say("Where does a file go before it leaves your machine?");
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "it goes over wires", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await idle(app, chatId);
    expect(lastCard(app, chatId).verdict).toBeNull();
    expect(app.repo.schedule(a.id)!.step).toBe(2);
  });

  it("keeps a failed side question's Retry when the learner skips measuring", async () => {
    const { app, provider } = setup();
    const { chat, goal } = measuringGoal(app);
    provider.scripts.push(async () => {
      throw new Error("network blip");
    });
    app.engine.send(chat.id, "What's a half-life?");
    await idle(app, chat.id);
    expect(app.engine.resumable(chat.id)?.kind).toBe("retry");
    await app.handle("goals.skipMeasure", { goalId: goal.id });
    expect(app.engine.resumable(chat.id)).toMatchObject({ kind: "retry", input: { type: "message" } });
  });

  it("lets a side question being answered finish when the learner skips measuring", async () => {
    const { app, provider } = setup();
    const { chat, goal } = measuringGoal(app);
    let release: () => void = () => {};
    provider.scripts.push(async ({ say }) => {
      await new Promise<void>((r) => (release = r));
      await say("A half-life is the time for half of it to clear.");
      return "";
    });
    app.engine.send(chat.id, "What's a half-life?");
    await new Promise((r) => setTimeout(r, 20));
    await app.handle("goals.skipMeasure", { goalId: goal.id });
    release();
    await idle(app, chat.id);
    const last = app.repo.messages(chat.id).at(-1)!;
    expect(last.role).toBe("tutor");
    expect(JSON.stringify(last.parts)).toContain("half-life");
  });

  it("keeps the premises of ideas a redraft keeps, and ignores undone taps", async () => {
    const { app } = setup();
    const { chat, goal, claims } = measuringGoal(app, ["T", "A", "B"]);
    for (const c of claims) app.repo.addSource(c.id, "chat", chat.id, "Learn T", null);
    // T was shown known; A and B are only its premises. An undone "I know this" on B doesn't count.
    app.repo.insertEvidence({ claimId: claims[0]!.id, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.insertEvidence({ claimId: claims[2]!.id, type: "self_reported", confidence: null, chatId: chat.id, goalId: goal.id, note: "I know this", jobId: null });
    app.repo.revokeSelfReports(claims[2]!.id);
    app.repo.clearGoalDraft(goal.id, chat.id);
    expect(claims.map((c) => app.repo.claim(c.id) !== null)).toEqual([true, true, true]);
    // Without anything known, all three go.
    const other = measuringGoal(app, ["X", "Y"]);
    for (const c of other.claims) app.repo.addSource(c.id, "chat", other.chat.id, "Learn X", null);
    app.repo.clearGoalDraft(other.goal.id, other.chat.id);
    expect(other.claims.map((c) => app.repo.claim(c.id))).toEqual([null, null]);
  });

  it("teaches a goal's target in one step and asks its check in the next, on its own", async () => {
    const { app, provider } = setup();
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: t.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call, say }) => {
      await say("A case to start from.");
      await call("ask", { kind: "predict", question: "What would happen?", claimIds: [t.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    // The lesson: a check on the target here is refused, and the step ends with no card.
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("skipped the prediction");
      expect(input.prompt).toContain("Lati asks its check next, in its own step");
      await say("Here is T, explained from what you already hold, step by step.");
      await expect(call("ask", { kind: "check", question: "Check T", claimIds: [t.id] })).rejects.toThrow(/its own step/);
      return "";
    });
    // The check step: only a check, and its text is dropped.
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("Ask its check now");
      await say("A short lead-in the learner shouldn't see.");
      await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [t.id] })).rejects.toThrow(/only asks the target's check/);
      await call("ask", { kind: "check", question: "A fresh case: what does T say here?", claimIds: [t.id] });
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("check");
    expect(app.repo.goal(goal.id)!.checkDue).toBeNull();
    const texts = app.repo.messages(chat.id).flatMap((m) => m.parts).flatMap((p) => (p.type === "text" ? [p.text] : []));
    expect(texts.some((x) => x.includes("lead-in"))).toBe(false);
    expect(texts.some((x) => x.includes("Here is T"))).toBe(true);
  });

  it("grades \"Show solution\" on a practice problem as a miss", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    app.repo.setSchedule(a.id, 3, new Date(Date.now() - 1000).toISOString());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "A file crosses the internet. How?", claimIds: [a.id], modelSolution: "In packets." });
      return "";
    });
    const chatId = app.engine.createPractice();
    await idle(app, chatId);
    // Settled by code at once: no tutor turn, a miss, and the idea back in a day.
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: false, reveal: true });
    expect(lastCard(app, chatId).verdict).toBe("wrong");
    expect(app.engine.jobState(chatId)).toBeNull();
    expect(app.repo.schedule(a.id)!.step).toBe(0);
    expect(app.repo.evidence(a.id).at(-1)!.type).toBe("missed");
  });

  it("limits a practice session to the ideas asked for, and carries on today's whole-graph session", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "Packets", statement: "All internet data travels in packets.", jobId: null });
    const b = app.repo.insertClaim({ name: "DNS", statement: "DNS maps names to addresses.", jobId: null });
    for (const c of [a, b]) app.repo.insertEvidence({ claimId: c.id, type: "taught", confidence: null, chatId: null, goalId: null, note: "Imported", jobId: null });
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("DNS");
      expect(input.prompt).not.toContain("Packets");
      await expect(call("ask", { kind: "problem", question: "How does data move?", claimIds: [a.id], modelSolution: "Packets." })).rejects.toThrow(/aren't in this practice session/);
      await call("ask", { kind: "problem", question: "How does a name become an address?", claimIds: [b.id], modelSolution: "DNS." });
      return "";
    });
    const focused = app.engine.createPractice({ claimIds: [b.id], title: "DNS" });
    await idle(app, focused);
    expect(app.repo.chat(focused)!.title).toBe("Practice · DNS");

    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "How does data move?", claimIds: [a.id], modelSolution: "Packets." });
      return "";
    });
    const whole = app.engine.createPractice();
    await idle(app, whole);
    expect(whole).not.toBe(focused);
    // Practice again today: the same session, its open problem still waiting (no new job).
    expect(app.engine.createPractice()).toBe(whole);
    expect(provider.scripts.length).toBe(0);
    // The same ideas again today: the same session.
    expect(app.engine.createPractice({ claimIds: [b.id], title: "DNS" })).toBe(focused);
    // Nothing practicable (an empty island, an idea never learned): refused, no empty session.
    const unlearned = app.repo.insertClaim({ name: "BGP", statement: "BGP routes between networks.", jobId: null });
    expect(() => app.engine.createPractice({ claimIds: [] })).toThrow(/Nothing here to practice/);
    expect(() => app.engine.createPractice({ claimIds: [unlearned.id] })).toThrow(/Nothing to practice here/);
  });

  it("rejects links that would create a loop", async () => {
    const { app } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds.", jobId: null });
    const b = app.repo.insertClaim({ name: "B", statement: "B holds.", jobId: null });
    app.repo.insertEdge(a.id, b.id, null);
    expect(() => app.repo.insertEdge(b.id, a.id, null)).toThrow(/loop/);
  });
});

describe("where you are: clicks place, written answers settle", () => {
  /** A goal T ← A, T ← B with some evidence, in the given stage. */
  function goalWith(app: LatiApp, stage: "measure" | "plan" | "teach" | "done") {
    const [t, a, b] = ["T", "A", "B"].map((name) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null }));
    app.repo.insertEdge(a!.id, t!.id, null);
    app.repo.insertEdge(b!.id, t!.id, null);
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t!.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, a!.id, "draft", 1, null);
    app.repo.addGoalClaim(goal.id, b!.id, "draft", 1, null);
    app.repo.updateGoal(goal.id, { stage, ...(stage === "teach" ? { startDate: new Date().toISOString() } : {}) });
    const ev = (claimId: string, type: "checked_correct" | "checked_wrong", cardKind: string, written: boolean | null, goalId: string | null = goal.id) =>
      app.repo.insertEvidence({ claimId, type, confidence: 5, chatId: chat.id, goalId, cardKind, written, note: null, jobId: null });
    return { t: t!, a: a!, b: b!, chat, goal, ev };
  }

  it("reopens a goal closed on clicks alone, quietly, and leaves ones finished properly", async () => {
    const { app, provider, dir } = setup();
    const clicked = goalWith(app, "done");
    clicked.ev(clicked.t.id, "checked_correct", "measure", false);
    app.repo.insertMessage(clicked.chat.id, "system", [{ type: "notice", tone: "progress", text: "Goal reached: you already hold everything it needs." }]);
    const proper = goalWith(app, "done");
    // Checked in writing before answers were marked written or not: counts as it did for a goal finished then.
    proper.ev(proper.t.id, "checked_correct", "check", null);
    app.repo.insertMessage(proper.chat.id, "system", [{ type: "notice", tone: "progress", text: "Goal reached." }]);
    // Missed in Practice afterwards: it slipped, but the goal was reached properly, so it stays done.
    await new Promise((r) => setTimeout(r, 5));
    proper.ev(proper.t.id, "checked_wrong", "problem", false, null);
    const again = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    again.start();
    await idle(again, clicked.chat.id);
    expect(again.repo.goal(clicked.goal.id)!.stage).toBe("measure");
    expect(again.repo.goal(clicked.goal.id)!.startDate).toBeNull();
    expect(again.repo.messages(clicked.chat.id).flatMap((m) => m.parts).some((p) => p.type === "notice" && p.text.includes("closed on quick answers"))).toBe(true);
    // No tutor turn at startup: the learner picks it up with Continue.
    expect(provider.prompts).toHaveLength(0);
    expect(again.engine.resumable(clicked.chat.id)).toMatchObject({ kind: "continue" });
    expect(again.repo.goal(proper.goal.id)!.stage).toBe("done");
  });

  it("keeps a ladder probe through an unrelated tap, and teaches the part a ladder miss opens before the claim", async () => {
    const { app, provider } = setup();
    const g = goalWith(app, "teach");
    // B known in writing, A placed by a click; T has used up its rechecks.
    g.ev(g.b.id, "checked_correct", "check", true);
    g.ev(g.a.id, "checked_correct", "measure", false);
    for (let i = 0; i < 3; i++) g.ev(g.t.id, "checked_wrong", "check", true);
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Claim to probe now");
      await call("ask", { kind: "probe", question: "Why does A hold here?", claimIds: [g.a.id], modelSolution: "Because." });
      return "";
    });
    app.engine["enqueue"](g.chat.id, { type: "continue" });
    await idle(app, g.chat.id);
    const probe = lastCard(app, g.chat.id);
    expect(probe.kind).toBe("probe");
    // An unrelated "I know this" doesn't take the ladder probe away.
    await app.handle("goals.planAction", { goalId: g.goal.id, claimId: g.b.id, action: "know" });
    await idle(app, g.chat.id);
    expect(app.engine.openCardId(g.chat.id)).toBe(probe.id);
    // It misses: A is no longer placed, and it's taught before T.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: probe.id, verdict: "wrong" });
      expect(res).toContain("Next claim");
      expect(res).toContain(`[${g.a.id}]`);
      await say("Not quite. Here's a case for A.");
      await call("ask", { kind: "predict", question: "Guess why A holds?", claimIds: [g.a.id] });
      return "";
    });
    app.engine.answerCard(g.chat.id, probe.id, answer(4, "No idea really, a guess."));
    await idle(app, g.chat.id);
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.a.id)!.placed).toBe(false);
  });

  it("teaches the part a missed probe opens in one turn and checks it in the next", async () => {
    const { app, provider } = setup();
    const g = goalWith(app, "teach");
    g.ev(g.b.id, "checked_correct", "check", true);
    g.ev(g.a.id, "checked_correct", "measure", false);
    for (let i = 0; i < 3; i++) g.ev(g.t.id, "checked_wrong", "check", true);
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "probe", question: "Why does A hold here?", claimIds: [g.a.id], modelSolution: "Because." });
      return "";
    });
    app.engine["enqueue"](g.chat.id, { type: "continue" });
    await idle(app, g.chat.id);
    const probe = lastCard(app, g.chat.id);
    provider.scripts.push(
      async ({ call, say }) => {
        expect(await call("grade", { cardId: probe.id, verdict: "wrong" })).toContain("Lati asks you for the check next");
        await expect(call("ask", { kind: "check", question: "Use A.", claimIds: [g.a.id] })).rejects.toThrow(/end your turn/);
        await say("A holds here because the case gives you exactly what A needs, every time.");
        return "";
      },
      askCheck(() => ({ question: "Use A. One reason.", claimIds: [g.a.id] })),
    );
    app.engine.answerCard(g.chat.id, probe.id, answer(4, "A guess."));
    await idle(app, g.chat.id);
    expect(lastCard(app, g.chat.id)).toMatchObject({ kind: "check", claimIds: [g.a.id] });
  });

  it("closes a ladder probe that stopped being the step: its idea un-placed by a written miss elsewhere", async () => {
    const { app } = setup();
    const g = goalWith(app, "teach");
    g.ev(g.b.id, "checked_correct", "check", true);
    g.ev(g.a.id, "checked_correct", "measure", false);
    for (let i = 0; i < 3; i++) g.ev(g.t.id, "checked_wrong", "check", true);
    const probe = { id: "LADDER".padEnd(26, "0"), kind: "probe" as const, claimIds: [g.a.id], question: "Why does A hold here?", choices: null, answer: null, verdict: null, feedback: null, modelSolution: "Because." };
    app.repo.insertMessage(g.chat.id, "tutor", [{ type: "card", card: probe }]);
    expect(app.engine.openCardId(g.chat.id)).toBe(probe.id);
    // Missed in writing in another goal: A is on the plan to be taught now, not probed.
    await new Promise((r) => setTimeout(r, 5));
    g.ev(g.a.id, "checked_wrong", "check", true, null);
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.a.id)!.placed).toBe(false);
    expect(app.engine.openCardId(g.chat.id)).toBeNull();
  });

  it("ladders the highest placed parts first", () => {
    const { app } = setup();
    const g = goalWith(app, "teach");
    // C sits under T but deeper; drafted before A and B, it still comes after them.
    const c = app.repo.insertClaim({ name: "C", statement: "C holds here.", jobId: null });
    app.repo.insertEdge(c.id, g.t.id, null);
    app.repo.db.prepare("DELETE FROM goal_claims WHERE goal_id = ? AND claim_id IN (?, ?)").run(g.goal.id, g.a.id, g.b.id);
    app.repo.addGoalClaim(g.goal.id, c.id, "draft", 2, null);
    app.repo.addGoalClaim(g.goal.id, g.b.id, "draft", 1, null);
    app.repo.addGoalClaim(g.goal.id, g.a.id, "draft", 1, null);
    for (const id of [c.id, g.a.id, g.b.id]) g.ev(id, "checked_correct", "measure", false);
    for (let i = 0; i < 3; i++) g.ev(g.t.id, "checked_wrong", "check", true);
    const d = app.engine["goalState"](g.goal.id, null).d;
    expect(app.engine["ladderProbes"](g.goal.id, g.t.id, d)).toEqual([g.b.id, g.a.id, c.id]);
  });

  it("reads which old answers were written off the cards that asked them", async () => {
    const { app, provider, dir } = setup();
    const g = goalWith(app, "teach");
    const card = (id: string, kind: "measure" | "check", claimId: string, choices: string[] | null, verdict: "correct" | "wrong" | null = "correct") =>
      app.repo.insertMessage(g.chat.id, "tutor", [{ type: "card", card: { id: id.padEnd(26, "0"), kind, claimIds: [claimId], question: "Which holds?", choices, answer: null, verdict, feedback: null, modelSolution: "x" } }]);
    card("WRT", "check", g.t.id, null);
    g.ev(g.t.id, "checked_correct", "check", null);
    // A: a written check missed, then a choice recheck passed, and a third (with choices) asked before the job that
    // graded the second committed, so its answer is stamped after that card. Each answer goes with the card it graded.
    card("AWR", "check", g.a.id, null, "wrong");
    card("PCK", "check", g.a.id, ["a", "b", "c"]);
    card("ANX", "check", g.a.id, ["a", "b", "c"], null);
    g.ev(g.a.id, "checked_wrong", "check", null);
    g.ev(g.a.id, "checked_correct", "check", null);
    card("CLK", "measure", g.b.id, ["a", "b", "c"]);
    g.ev(g.b.id, "checked_correct", "measure", null);
    // A goal still being taught, from before `written` was kept: its written target pass would count for nothing.
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.t.id)!.status).toBe("unknown");
    // A goal closed by a choice check after teaching (the normal loop then): the check reads as a pick, yet it stays
    // done and its target known.
    const closed = goalWith(app, "done");
    app.repo.insertMessage(closed.chat.id, "tutor", [{ type: "card", card: { id: "OLDCHK".padEnd(26, "0"), kind: "check", claimIds: [closed.t.id], question: "Which holds?", choices: ["a", "b", "c"], answer: null, verdict: "correct", feedback: null, modelSolution: "a" } }]);
    closed.ev(closed.t.id, "checked_correct", "check", null);
    app.repo.insertMessage(closed.chat.id, "system", [{ type: "notice", tone: "progress", text: "Goal reached." }]);
    app.repo.db.exec("PRAGMA user_version = 10");
    const again = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    const writtenOf = (claimId: string) =>
      (again.repo.db.prepare("SELECT written FROM evidence WHERE claim_id = ? ORDER BY created_at, id").all(claimId) as { written: number | null }[]).map((r) => r.written);
    expect([g.t.id, g.a.id, g.b.id, closed.t.id].map(writtenOf)).toEqual([[1], [1, 0], [0], [0]]);
    expect(again.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.t.id)!.status).toBe("known");
    again.start();
    await idle(again, closed.chat.id);
    expect(again.repo.goal(closed.goal.id)!.stage).toBe("done");
    expect(again.goal(closed.goal.id)!.plan.find((p) => p.claim.id === closed.t.id)!.status).toBe("known");
  });

  it("probes cold only within the branch its target's probe vouched for, and as set aside then", async () => {
    // T1 rests on A (placed), A on B; T2 needs B directly. T1's probe in Measure missed; B was never asked.
    const { app } = setup();
    const [t1, t2, a, b] = ["T1", "T2", "A", "B"].map((name) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null }));
    app.repo.insertEdge(a!.id, t1!.id, null);
    app.repo.insertEdge(b!.id, a!.id, null);
    app.repo.insertEdge(b!.id, t2!.id, null);
    const chat = app.repo.insertChat("goal", "Learn T1 and T2");
    const goal = app.repo.insertGoal(chat.id, "Learn T1 and T2");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t1!.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, t2!.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, a!.id, "draft", 1, null);
    app.repo.addGoalClaim(goal.id, b!.id, "draft", 2, null);
    const ev = (claimId: string, type: "checked_correct" | "checked_wrong", cardKind: string, written: boolean) =>
      app.repo.insertEvidence({ claimId, type, confidence: 4, chatId: chat.id, goalId: goal.id, cardKind, written, note: null, jobId: null });
    ev(a!.id, "checked_correct", "measure", false);
    ev(t1!.id, "checked_wrong", "probe", true);
    app.repo.updateGoal(goal.id, { stage: "teach", startDate: nowIso() });
    await new Promise((r) => setTimeout(r, 10));
    // B is under placed A for T1, and T2 was never probed: T1 is taught, nothing is probed cold.
    expect(app.engine["nextTeachStep"](goal.id, null, null)).toEqual({ kind: "teach", claimId: t1!.id });
    // A ladder probe on A misses: B opens under T1, but it was only T2's question when teaching started, so it's taught.
    ev(a!.id, "checked_wrong", "probe", true);
    expect(app.engine["nextTeachStep"](goal.id, null, null)).toEqual({ kind: "teach", claimId: b!.id });

    // Set aside before teaching started and brought back since: it wasn't untested then, so it's taught.
    const g = goalWith(app, "plan");
    g.ev(g.a.id, "checked_correct", "measure", false);
    g.ev(g.t.id, "checked_wrong", "probe", true);
    app.repo.logGoalChange(g.goal.id, g.b.id, "parked", null);
    app.repo.updateGoal(g.goal.id, { stage: "teach", startDate: nowIso() });
    await new Promise((r) => setTimeout(r, 10));
    app.repo.logGoalChange(g.goal.id, g.b.id, "unparked", null);
    expect(app.engine["nextTeachStep"](g.goal.id, null, null)).toEqual({ kind: "teach", claimId: g.b.id });

    // X sat only under placed A when teaching started; a link made since (say, by another goal) puts it under B.
    const h = goalWith(app, "plan");
    const x = app.repo.insertClaim({ name: "X", statement: "X holds here.", jobId: null });
    app.repo.insertEdge(x.id, h.a.id, null);
    app.repo.addGoalClaim(h.goal.id, x.id, "draft", 2, null);
    h.ev(h.a.id, "checked_correct", "measure", false);
    h.ev(h.t.id, "checked_wrong", "probe", true);
    app.repo.updateGoal(h.goal.id, { stage: "teach", startDate: nowIso() });
    await new Promise((r) => setTimeout(r, 10));
    app.repo.insertEdge(x.id, h.b.id, null);
    expect(app.engine["nextTeachStep"](h.goal.id, null, null)).toEqual({ kind: "teach", claimId: x.id });
  });

  it("teaches a premise proposed mid-Teach to a beginner, never probing it cold", async () => {
    const { app } = setup();
    const g = goalWith(app, "measure");
    // Missed both parts in Measure: no target probe, so nothing showed competence.
    g.ev(g.a.id, "checked_wrong", "measure", false);
    g.ev(g.b.id, "checked_wrong", "measure", false);
    app.repo.updateGoal(g.goal.id, { stage: "teach", startDate: nowIso() });
    await new Promise((r) => setTimeout(r, 10));
    // Taught both; then T, checked in writing, is missed until its rechecks run out, and a premise is proposed.
    g.ev(g.a.id, "checked_correct", "check", true);
    g.ev(g.b.id, "checked_correct", "check", true);
    for (let i = 0; i < 3; i++) g.ev(g.t.id, "checked_wrong", "check", true);
    const p = app.repo.insertClaim({ name: "P", statement: "P holds here.", jobId: null });
    app.repo.insertEdge(p.id, g.t.id, null);
    app.repo.addGoalClaim(g.goal.id, p.id, "remediation", 1, null, g.t.id);
    expect(app.engine["nextTeachStep"](g.goal.id, null, null)).toEqual({ kind: "teach", claimId: p.id });
  });

  it("retires cards from before the change: a click on a target, and a queued answer to one", async () => {
    const { app, provider } = setup();
    const g = goalWith(app, "measure");
    const legacy = { id: "LEGACY".padEnd(26, "0"), kind: "measure" as const, claimIds: [g.t.id], question: "T?", choices: ["a", "b", "c"], verdict: null, feedback: null, modelSolution: "a" };
    app.repo.insertMessage(g.chat.id, "tutor", [{ type: "card", card: { ...legacy, answer: null } }]);
    expect(app.engine.openCardId(g.chat.id)).toBeNull();
    // An answer that was already queued under the old rules is set aside, and measuring carries on.
    app.repo.updateCard(g.chat.id, legacy.id, (c) => ({ ...c, answer: { text: "", choice: "a", confidence: 4, reasoning: "", dontKnow: false } }));
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which holds?", choices: ["This", "That", "Neither"], claimIds: [g.a.id], modelSolution: "This" });
      return "";
    });
    app.engine["enqueue"](g.chat.id, { type: "answer", cardId: legacy.id });
    await idle(app, g.chat.id);
    expect(app.repo.findCard(g.chat.id, legacy.id)).toBeNull();
    expect(lastCard(app, g.chat.id).claimIds).toEqual([g.a.id]);
  });

  it("closes an open click whose idea was learned elsewhere meanwhile", () => {
    const { app } = setup();
    const g = goalWith(app, "measure");
    app.repo.insertMessage(g.chat.id, "tutor", [
      { type: "card", card: { id: "OPEN".padEnd(26, "0"), kind: "measure", claimIds: [g.a.id], question: "A?", choices: ["a", "b", "c"], answer: null, verdict: null, feedback: null, modelSolution: "a", targetId: g.t.id } },
    ]);
    expect(app.engine.openCardId(g.chat.id)).not.toBeNull();
    g.ev(g.a.id, "checked_correct", "check", true, null);
    expect(app.engine.openCardId(g.chat.id)).toBeNull();
  });

  it("never lets a choice pick elsewhere reach a goal's target", () => {
    const { app } = setup();
    const g = goalWith(app, "teach");
    // Picked right in a check somewhere else: known in the graph, but this goal's target isn't reached by a pick.
    g.ev(g.t.id, "checked_correct", "check", false, null);
    expect(app.repo.knownSet([g.t.id]).has(g.t.id)).toBe(true);
    const view = app.goal(g.goal.id)!;
    expect(view.plan.find((p) => p.claim.id === g.t.id)!.status).toBe("unknown");
  });

  it("keeps click-only ideas out of Practice", () => {
    const { app } = setup();
    const g = goalWith(app, "plan");
    g.ev(g.a.id, "checked_correct", "measure", false);
    expect(app.repo.unpracticedClaims()).not.toContain(g.a.id);
  });

  it("starts from the basics after a skip: earlier clicks stop placing anything", async () => {
    const { app } = setup();
    const g = goalWith(app, "measure");
    g.ev(g.a.id, "checked_correct", "measure", false);
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.a.id)!.placed).toBe(true);
    await app.handle("goals.skipMeasure", { goalId: g.goal.id });
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.a.id)!.placed).toBe(false);
  });

  it("probes an untested idea in writing first only when its target's probe showed competence", async () => {
    for (const probed of [true, false]) {
      const { app, provider } = setup();
      const g = goalWith(app, "measure");
      g.ev(g.a.id, "checked_correct", "measure", false);
      if (probed) g.ev(g.t.id, "checked_wrong", "probe", true);
      app.repo.updateGoal(g.goal.id, { stage: "teach", startDate: nowIso() });
      await new Promise((r) => setTimeout(r, 10));
      provider.scripts.push(async ({ input, call, say }) => {
        expect(input.prompt).toContain(probed ? "Claim to probe now" : "Claim to teach now");
        expect(input.prompt).toContain("[" + g.b.id + "]");
        if (probed) {
          await expect(call("ask", { kind: "check", question: "Does B hold?", claimIds: [g.b.id] })).rejects.toThrow(/written probe/);
          await call("ask", { kind: "probe", question: "Why does B hold here?", claimIds: [g.b.id], modelSolution: "Because." });
        } else {
          await expect(call("ask", { kind: "probe", question: "B in words?", claimIds: [g.b.id], modelSolution: "Because." })).rejects.toThrow(/being taught/);
          await say("Here is why B holds, from the ground up, one step at a time.");
          await call("ask", { kind: "check", question: "Does B hold?", claimIds: [g.b.id] });
        }
        return "";
      });
      app.engine["enqueue"](g.chat.id, { type: "continue" });
      await idle(app, g.chat.id);
      expect(lastCard(app, g.chat.id).kind).toBe(probed ? "probe" : "check");
    }
  });
});

describe("deleting from the knowledge map", () => {
  /**
   * Two goals, each its own island: G1 (T1 ← A, S and eight more) and, later, G2 (T2 ← S and eight more), sharing S.
   * G1 is being taught, with an open check on A.
   */
  function twoGoals(app: LatiApp) {
    const mk = (name: string) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null });
    const [t1, a, s, t2] = [mk("T1"), mk("A"), mk("S"), mk("T2")];
    const more = (prefix: string, target: string) =>
      Array.from({ length: 8 }, (_, i) => {
        const c = mk(`${prefix}${i}`);
        app.repo.insertEdge(c.id, target, null);
        return c.id;
      });
    app.repo.insertEdge(a.id, t1.id, null);
    app.repo.insertEdge(s.id, t1.id, null);
    app.repo.insertEdge(s.id, t2.id, null);
    const f1 = more("F", t1.id);
    const f2 = more("H", t2.id);
    const goal = (title: string, target: string, parts: string[], stage: "teach" | "done") => {
      const chat = app.repo.insertChat("goal", title);
      const g = app.repo.insertGoal(chat.id, title);
      app.repo.setChatGoal(chat.id, g.id);
      app.repo.addGoalClaim(g.id, target, "target", 0, null);
      for (const p of parts) app.repo.addGoalClaim(g.id, p, "draft", 1, null);
      app.repo.updateGoal(g.id, { stage, startDate: nowIso() });
      return { chat, goal: g };
    };
    const g1 = goal("Learn T1", t1.id, [a.id, s.id, ...f1], "teach");
    const g2 = goal("Learn T2", t2.id, [s.id, ...f2], "done");
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 3, chatId: g1.chat.id, goalId: g1.goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.updateGoal(g1.goal.id, { currentClaimId: a.id });
    app.repo.insertMessage(g1.chat.id, "tutor", [{ type: "card", card: { id: "OPENA".padEnd(26, "0"), kind: "check", claimIds: [a.id], question: "Why does A hold?", choices: null, answer: null, verdict: null, feedback: null, modelSolution: "Because." } }]);
    return { t1, a, s, t2, g1, g2, f1Id: f1[0]! };
  }

  it("deletes an idea with its links and progress, closes the card on it, and teaching moves on", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { claimId: w.a.id });
    expect(plan).toMatchObject({ claimIds: [w.a.id], goals: [{ id: w.g1.goal.id, title: "Learn T1" }], blocked: null });
    provider.scripts.push(async () => "");
    await app.handle("graph.delete", { claimId: w.a.id, token: plan.token });
    await idle(app, w.g1.chat.id);
    expect(app.repo.claim(w.a.id)).toBeNull();
    expect(app.repo.evidenceFor([w.a.id]).get(w.a.id) ?? []).toEqual([]);
    expect(app.repo.allEdges().some((e) => e.premiseId === w.a.id)).toBe(false);
    expect(app.repo.goalClaims(w.g1.goal.id).map((r) => r.claimId)).not.toContain(w.a.id);
    expect(app.repo.goal(w.g1.goal.id)!.currentClaimId).not.toBe(w.a.id);
    expect(app.repo.findCard(w.g1.chat.id, "OPENA".padEnd(26, "0"))).toBeNull();
    // Teaching moved on by itself, to another idea.
    expect(provider.prompts[0]).toContain("Claim to teach now");
    expect(provider.prompts[0]).not.toContain(`[${w.a.id}]`);
  });

  it("won't delete an open goal's own target, or anything while the tutor works", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    expect((await app.handle("graph.planDelete", { claimId: w.t1.id })).blocked).toMatch(/what the goal “Learn T1” is for/);
    await expect(app.handle("graph.delete", { claimId: w.t1.id, token: "" })).rejects.toThrow(/Delete that goal instead/);
    // A finished goal's target can go.
    expect((await app.handle("graph.planDelete", { claimId: w.t2.id })).blocked).toBeNull();
    expect(planDelete(app.repo, { claimId: w.s.id }, (id) => id === w.g2.chat.id).plan.blocked).toMatch(/The tutor is working in “Learn T2”/);
  });

  it("deletes a topic: its goal chat and the ideas only it uses, keeping shared ones", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goal.id}` });
    // T1 and A are G1's alone; S is shared with G2 (drawn on G1's island, which brought it in first).
    expect(plan.claimIds).toHaveLength(10);
    expect(plan.claimIds).not.toContain(w.s.id);
    expect(plan.kept).toBe(1);
    expect(plan.chats).toEqual([{ id: w.g1.chat.id, title: "Learn T1", open: true }]);
    await app.handle("graph.delete", { topicId: `g:${w.g1.goal.id}`, token: plan.token });
    expect(app.repo.chat(w.g1.chat.id)).toBeNull();
    expect([w.t1.id, w.a.id].map((id) => app.repo.claim(id))).toEqual([null, null]);
    expect(app.repo.claim(w.s.id)).not.toBeNull();
    expect(app.repo.goalClaims(w.g2.goal.id)).toHaveLength(10);
  });

  it("lists an island's subtopic goals as in progress, and refuses a delete the dialog didn't show", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    // A small goal built mostly on G1's ideas joins its island as a subtopic.
    const sub = app.repo.insertChat("goal", "Polish T1");
    const g3 = app.repo.insertGoal(sub.id, "Polish T1");
    app.repo.setChatGoal(sub.id, g3.id);
    const p = app.repo.insertClaim({ name: "P", statement: "P holds here.", jobId: null });
    app.repo.insertEdge(w.a.id, p.id, null);
    app.repo.addGoalClaim(g3.id, p.id, "target", 0, null);
    app.repo.addGoalClaim(g3.id, w.a.id, "draft", 1, null);
    const before = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goal.id}` });
    expect(before.chats.map((c) => [c.title, c.open])).toEqual([["Learn T1", true], ["Polish T1", true]]);
    // Something else joins the island before Delete is pressed: refused, so nothing unseen goes.
    const late = app.repo.insertClaim({ name: "Q", statement: "Q holds here.", jobId: null });
    app.repo.insertEdge(late.id, p.id, null);
    app.repo.addGoalClaim(g3.id, late.id, "draft", 1, null);
    await expect(app.handle("graph.delete", { topicId: `g:${w.g1.goal.id}`, token: before.token })).rejects.toThrow(/changed since you looked/);
    expect(app.repo.chat(w.g1.chat.id)).not.toBeNull();
  });

  it("moves a shared idea to its other imported topic, so a deleted one leaves the map", async () => {
    const { app } = setup();
    const x = app.repo.insertClaim({ name: "X", statement: "X holds here.", jobId: null });
    const y = app.repo.insertClaim({ name: "Y", statement: "Y holds here.", jobId: null });
    app.repo.addSource(x.id, "lh_session", "s1", "First session", null);
    app.repo.addSource(y.id, "lh_session", "s1", "First session", null);
    await new Promise((r) => setTimeout(r, 5));
    app.repo.addSource(x.id, "lh_session", "s2", "Second session", null);
    const plan = await app.handle("graph.planDelete", { topicId: "s:First session" });
    expect([plan.claimIds, plan.kept]).toEqual([[y.id], 1]);
    await app.handle("graph.delete", { topicId: "s:First session", token: plan.token });
    const view = await app.handle("graph.get", { goalId: null });
    expect(view.topics.map((t) => t.id)).toEqual(["s:Second session"]);
    expect(view.nodes.find((n) => n.id === x.id)!.topicId).toBe("s:Second session");
    // Ideas no topic brought in sit on "Other ideas", which can go too.
    const loose = app.repo.insertClaim({ name: "Loose", statement: "Loose holds here.", jobId: null });
    const other = await app.handle("graph.planDelete", { topicId: "other" });
    expect(other.claimIds).toEqual([loose.id]);
  });

  it("moves teaching on when a deleted idea cuts the one being taught off its target", async () => {
    const { app, provider } = setup();
    // P → A → T1: deleting A leaves P on no path, so its open check and the step on it go.
    const w = twoGoals(app);
    const p = app.repo.insertClaim({ name: "P", statement: "P holds here.", jobId: null });
    app.repo.insertEdge(p.id, w.a.id, null);
    app.repo.addGoalClaim(w.g1.goal.id, p.id, "draft", 2, null);
    app.repo.removeCard(w.g1.chat.id, "OPENA".padEnd(26, "0"));
    app.repo.updateGoal(w.g1.goal.id, { currentClaimId: p.id });
    app.repo.insertMessage(w.g1.chat.id, "tutor", [{ type: "card", card: { id: "OPENP".padEnd(26, "0"), kind: "check", claimIds: [p.id], question: "Why does P hold?", choices: null, answer: null, verdict: null, feedback: null, modelSolution: "Because." } }]);
    // T1 and P lose their link to A; P only led to A, so it leaves G1's plan (it stays in the graph). An idea that
    // was already off every path in G1 isn't counted: this delete doesn't cut it off.
    const stray = app.repo.insertClaim({ name: "Stray", statement: "Stray holds here.", jobId: null });
    app.repo.addGoalClaim(w.g1.goal.id, stray.id, "draft", 1, null);
    const plan2 = await app.handle("graph.planDelete", { claimId: w.a.id });
    expect([plan2.dependents, plan2.orphans]).toEqual([2, 1]);
    provider.scripts.push(async () => "");
    await app.handle("graph.delete", { claimId: w.a.id, token: plan2.token });
    await idle(app, w.g1.chat.id);
    expect(app.repo.findCard(w.g1.chat.id, "OPENP".padEnd(26, "0"))).toBeNull();
    expect(app.repo.goalClaims(w.g1.goal.id).map((r) => r.claimId)).not.toContain(p.id);
    expect(app.repo.goalClaims(w.g1.goal.id).map((r) => r.claimId)).toContain(stray.id);
    expect(app.repo.claim(p.id)).not.toBeNull();
    expect(provider.prompts[0]).not.toContain(`[${p.id}]`);
  });

  it("drops an answer whose grading failed on a deleted idea, so Retry doesn't run it", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    app.repo.updateCard(w.g1.chat.id, "OPENA".padEnd(26, "0"), (c) => ({ ...c, answer: { text: "Because of B.", choice: null, confidence: 3, reasoning: "", dontKnow: false } }));
    const job = app.repo.insertJob(w.g1.chat.id, "teach", {}, { type: "answer", cardId: "OPENA".padEnd(26, "0") });
    app.repo.updateJob(job, { status: "failed", error: "boom" });
    expect(app.engine.resumable(w.g1.chat.id)?.kind).toBe("retry");
    const plan = await app.handle("graph.planDelete", { claimId: w.a.id });
    await app.handle("graph.delete", { claimId: w.a.id, token: plan.token });
    expect(app.repo.findCard(w.g1.chat.id, "OPENA".padEnd(26, "0"))).toBeNull();
    expect(app.engine.resumable(w.g1.chat.id)?.kind).not.toBe("retry");
  });

  it("gives a practice session the next problem when its open one's idea is deleted", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    for (const id of [w.s.id, w.t2.id]) {
      app.repo.insertEvidence({ claimId: id, type: "checked_correct", confidence: 4, chatId: w.g2.chat.id, goalId: w.g2.goal.id, cardKind: "check", written: true, note: null, jobId: null });
      app.repo.setSchedule(id, 0, nowIso());
    }
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s.id], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s.id, w.t2.id] });
    await idle(app, chatId);
    expect(lastCard(app, chatId).claimIds).toEqual([w.s.id]);
    provider.scripts.push(async () => "");
    const plan = await app.handle("graph.planDelete", { claimId: w.s.id });
    await app.handle("graph.delete", { claimId: w.s.id, token: plan.token });
    await idle(app, chatId);
    // The next problem was asked for (the scripted turn then skips it, so a follow-up may come too).
    expect(provider.prompts.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps past cards about a deleted idea as history, and leaves another step's Retry alone", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    // A was predicted (never graded) and checked earlier; now the open card is on S, whose step failed.
    app.repo.removeCard(w.g1.chat.id, "OPENA".padEnd(26, "0"));
    const past = (id: string, kind: "predict" | "check", verdict: "correct" | null) =>
      app.repo.insertMessage(w.g1.chat.id, "tutor", [{ type: "card", card: { id: id.padEnd(26, "0"), kind, claimIds: [w.a.id], question: "A?", choices: null, answer: { text: "A guess.", choice: null, confidence: 3, reasoning: "", dontKnow: false }, verdict, feedback: null, modelSolution: null } }]);
    past("PRED", "predict", null);
    past("CHK", "check", "correct");
    app.repo.insertMessage(w.g1.chat.id, "tutor", [{ type: "card", card: { id: "OPENS".padEnd(26, "0"), kind: "check", claimIds: [w.s.id], question: "Why does S hold?", choices: null, answer: { text: "Because.", choice: null, confidence: 3, reasoning: "", dontKnow: false }, verdict: null, feedback: null, modelSolution: null } }]);
    const job = app.repo.insertJob(w.g1.chat.id, "teach", {}, { type: "answer", cardId: "OPENS".padEnd(26, "0") });
    app.repo.updateJob(job, { status: "failed", error: "boom" });
    app.repo.updateGoal(w.g1.goal.id, { currentClaimId: w.s.id });
    const plan = await app.handle("graph.planDelete", { claimId: w.a.id });
    await app.handle("graph.delete", { claimId: w.a.id, token: plan.token });
    expect(app.repo.findCard(w.g1.chat.id, "PRED".padEnd(26, "0"))).not.toBeNull();
    expect(app.repo.findCard(w.g1.chat.id, "CHK".padEnd(26, "0"))).not.toBeNull();
    expect(app.engine.resumable(w.g1.chat.id)?.kind).toBe("retry");
  });

  it("refuses a delete whose links changed since the dialog, even with the same idea", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { claimId: w.f1Id });
    expect(plan.dependents).toBe(1);
    const extra = app.repo.insertClaim({ name: "Z", statement: "Z holds here.", jobId: null });
    app.repo.insertEdge(w.f1Id, extra.id, null);
    await expect(app.handle("graph.delete", { claimId: w.f1Id, token: plan.token })).rejects.toThrow(/changed since you looked/);
    // A new premise under it counts too.
    const again = await app.handle("graph.planDelete", { claimId: w.f1Id });
    const under = app.repo.insertClaim({ name: "U", statement: "U holds here.", jobId: null });
    app.repo.insertEdge(under.id, w.f1Id, null);
    await expect(app.handle("graph.delete", { claimId: w.f1Id, token: again.token })).rejects.toThrow(/changed since you looked/);
  });

  it("ends a practice session whose only idea was deleted, instead of asking for a problem", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.insertEvidence({ claimId: w.s.id, type: "checked_correct", confidence: 4, chatId: w.g2.chat.id, goalId: w.g2.goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.setSchedule(w.s.id, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s.id], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s.id] });
    await idle(app, chatId);
    const plan = await app.handle("graph.planDelete", { claimId: w.s.id });
    await app.handle("graph.delete", { claimId: w.s.id, token: plan.token });
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    // Over: said by the chat itself, not a new message.
    expect((await app.handle("chats.get", { chatId })).ended).toBe(true);
  });

  it("says a practice session is over when its last idea goes after the problem was graded", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.insertEvidence({ claimId: w.s.id, type: "checked_correct", confidence: 4, chatId: w.g2.chat.id, goalId: w.g2.goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.setSchedule(w.s.id, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s.id], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s.id] });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    app.repo.updateCard(chatId, card.id, (c) => ({ ...c, answer: { text: "S, because.", choice: null, confidence: 4, reasoning: "", dontKnow: false }, verdict: "correct" }));
    const plan = await app.handle("graph.planDelete", { claimId: w.s.id });
    await app.handle("graph.delete", { claimId: w.s.id, token: plan.token });
    const before = app.repo.messages(chatId).length;
    const view = await app.handle("chats.get", { chatId });
    expect([view.ended, view.resume]).toEqual([true, null]);
    // "Next problem" (if it were pressed) runs no tutor turn and adds nothing.
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    expect(app.repo.messages(chatId)).toHaveLength(before);
  });

  it("leaves older practice sessions alone: no notice, no tutor turn, same place in the sidebar", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.insertEvidence({ claimId: w.s.id, type: "checked_correct", confidence: 4, chatId: w.g2.chat.id, goalId: w.g2.goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.setSchedule(w.s.id, 0, nowIso());
    // Last week's session on S, with a problem still open.
    const old = app.repo.insertChat("practice", "Practice · S");
    app.repo.db.prepare("UPDATE chats SET focus = ?, created_at = ?, updated_at = ? WHERE id = ?").run(JSON.stringify([w.s.id]), "2026-11-20T10:00:00.000Z", "2026-11-20T10:00:00.000Z", old.id);
    app.repo.insertMessage(old.id, "tutor", [{ type: "card", card: { id: "OLDP".padEnd(26, "0"), kind: "problem", claimIds: [w.s.id], question: "Use S.", choices: null, answer: null, verdict: null, feedback: null, modelSolution: "S." } }]);
    app.repo.db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run("2026-11-20T10:00:00.000Z", old.id);
    const plan = await app.handle("graph.planDelete", { claimId: w.s.id });
    await app.handle("graph.delete", { claimId: w.s.id, token: plan.token });
    await idle(app, old.id);
    expect(app.repo.findCard(old.id, "OLDP".padEnd(26, "0"))).toBeNull();
    expect(provider.prompts).toHaveLength(0);
    expect(app.repo.messages(old.id).flatMap((m) => m.parts).some((p) => p.type === "notice")).toBe(false);
    expect(app.repo.chat(old.id)!.updatedAt).toBe("2026-11-20T10:00:00.000Z");
    expect((await app.handle("chats.get", { chatId: old.id })).ended).toBe(true);
  });

  it("doesn't call a session over when its idea is only not practicable right now", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    // "I know this" on S, practice it, then undo the tap: S isn't practicable, but it wasn't deleted.
    app.repo.insertEvidence({ claimId: w.s.id, type: "self_reported", confidence: null, chatId: w.g1.chat.id, goalId: w.g1.goal.id, note: "I know this", jobId: null });
    app.repo.setSchedule(w.s.id, 0, nowIso());
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "problem", question: "Use S on this new case.", claimIds: [w.s.id], modelSolution: "S applies because…" });
      return "";
    });
    const chatId = app.engine.createPractice({ claimIds: [w.s.id] });
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    app.repo.updateCard(chatId, card.id, (c) => ({ ...c, answer: { text: "S.", choice: null, confidence: 4, reasoning: "", dontKnow: false }, verdict: "correct" }));
    await app.handle("goals.planAction", { goalId: w.g1.goal.id, claimId: w.s.id, action: "unknow" });
    expect((await app.handle("chats.get", { chatId })).ended).toBe(false);
    app.engine.nextProblem(chatId);
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(1);
    const texts = app.repo.messages(chatId).flatMap((m) => m.parts).flatMap((p) => (p.type === "notice" ? [p.text] : []));
    expect(texts.some((t) => t.startsWith("Nothing here to practice right now"))).toBe(true);
    expect(texts.some((t) => t.includes("deleted"))).toBe(false);
  });

  it("names a renamed goal's island by its new name", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    await app.handle("chats.rename", { chatId: w.g1.chat.id, title: "My T1 goal" });
    const view = await app.handle("graph.get", { goalId: w.g1.goal.id });
    expect(view.topics.find((t) => t.id === `g:${w.g1.goal.id}`)!.name).toBe("My T1 goal");
    expect(view.goal!.title).toBe("My T1 goal");
    // The tutor still works from the request as typed.
    expect(app.repo.goal(w.g1.goal.id)!.title).toBe("Learn T1");
  });

  it("stops showing an idea as still to crack once a delete cuts it out of the goal that set it aside", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const p = app.repo.insertClaim({ name: "P", statement: "P holds here.", jobId: null });
    app.repo.insertEdge(p.id, w.a.id, null);
    app.repo.addGoalClaim(w.g1.goal.id, p.id, "draft", 2, null);
    app.repo.logGoalChange(w.g1.goal.id, p.id, "parked", null);
    const status = async () => (await app.handle("graph.claim", { claimId: p.id })).status;
    expect(await status()).toBe("parked");
    app.repo.removeCard(w.g1.chat.id, "OPENA".padEnd(26, "0"));
    app.repo.updateGoal(w.g1.goal.id, { currentClaimId: null });
    const plan = await app.handle("graph.planDelete", { claimId: w.a.id });
    expect(plan.orphanGoals).toEqual(["Learn T1"]);
    await app.handle("graph.delete", { claimId: w.a.id, token: plan.token });
    expect(await status()).toBe("unknown");
  });

  it("refuses a topic delete after a chat it names was renamed", async () => {
    const { app } = setup();
    const w = twoGoals(app);
    const plan = await app.handle("graph.planDelete", { topicId: `g:${w.g1.goal.id}` });
    await app.handle("chats.rename", { chatId: w.g1.chat.id, title: "Something else" });
    await expect(app.handle("graph.delete", { topicId: `g:${w.g1.goal.id}`, token: plan.token })).rejects.toThrow(/changed since you looked/);
  });

  it("deletes imported topics in either order without bringing one back", async () => {
    for (const first of ["s:Older", "s:Newer"]) {
      const { app } = setup();
      const [a, x, y] = ["A", "X", "Y"].map((name) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null }));
      app.repo.addSource(a!.id, "lh_session", "o", "Older", null);
      app.repo.addSource(x!.id, "lh_session", "o", "Older", null);
      await new Promise((r) => setTimeout(r, 5));
      app.repo.addSource(x!.id, "lh_session", "n", "Newer", null);
      app.repo.addSource(y!.id, "lh_session", "n", "Newer", null);
      const del = async (topicId: string) => {
        const plan = await app.handle("graph.planDelete", { topicId });
        await app.handle("graph.delete", { topicId, token: plan.token });
      };
      await del(first);
      expect((await app.handle("graph.get", { goalId: null })).topics.map((t) => t.id)).not.toContain(first);
      await del(first === "s:Older" ? "s:Newer" : "s:Older");
      expect((await app.handle("graph.get", { goalId: null })).topics.map((t) => t.id)).toEqual([]);
    }
  });

  it("moves teaching on when the idea being taught is deleted with no card waiting", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.removeCard(w.g1.chat.id, "OPENA".padEnd(26, "0"));
    provider.scripts.push(async () => "");
    const plan = await app.handle("graph.planDelete", { claimId: w.a.id });
    await app.handle("graph.delete", { claimId: w.a.id, token: plan.token });
    await idle(app, w.g1.chat.id);
    expect(provider.prompts[0]).toContain("Claim to teach now");
  });

  it("shuffles a question's choices, keeping every one", async () => {
    const { app, provider } = setup();
    const w = twoGoals(app);
    app.repo.removeCard(w.g1.chat.id, "OPENA".padEnd(26, "0"));
    const choices = ["First choice", "Second choice", "Third choice", "Fourth choice"];
    const orders = new Set<string>();
    for (let i = 0; i < 12; i++) {
      provider.scripts.push(async ({ call, say }) => {
        await say("A holds here because of how the parts fit together, step by step.");
        await call("ask", { kind: "check", question: "Which holds here?", choices, claimIds: [w.a.id], modelSolution: "First choice" });
        return "";
      });
      app.engine["enqueue"](w.g1.chat.id, { type: "continue" });
      await idle(app, w.g1.chat.id);
      const card = lastCard(app, w.g1.chat.id);
      expect(card.choices!.toSorted()).toEqual(choices.toSorted());
      orders.add(card.choices!.join("|"));
      app.repo.removeCard(w.g1.chat.id, card.id);
    }
    expect(orders.size).toBeGreaterThan(1);
  });
});



describe("tree goals: an outline, milestones one at a time, a final task", () => {
  /** A branch for the current milestone: these new ideas, each resting under the milestone (or as `edges` say). */
  const expand =
    (app: LatiApp, goalId: () => string, ideas: string[], edges?: [string, string][], extra: DraftTree["claims"] = []): Script =>
    async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId()) }, ...ideas.map((n) => ({ key: n, name: n, statement: `${n} holds in this branch.` })), ...extra],
        edges: edges ? edges.map(([premise, claim]) => ({ premise, claim })) : ideas.map((n) => ({ premise: n, claim: "m" })),
      });
      return "";
    };
  const rubric3 = (prefix: string) => [`${prefix}: the skill`, `${prefix}: first part`, `${prefix}: second part`];
  const allMet = (card: Card, met = true) => card.rubric!.map((r) => ({ id: r.id, met }));
  const parts = (app: LatiApp, chatId: string) => app.repo.messages(chatId).flatMap((m) => m.parts);

  it("checks the outline: no loops in the order (naming the existing one), at most 10 at first, a capstone only with two or more", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call, input, say }) => {
      expect(input.prompt).toContain("Write the outline with set_outline");
      await say("Notes the learner never sees.");
      const a = milestone("a", "Alpha", ["b"]);
      const b = milestone("b", "Beta", ["a"]);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [a, b] })).rejects.toThrow(/"Alpha" can't come after "Beta": "Beta" already comes after "Alpha"/);
      const eleven = Array.from({ length: 11 }, (_, i) => milestone(`m${i}`, `M${i}`));
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: eleven })).rejects.toThrow(/at most 10/);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: null, milestones: [milestone("a", "Alpha"), milestone("b", "Beta")] })).rejects.toThrow(/add a capstone/);
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha")] })).rejects.toThrow(/one milestone has no capstone/);
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")] });
      return "";
    });
    const chatId = app.engine.createGoal("Learn S, the whole of it");
    await idle(app, chatId);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect(goal.stage).toBe("draft");
    expect(goal.outline!.startedAt).toBeNull();
    const card = parts(app, chatId).find((p) => p.type === "outline");
    expect(card).toMatchObject({ type: "outline", revision: 1 });
    // Its prose before the outline never shows; nothing is in the knowledge graph yet.
    expect(parts(app, chatId).some((p) => p.type === "text" && p.text.includes("never sees"))).toBe(false);
    expect(app.repo.claimCount()).toBe(0);
  });

  it("shapes the outline from messages (a new revision and card), and answers when nothing changes", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("a", "Alpha"), milestone("b", "Beta", ["a"])]));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Their message: add gamma");
      expect(input.prompt).toContain("b: Beta");
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")] });
      return "";
    });
    app.engine.send(chatId, "add gamma");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outlineRevision).toBe(2);
    expect(parts(app, chatId).filter((p) => p.type === "outline").map((p) => (p as { revision: number }).revision)).toEqual([1, 2]);
    provider.scripts.push(async () => "Beta builds on Alpha, so it comes second.");
    app.engine.send(chatId, "why is beta second?");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outlineRevision).toBe(2);
    expect(parts(app, chatId).at(-1)).toMatchObject({ type: "text", text: "Beta builds on Alpha, so it comes second." });
    // An old card can't start the goal.
    expect(() => app.engine.startOutline(goalId, 1, ["a"])).toThrow(/outline changed/);
  });

  it("starts with the ticked milestones: targets of their own branches, a capstone, the order kept out of the graph", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineScript([milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma", ["b"])]));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    // Beta unticked: Gamma came after it, so it stops waiting on it.
    app.engine.startOutline(goalId, 1, ["a", "c"]);
    const goal = app.repo.goal(goalId)!;
    const outline = goal.outline!;
    expect(outline.startedAt).not.toBeNull();
    expect(outline.milestones.find((m) => m.key === "b")!.dropped).toBe(true);
    expect(outline.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    const rows = app.repo.goalClaims(goalId);
    const alpha = outline.milestones.find((m) => m.key === "a")!.claimId!;
    expect(rows.map((r) => r.role)).toEqual(["target", "target", "target"]);
    expect(rows.find((r) => r.claimId === alpha)).toMatchObject({ branch: alpha, owned: true, milestoneOrder: 0, canDo: "Use Alpha" });
    expect(goal.capstoneClaimId).not.toBeNull();
    // Order is never a link between ideas.
    expect(app.repo.allEdges(null)).toEqual([]);
    // The first milestone that can start begins: its branch is drafted first.
    expect(goal.currentMilestoneId).toBe(alpha);
    expect(goal.stage).toBe("draft");
    await idle(app, chatId);
    expect(expandPrompt).toContain("The milestone to build now");
    expect(expandPrompt).toContain(`existingId: "${alpha}"`);
    expect(expandPrompt).toContain("Gamma (Use Gamma)");
    // A milestone and the final task are reached in writing, never by "I know this".
    await expect(app.handle("goals.planAction", { goalId, claimId: alpha, action: "know" })).rejects.toThrow(/reached in writing/);
    expect(() => app.repo.updateGoal(goalId, { stage: "measure" })).toThrow(/tree goal can't be set/);
  });

  it("keeps a branch to its own milestone: reused ideas only as premises, at most 25 new ones, rows tagged with the branch", async () => {
    const { app, provider } = setup();
    const outside = app.repo.insertClaim({ name: "Outside", statement: "An idea from elsewhere in the graph.", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      const m = current(app, goalId);
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: m }, { key: "o", existingId: outside.id }, { key: "n", name: "New", statement: "A new idea here." }], edges: [{ premise: "n", claim: "o" }, { premise: "o", claim: "m" }] }),
      ).rejects.toThrow(/only be premises/);
      const many = Array.from({ length: 26 }, (_, i) => ({ key: `i${i}`, name: `I${i}`, statement: `Idea ${i} holds.` }));
      await expect(call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: m }, ...many], edges: many.map((c) => ({ premise: c.key, claim: "m" })) })).rejects.toThrow(/At most 25 new ideas/);
      await expect(call("add_draft_tree", { targets: ["n"], claims: [{ key: "m", existingId: m }, { key: "n", name: "New", statement: "A new idea here." }], edges: [] })).rejects.toThrow(/only target/);
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: m }, { key: "o", existingId: outside.id }, { key: "n", name: "New", statement: "A new idea here." }],
        edges: [{ premise: "o", claim: "n" }, { premise: "n", claim: "m" }],
      });
      return "";
    }, async () => "");
    goalId = (await treeGoal(app, provider, "Learn S")).goalId;
    await idle(app, app.repo.goal(goalId)!.chatId);
    const m = current(app, goalId);
    const rows = app.repo.goalClaims(goalId);
    const idNew = rows.find((r) => r.role === "draft" && r.claimId !== outside.id)!.claimId;
    expect(rows.find((r) => r.claimId === idNew)).toMatchObject({ branch: m, owned: true, depth: 1 });
    expect(rows.find((r) => r.claimId === outside.id)).toMatchObject({ branch: m, owned: false, depth: 2 });
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === m)!.expanded).toBe(true);
    expect(app.repo.goal(goalId)!.stage).toBe("measure");
  });

  it("reaches a milestone by a written probe that meets every criterion (whatever the confidence), then pauses with nothing started", async () => {
    const { app, provider } = setup();
    let goalId = "";
    const chat = () => app.repo.goal(goalId)!.chatId;
    // The branch: one idea under the milestone, which the learner places by a click; then the milestone's probe.
    provider.scripts.push(expand(app, () => goalId, ["Part"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [ids2(app, chat()).Part!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"])])).goalId;
    await idle(app, chat());
    const click = lastCard(app, chat());
    expect(click.targetId).toBe(current(app, goalId));
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: click.id, verdict: "correct" });
      expect(res).toContain("criteria the answer must meet");
      const m = current(app, goalId);
      await expect(call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [m], modelSolution: "x" })).rejects.toThrow(/exactly 3 criteria/);
      await call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [m], modelSolution: "x", rubric: rubric3("Alpha") });
      return "";
    });
    app.engine.answerCard(chat(), click.id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chat());
    const probe = lastCard(app, chat());
    expect(probe.rubric!.map((r) => r.id)).toEqual(["c1", "c2", "c3"]);
    expect(probe.rubric!.every((r) => r.met === null)).toBe(true);
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("c2: Alpha: first part");
      await expect(call("grade", { cardId: probe.id, verdict: "correct" })).rejects.toThrow(/rubric: one \{ id, met \}/);
      await expect(call("grade", { cardId: probe.id, rubric: [{ id: "c1", met: true }] })).rejects.toThrow(/exactly one result per criterion/);
      await call("grade", { cardId: probe.id, rubric: allMet(probe) });
      return "";
    });
    // Unsure, but every criterion met in writing: it counts.
    app.engine.answerCard(chat(), probe.id, answer(2, "A full answer, written out."));
    await idle(app, chat());
    const goal = app.repo.goal(goalId)!;
    const alpha = goal.outline!.milestones[0]!.claimId!;
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === alpha)!.reachedAt).not.toBeNull();
    expect(goal.stage).toBe("paused");
    expect(goal.currentMilestoneId).toBeNull();
    expect(lastCard(app, chat()).verdict).toBe("correct");
    expect(parts(app, chat()).at(-1)).toEqual({ type: "milestone", event: "reached", key: "a" });
    // Nothing starts on its own, and there's no Continue.
    expect(app.engine.queued(chat())).toBe(0);
    expect(app.engine.resumable(chat())).toBeNull();
    // A later miss elsewhere doesn't un-reach it.
    app.repo.insertEvidence({ claimId: alpha, type: "missed", confidence: 5, chatId: null, goalId: null, cardKind: "problem", note: null, jobId: null });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "a")!.state).toBe("reached");
    // Beta can start now; the final task waits for it.
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("ready");
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("locked");
    await expect(app.handle("goals.startCapstone", { goalId })).rejects.toThrow(/every milestone is reached/);
  });

  /** Mark milestones reached (their branch drafted, measured, reached in writing), as if done earlier. */
  const reach = (app: LatiApp, goalId: string, ...keys: string[]) => {
    const outline = app.repo.goal(goalId)!.outline!;
    const at = nowIso();
    for (const k of keys) app.repo.setMilestone(goalId, outline.milestones.find((m) => m.key === k)!.claimId!, { expanded: true, measuredAt: at, reachedAt: at });
  };
  const claimOf = (app: LatiApp, goalId: string, key: string) => app.repo.goal(goalId)!.outline!.milestones.find((m) => m.key === key)!.claimId!;
  /** A missed check, as asked while the current milestone was being learned. */
  const wrong = (app: LatiApp, goalId: string, claimId: string) =>
    app.repo.insertEvidence({ claimId, type: "checked_wrong", confidence: 5, chatId: app.repo.goal(goalId)!.chatId, goalId, cardKind: "check", written: true, targetId: app.repo.goal(goalId)!.currentMilestoneId, note: null, jobId: null });

  describe("the learner changes the path", () => {
    /** Alpha under way, its first question open; Beta comes after it, Gamma after Beta. */
    const learning = async () => {
      const { app, provider } = setup();
      let goalId = "";
      provider.scripts.push(expand(app, () => goalId, ["Part"]), async ({ call }) => {
        await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [ids2(app, app.repo.goal(goalId)!.chatId).Part!], modelSolution: "This" });
        return "";
      });
      const made = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma", ["b"])]);
      goalId = made.goalId;
      await idle(app, made.chatId);
      return { app, provider, ...made };
    };

    it("drops the milestone they don't want when they say so in chat: its question closes and the next one starts", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const alpha = current(app, goalId);
      expect(app.engine.openCardId(chatId)).not.toBeNull();
      provider.scripts.push(
        async ({ call, input }) => {
          expect(input.prompt).toContain("- a: Alpha [learning now]");
          expect(input.prompt).toContain("Don't argue for the milestone");
          await expect(call("change_plan", {})).rejects.toThrow(/Say what to change/);
          await expect(call("change_plan", { drop: ["nope"] })).rejects.toThrow(/Not on the plan: nope/);
          await expect(call("change_plan", { drop: ["a", "b", "c"] })).rejects.toThrow(/drop every milestone/);
          expect(await call("change_plan", { drop: ["a"] })).toContain("Beta starts as soon as your turn ends");
          await expect(call("change_plan", { drop: ["b"] })).rejects.toThrow(/already changed/);
          return "Alpha is off the plan; Beta is next.";
        },
        async ({ input }) => {
          expect(input.prompt).toContain("The milestone to build now");
          expect(input.prompt).toContain("they said: skip alpha, I just want the content");
          await expand(app, () => goalId, ["BetaPart"])({ input, call: async (n: string, a: unknown) => (await input.tools.find((t) => t.name === n)!.handler(a)).text } as never);
          return "";
        },
        async () => "",
      );
      app.engine.send(chatId, "skip alpha, I just want the content");
      await idle(app, chatId);
      const goal = app.repo.goal(goalId)!;
      expect(goal.outline!.milestones.map((m) => [m.key, m.dropped ?? false, m.after])).toEqual([["a", true, []], ["b", false, []], ["c", false, ["b"]]]);
      expect(goal.currentMilestoneId).toBe(claimOf(app, goalId, "b"));
      expect(app.repo.parkedSet(goalId, null).has(alpha)).toBe(true);
      expect(app.repo.evidence(alpha, null)).toEqual([]);
      expect(parts(app, chatId).some((p) => p.type === "card" && p.card.question === "Which?")).toBe(false);
      expect(parts(app, chatId)).toContainEqual({ type: "notice", tone: "info", text: "Dropped from the plan: Alpha. Next: Beta.", action: "show-plan" });
    });

    it("goes to the milestone they name even if it comes after others, keeping the one they leave", async () => {
      const { app, provider, goalId, chatId } = await learning();
      provider.scripts.push(async ({ call }) => {
        await expect(call("change_plan", { start: "a" })).rejects.toThrow(/already learning Alpha/);
        await call("change_plan", { start: "c" });
        return "Gamma now.";
      }, expand(app, () => goalId, ["GammaPart"]), async () => "");
      app.engine.send(chatId, "take me to gamma");
      await idle(app, chatId);
      const goal = app.repo.goal(goalId)!;
      expect(goal.currentMilestoneId).toBe(claimOf(app, goalId, "c"));
      expect(goal.outline!.milestones.map((m) => [m.dropped ?? false, m.after])).toEqual([[false, []], [false, ["a"]], [false, []]]);
    });

    it("takes a request written in a card as a request: no grade, no evidence, and the path changes", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const card = lastCard(app, chatId);
      const part = ids2(app, chatId).Part!;
      provider.scripts.push(async ({ call, input }) => {
        expect(input.prompt).toContain("don't grade it: call change_plan instead");
        await call("change_plan", { drop: ["a"] });
        await expect(call("grade", { cardId: card.id, verdict: "wrong" })).rejects.toThrow(/plan just changed/);
        await expect(call("ask", { kind: "measure", question: "Another?", choices: ["This", "That", "Neither"], claimIds: [part], modelSolution: "This" })).rejects.toThrow(/plan just changed/);
        return "Alpha is off the plan.";
      }, expand(app, () => goalId, ["BetaPart"]), async () => "");
      app.engine.answerCard(chatId, card.id, { ...answer(5), choice: "That", text: "", reasoning: "I don't want to learn how to learn" });
      await idle(app, chatId);
      expect(app.repo.evidence(part, null)).toEqual([]);
      expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBeNull();
      expect(app.repo.goal(goalId)!.currentMilestoneId).toBe(claimOf(app, goalId, "b"));
      expect(app.repo.goal(goalId)!.outline!.brief).toContain("I don't want to learn how to learn");
    });

    it("keeps the question open when the change is elsewhere, and works in what they add in its own step", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const open = app.engine.openCardId(chatId);
      provider.scripts.push(
        async ({ call }) => {
          await call("change_plan", { drop: ["b"], add: "something on delta" });
          return "Beta is off; Delta is being added.";
        },
        async ({ call, input }) => {
          expect(input.prompt).toContain("The learner wants to add: something on delta");
          await call("set_outline", { subject: "The subject", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), milestone("d", "Delta")] });
          return "";
        },
      );
      app.engine.send(chatId, "drop beta and add something on delta");
      await idle(app, chatId);
      expect(app.engine.openCardId(chatId)).toBe(open);
      expect(app.repo.goal(goalId)!.outline!.milestones.map((m) => [m.key, m.dropped ?? false])).toEqual([["a", false], ["b", true], ["c", false], ["d", false]]);
    });

    it("changes nothing when the step fails, and offers the tool only where the learner's words can ask for it", async () => {
      const { app, provider, goalId, chatId } = await learning();
      const open = app.engine.openCardId(chatId);
      provider.scripts.push(async ({ call }) => {
        await call("change_plan", { drop: ["a"] });
        throw new Error("the API went away");
      });
      app.engine.send(chatId, "skip alpha");
      await idle(app, chatId);
      expect(app.repo.goal(goalId)!.outline!.milestones[0]!.dropped ?? false).toBe(false);
      expect(app.engine.openCardId(chatId)).toBe(open);
      // A plain pick is an answer: nothing to change the plan by.
      provider.scripts.push(async ({ input, call }) => {
        expect(input.tools.map((t) => t.name)).not.toContain("change_plan");
        await call("grade", { cardId: open, verdict: "correct" });
        await call("ask", { kind: "probe", question: "Use Alpha.", claimIds: [current(app, goalId)], modelSolution: "x", rubric: rubric3("Alpha") });
        return "";
      });
      app.engine.answerCard(chatId, open!, { ...answer(5), choice: "This", text: "", reasoning: "" });
      await idle(app, chatId);
      const free = app.engine.createFree();
      provider.scripts.push(async ({ input }) => {
        expect(input.tools.map((t) => t.name)).not.toContain("change_plan");
        return "Hello.";
      });
      app.engine.send(free, "hi");
      await idle(app, free);
      expect(outcome(app, free).status.status).toBe("done");
    });
  });

  it("marks a milestone stuck when it runs out of attempts, and Try again starts a fresh budget (and brings back what its branch set aside)", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["Q"]));
    goalId = (await treeGoal(app, provider, "Learn S")).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const m = current(app, goalId);
    const q = ids2(app, chatId).Q!;
    app.engine.skipMeasure(goalId);
    await idle(app, chatId);
    // As if earlier: three missed checks, two premises already proposed (held), and Q set aside.
    for (let i = 0; i < 3; i++) wrong(app, goalId, m);
    for (const n of ["P1", "P2"]) {
      const p = app.repo.insertClaim({ name: n, statement: `${n} holds.`, jobId: null });
      app.repo.insertEdge(p.id, m, null);
      app.repo.addGoalClaim(goalId, p.id, "remediation", 1, null, m);
      app.repo.setBranch(goalId, p.id, m, true);
      app.repo.insertEvidence({ claimId: p.id, type: "checked_correct", confidence: 5, chatId, goalId, cardKind: "check", written: true, note: null, jobId: null });
    }
    app.repo.logGoalChange(goalId, q, "parked", null);
    app.repo.updateGoal(goalId, { checkDue: m });
    const check: Script = async ({ call }) => {
      await call("ask", { kind: "check", question: "Use it now.", claimIds: [m], rubric: rubric3("Main") });
      return "";
    };
    provider.scripts.push(check);
    app.engine["enqueue"](chatId, { type: "continue" });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId), false) });
      expect(res).toContain("pauses here");
      await expect(call("ask", { kind: "check", question: "Again?", claimIds: [m], rubric: rubric3("Main") })).rejects.toThrow(/pauses here/);
      return "It pauses here for now.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "My attempt."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === m)!.stuck).toBe(true);
    expect(app.repo.goal(goalId)!.stage).toBe("paused");
    expect(app.repo.parkedSet(goalId, null).has(m)).toBe(false);
    expect(parts(app, chatId).at(-1)).toEqual({ type: "milestone", event: "stuck", key: "main" });
    expect(app.engine.resumable(chatId)).toBeNull();
    await expect(app.handle("goals.milestone", { goalId, key: "main", action: "start" })).rejects.toThrow(/stuck/);

    // Try again: a fresh budget of checks, and Q comes back (so it's taught first).
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain(`[${q}] Q`);
      await say("Here is Q, built up step by step from what you already hold.");
      await call("ask", { kind: "check", question: "Use Q here.", claimIds: [q] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "main", action: "retry" });
    await idle(app, chatId);
    const row = app.repo.goalClaims(goalId).find((r) => r.claimId === m)!;
    expect(row.stuck).toBe(false);
    expect(app.repo.checkAttempts(goalId, m, row.attemptFrom)).toBe(0);
    expect(app.repo.parkedSet(goalId, null).has(q)).toBe(false);
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
  });

  it("teaches another branch's unknown idea in place, and a miss there it can't recover marks this milestone stuck, setting nothing aside", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["X"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const x = ids2(app, chatId).X!;
    // Alpha's questions skipped; on to Beta, whose branch rests on Alpha's X.
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", existingId: x }], edges: [{ premise: "x", claim: "m" }] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    const b = current(app, goalId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === x)!.branch).toBe(claimOf(app, goalId, "a"));
    // While Beta measures, its branch's statements are hidden; X shows as Alpha's.
    const measuring = app.goal(goalId)!.tree!.branches.b!;
    expect(measuring.find((i) => i.id === x)).toMatchObject({ from: "a", statement: "" });
    expect(measuring.find((i) => i.id === b)!.statement).not.toBe("");
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) wrong(app, goalId, x);
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain(`[${x}] X`);
      await say("Here is X, built up from what you hold, one step at a time.");
      await call("ask", { kind: "check", question: "Use X here.", claimIds: [x] });
      return "";
    });
    app.engine["enqueue"](chatId, { type: "continue" });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("pauses here");
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "No."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === b)!.stuck).toBe(true);
    // X is untouched in its own branch.
    expect(app.repo.parkedSet(goalId, null).has(x)).toBe(false);
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("stuck");
  });

  it("switches only once the open question is answered or skipped, drops what isn't reached (what came after stops waiting), and keeps reached ones", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["P"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [ids2(app, app.repo.goal(goalId)!.chatId).P!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["b"])])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(app.goal(goalId)!.measure).toEqual({ asked: 1, more: 0 });
    await expect(app.handle("goals.milestone", { goalId, key: "b", action: "start" })).rejects.toThrow(/open question/);
    await expect(app.handle("goals.milestone", { goalId, key: "c", action: "start" })).rejects.toThrow(/comes after others/);
    // Drop Beta: Gamma stops waiting on it; only Beta's own claim is set aside.
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    const outline = app.repo.goal(goalId)!.outline!;
    expect(outline.milestones.find((m) => m.key === "b")!.dropped).toBe(true);
    expect(outline.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    expect([...app.repo.parkedSet(goalId, null)]).toEqual([claimOf(app, goalId, "b")]);
    // Drop the current one: its open card goes, and the goal pauses.
    await app.handle("goals.milestone", { goalId, key: "a", action: "drop" });
    expect(app.engine.openCardId(chatId)).toBeNull();
    expect(app.repo.goal(goalId)!.stage).toBe("paused");
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "c", action: "start" });
    expect(app.repo.goal(goalId)!.currentMilestoneId).toBe(claimOf(app, goalId, "c"));
    app.engine.cancel(chatId);
    await idle(app, chatId);
    reach(app, goalId, "c");
    await expect(app.handle("goals.milestone", { goalId, key: "c", action: "drop" })).rejects.toThrow(/reached milestone stays/);
  });

  it("opens the final task when every kept milestone is reached: its criteria narrow to what's still missing, and it closes the goal in writing", async () => {
    const { app, provider, dir } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("open");
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("The final task");
      expect(input.prompt).toContain("- Use Alpha");
      await expect(call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap] })).rejects.toThrow(/tradeoff/);
      await call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap], tradeoff: "Keep Alpha while adding Beta" });
      return "";
    });
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    const first = lastCard(app, chatId);
    expect(first.rubric!.map((r) => r.id)).toEqual(["m:a", "m:b", "tradeoff"]);
    // A milestone can't be dropped while the final task is open.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: first.id, rubric: [{ id: "m:a", met: true }, { id: "m:b", met: false }, { id: "tradeoff", met: true }] });
      expect(res).toContain("Still missing: Use Beta");
      expect(res).not.toContain("Use Alpha");
      // The repair ends with no card: a fresh task comes in its own step.
      await expect(call("ask", { kind: "check", question: "Too soon.", claimIds: [cap] })).rejects.toThrow(/its own step|Teach before/);
      // Nor can a prediction stand in for the repair.
      await expect(call("ask", { kind: "predict", question: "Guess?", claimIds: [cap] })).rejects.toThrow(/This is a repair.*end your turn with no card/);
      await say("Beta was missing: here is how it fits with what you built, step by step.");
      return "";
    }, async ({ call, input }) => {
      // The fresh task: only what's missing, plus the tradeoff.
      expect(input.prompt).toContain("- Use Beta");
      expect(input.prompt).not.toContain("- Use Alpha");
      await call("ask", { kind: "check", question: "Another piece of work.", claimIds: [cap] });
      return "";
    });
    app.engine.answerCard(chatId, first.id, answer(4, "My whole piece of work."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.capstoneRubric!.map((r) => r.met)).toEqual([true, false, true]);
    const second = lastCard(app, chatId);
    expect(second.id).not.toBe(first.id);
    expect(second.rubric!.map((r) => r.id)).toEqual(["m:b", "tradeoff"]);
    expect(app.goal(goalId)!.tree!.capstone!.misses).toBe(1);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: second.id, rubric: allMet(second) });
      expect(res).toContain("goal is reached");
      return "That's the whole of it.";
    });
    app.engine.answerCard(chatId, second.id, answer(3, "This time with Beta."));
    await idle(app, chatId);
    const goal = app.repo.goal(goalId)!;
    expect(goal.stage).toBe("done");
    expect(goal.closedReason).toBe("reached");
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === cap)!.reachedAt).not.toBeNull();
    const result = app.goal(goalId)!.outcome!.tree!;
    expect(result.capstone).toMatchObject({ passed: true });
    expect(result.milestones.map((m) => m.reachedAt !== null)).toEqual([true, true]);
    // A tree goal is never reopened at launch.
    const again = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    again.start();
    expect(again.repo.goal(goalId)!.stage).toBe("done");
  });

  it("closes the final task again when a milestone is added, keeping what was met; wraps up and keeps going", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Build it.", claimIds: [cap], tradeoff: "Alpha against Beta" });
      return "";
    });
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    await expect(app.handle("goals.milestone", { goalId, key: "a", action: "drop" })).rejects.toThrow(/reached milestone|final task/);
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("The learner wants to add: gamma too");
      await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha")] })).rejects.toThrow(/Keep every milestone/);
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["a"])] });
      return "";
    });
    await app.handle("goals.addMilestones", { goalId, text: "gamma too" });
    await idle(app, chatId);
    const goal = app.repo.goal(goalId)!;
    expect(goal.currentMilestoneId).toBeNull();
    expect(app.engine.openCardId(chatId)).toBeNull();
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("locked");
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")).toMatchObject({ state: "ready", after: ["a"] });
    expect(goal.capstoneRubric).not.toBeNull();
    await expect(app.handle("goals.startCapstone", { goalId })).rejects.toThrow(/every milestone/);

    await app.handle("goals.wrapUp", { goalId });
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "done", closedReason: "wrapped" });
    expect(parts(app, chatId).at(-1)).toMatchObject({ type: "notice", text: "Wrapped up here: 2 of 3 milestones reached." });
    expect(app.goal(goalId)!.outcome!.tree!.closedReason).toBe("wrapped");
    await app.handle("goals.keepGoing", { goalId });
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "paused", closedReason: null, closedAt: null });
  });

  it("reaches a milestone only in writing here: an \"I know this\" elsewhere on the same claim doesn't, and a branch never rests on another milestone", async () => {
    const { app, provider } = setup();
    // The learner said "I know this" on the same idea in another goal: a milestone that reuses it still has to be shown.
    const same = app.repo.insertClaim({ name: "Alpha", statement: "Alpha holds as stated.", jobId: null });
    app.repo.insertEvidence({ claimId: same.id, type: "self_reported", confidence: null, chatId: null, goalId: null, note: "I know this", jobId: null });
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      const beta = claimOf(app, goalId, "b");
      await expect(
        call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "b", existingId: beta }], edges: [{ premise: "b", claim: "m" }] }),
      ).rejects.toThrow(/another milestone/);
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "p", name: "P", statement: "P holds here." }], edges: [{ premise: "p", claim: "m" }] });
      return "";
    }, async () => "");
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(current(app, goalId)).toBe(same.id);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.owned).toBe(false);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    // Skipping finds nothing reached: it teaches.
    expect(app.repo.goal(goalId)!.stage).toBe("teach");
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.reachedAt).toBeNull();
    // Even a milestone reusing a claim gets new premises from this goal (it's its own branch's root), not set aside.
    app.repo.insertEvidence({ claimId: ids2(app, chatId).P!, type: "checked_correct", confidence: 5, chatId, goalId, cardKind: "check", written: true, note: null, jobId: null });
    for (let i = 0; i < 3; i++) wrong(app, goalId, same.id);
    app.repo.updateGoal(goalId, { checkDue: same.id });
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "check", question: "Use Alpha now.", claimIds: [same.id], rubric: rubric3("Alpha") });
      return "";
    });
    app.engine["enqueue"](chatId, { type: "continue" });
    await idle(app, chatId);
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId), false) });
      expect(res).toContain("propose_premise");
      await call("propose_premise", { claimId: same.id, name: "Under", statement: "What Alpha rests on holds." });
      await say("Underneath Alpha there is one more idea; here it is, built up step by step.");
      return "";
    }, askCheck(() => ({ question: "Does the part under it hold?", claimIds: [ids2(app, chatId).Under!] })));
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "An attempt."));
    await idle(app, chatId);
    expect(app.repo.parkedSet(goalId, null).has(same.id)).toBe(false);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === same.id)!.reachedAt).toBeNull();
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === ids2(app, chatId).Under)).toMatchObject({ branch: same.id, owned: true });
  });

  it("tests the final task's tradeoff again each time: met before doesn't carry over", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a", "b");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    const cap = app.repo.goal(goalId)!.capstoneClaimId!;
    const task = (tradeoff?: string): Script => async ({ call }) => {
      await call("ask", { kind: "check", question: "Build the whole thing.", claimIds: [cap], ...(tradeoff ? { tradeoff } : {}) });
      return "";
    };
    const repair: Script = async ({ say }) => {
      await say("Here is what was missing, repaired step by step from your answer.");
      return "";
    };
    provider.scripts.push(task("Alpha against Beta"));
    await app.handle("goals.startCapstone", { goalId });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, rubric: [{ id: "m:a", met: true }, { id: "m:b", met: false }, { id: "tradeoff", met: true }] });
      return "";
    }, repair, task());
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "First try."));
    await idle(app, chatId);
    // Beta now, but the tradeoff missed this time: not reached.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, rubric: [{ id: "m:b", met: true }, { id: "tradeoff", met: false }] });
      expect(res).toContain("Still missing: Alpha against Beta");
      return "";
    }, repair, task());
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "Second try."));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).not.toBe("done");
    expect(app.repo.goal(goalId)!.capstoneRubric!.find((r) => r.id === "tradeoff")!.met).toBe(false);
    expect(lastCard(app, chatId).rubric!.map((r) => r.id)).toEqual(["tradeoff"]);
  });

  it("adds milestones from every request (each against the outline as it then stands) and brings a dropped one back by its key", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")]);
    reach(app, goalId, "a");
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    provider.scripts.push(
      async ({ call, input }) => {
        expect(input.prompt).toContain("b: Beta [dropped");
        await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma")] });
        return "";
      },
      async ({ call, input }) => {
        // The second request sees the first one's addition.
        expect(input.prompt).toContain("c: Gamma");
        await expect(call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), { ...milestone("d", "Delta"), statement: "Alpha holds as stated." }] })).rejects.toThrow(/say the same thing/);
        await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma"), milestone("b", "Beta")] });
        return "";
      },
    );
    await app.handle("goals.addMilestones", { goalId, text: "gamma" });
    await app.handle("goals.addMilestones", { goalId, text: "beta again" });
    await idle(app, chatId);
    const ms = app.goal(goalId)!.tree!.milestones;
    expect(ms.map((m) => `${m.key}:${m.state}`)).toEqual(["a:reached", "b:ready", "c:ready"]);
    expect(app.repo.parkedSet(goalId, null).has(claimOf(app, goalId, "b"))).toBe(false);
    expect(app.repo.listChats().find((c) => c.id === chatId)!.milestones).toEqual({ reached: 1, kept: 3, states: ["reached", "open", "open"] });
  });

  it("won't switch or try again past an open question, and a stuck mark goes with a grade the learner overruled", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["X"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const x = ids2(app, chatId).X!;
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "x", existingId: x }], edges: [{ premise: "x", claim: "m" }] });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    for (let i = 0; i < 2; i++) wrong(app, goalId, x);
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is X, built up from what you hold, one step at a time.");
      await call("ask", { kind: "check", question: "Use X here.", claimIds: [x] });
      return "";
    });
    app.engine["enqueue"](chatId, { type: "continue" });
    await idle(app, chatId);
    // Alpha was stuck earlier: Try again can't jump past Beta's open question.
    app.repo.setMilestone(goalId, claimOf(app, goalId, "a"), { stuck: true });
    await expect(app.handle("goals.milestone", { goalId, key: "a", action: "retry" })).rejects.toThrow(/open question/);
    // A stuck milestone waiting on another can't be tried again until that one is reached.
    app.repo.setMilestone(goalId, claimOf(app, goalId, "b"), { stuck: true });
    const outline = app.repo.goal(goalId)!.outline!;
    app.repo.updateGoal(goalId, { outline: { ...outline, milestones: outline.milestones.map((m) => (m.key === "b" ? { ...m, after: ["a"] } : m)) } });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "b")!.state).toBe("waiting");
    await expect(app.handle("goals.milestone", { goalId, key: "b", action: "retry" })).rejects.toThrow(/comes after others/);
    app.repo.setMilestone(goalId, claimOf(app, goalId, "b"), { stuck: false });
    app.repo.updateGoal(goalId, { outline });
    // The last miss on X would make Beta stuck, but the learner says "I know this" on X while it's graded: their word wins.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("pauses here");
      await app.handle("goals.planAction", { goalId, claimId: x, action: "know" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "No."));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === current(app, goalId))!.stuck).toBe(false);
  });

  it("keeps each milestone to itself: graph links from milestones aren't premises, clicks count only where they were asked, hidden statements stay hidden in every branch", async () => {
    const { app, provider } = setup();
    let goalId = "";
    // Alpha's branch: P under it.
    provider.scripts.push(expand(app, () => goalId, ["P"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const p = ids2(app, chatId).P!;
    const alpha = claimOf(app, goalId, "a");
    const beta = claimOf(app, goalId, "b");
    // The map already links Beta under Alpha (from elsewhere): order only, never a premise here.
    app.repo.insertEdge(beta, alpha, null);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    // Beta borrows P; a right click on P in Beta's questions places it for Beta only.
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["m"], claims: [{ key: "m", existingId: current(app, goalId) }, { key: "p", existingId: p }], edges: [{ premise: "p", claim: "m" }] });
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [p], modelSolution: "This" });
      return "";
    });
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    await idle(app, chatId);
    // While Beta measures, P's statement is hidden in Alpha's branch too.
    const tree = app.goal(goalId)!.tree!;
    expect(tree.branches.a!.find((i) => i.id === p)!.statement).toBe("");
    expect(tree.branches.b!.find((i) => i.id === p)!.statement).toBe("");
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "Use Beta here.", claimIds: [beta], modelSolution: "x", rubric: rubric3("Beta") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chatId);
    const ofA = deriveGoal(app.repo, goalId, null, undefined, { milestoneId: alpha })!;
    const ofB = deriveGoal(app.repo, goalId, null, undefined, { milestoneId: beta })!;
    expect(ofA.ids).not.toContain(beta);
    expect(ofA.states.find((s) => s.claimId === p)!.placed).toBe(false);
    expect(ofB.states.find((s) => s.claimId === p)!.placed).toBe(true);
    expect(app.goal(goalId)!.tree!.branches.a!.find((i) => i.id === p)!.state).toBe("ready");
  });

  it("lets a written pass reach a milestone the learner had said they knew elsewhere, and refuses plan changes while measuring or once closed", async () => {
    const { app, provider } = setup();
    const same = app.repo.insertClaim({ name: "Alpha", statement: "Alpha holds as stated.", jobId: null });
    app.repo.insertEvidence({ claimId: same.id, type: "self_reported", confidence: null, chatId: null, goalId: null, note: "I know this", jobId: null });
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["P"]), async ({ call }) => {
      await call("ask", { kind: "measure", question: "Which?", choices: ["This", "That", "Neither"], claimIds: [ids2(app, app.repo.goal(goalId)!.chatId).P!], modelSolution: "This" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha")])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    expect(current(app, goalId)).toBe(same.id);
    await expect(app.handle("goals.planAction", { goalId, claimId: ids2(app, chatId).P!, action: "know" })).rejects.toThrow(/Finish or skip the questions/);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "Use Alpha here.", claimIds: [same.id], modelSolution: "x", rubric: rubric3("Alpha") });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(5), choice: "This", text: "" });
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, rubric: allMet(lastCard(app, chatId)) });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(4, "Written out in full."));
    await idle(app, chatId);
    expect(lastCard(app, chatId).verdict).toBe("correct");
    // One milestone, no final task: reached is done.
    expect(app.repo.goal(goalId)).toMatchObject({ stage: "done", closedReason: "reached" });
    await expect(app.handle("goals.planAction", { goalId, claimId: ids2(app, chatId).P!, action: "park" })).rejects.toThrow(/closed/);
  });

  it("on Try again keeps what the learner set aside, brings a dropped milestone back into what came after it, and keeps a check due across a switch", async () => {
    const { app, provider } = setup();
    let goalId = "";
    provider.scripts.push(expand(app, () => goalId, ["Q", "R"]));
    goalId = (await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta"), milestone("c", "Gamma", ["b"])])).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    app.engine.skipMeasure(goalId);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const alpha = claimOf(app, goalId, "a");
    const { Q: q, R: r } = ids2(app, chatId);
    // The learner set Q aside; the rules set R aside in this attempt; then Alpha got stuck.
    await app.handle("goals.planAction", { goalId, claimId: q!, action: "park" });
    app.repo.logGoalChange(goalId, r!, "parked", null);
    app.repo.setMilestone(goalId, alpha, { stuck: true });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "a", action: "retry" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const parked = app.repo.parkedSet(goalId, null);
    expect(parked.has(q!)).toBe(true);
    expect(parked.has(r!)).toBe(false);
    expect(parts(app, chatId).some((x) => x.type === "text" && x.text === "Try again: Alpha.")).toBe(true);
    // Alpha's check is due; the learner switches to Beta and back: it's still due.
    app.repo.updateGoal(goalId, { checkDue: alpha });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "b", action: "start" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.checkDue).toBeNull();
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    provider.scripts.push(async () => "");
    await app.handle("goals.milestone", { goalId, key: "a", action: "start" });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.checkDue).toBe(alpha);
    // Beta dropped (Gamma stops waiting on it), then brought back: Gamma waits on it again, as the outline says.
    app.repo.updateGoal(goalId, { currentMilestoneId: null, checkDue: null });
    await app.handle("goals.milestone", { goalId, key: "b", action: "drop" });
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")!.after).toEqual([]);
    provider.scripts.length = 0;
    provider.scripts.push(async ({ call }) => {
      await call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha"), milestone("c", "Gamma", ["b"]), milestone("b", "Beta")] });
      return "";
    });
    await app.handle("goals.addMilestones", { goalId, text: "beta back" });
    await idle(app, chatId);
    expect(app.goal(goalId)!.tree!.milestones.find((m) => m.key === "c")).toMatchObject({ after: ["b"], state: "waiting" });
  });

  it("keeps a skill shown on the final task when more milestones regroup its criteria", async () => {
    const { app, provider } = setup();
    const keys = ["a", "b", "c", "d", "e", "f", "g"];
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", keys.map((k) => milestone(k, `M${k}`)));
    reach(app, goalId, ...keys);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await idle(app, chatId);
    // Shown before Mg was added: Ma and Mb (each its own criterion then).
    app.repo.updateGoal(goalId, { capstoneRubric: [{ id: "m:a", criterion: "Use Ma", met: true }, { id: "m:b", criterion: "Use Mb", met: true }, { id: "m:c", criterion: "Use Mc", met: false }] });
    provider.scripts.push(async () => "");
    await app.handle("goals.startCapstone", { goalId });
    app.engine.cancel(chatId);
    await idle(app, chatId);
    // Ma and Mb stay shown; only the five still to show are criteria to meet.
    const rubric = app.repo.goal(goalId)!.capstoneRubric!;
    expect(rubric.map((r) => `${r.id}:${r.met}`)).toEqual(["m:a:true", "m:b:true", "m:c:false", "m:d:false", "m:e:false", "m:f:false", "m:g:false"]);
  });

  it("refuses an addition whose order would loop once merged, keeps check budgets per milestone, and leaves a closed goal's plan with nothing to start", async () => {
    const { app, provider } = setup();
    const { goalId, chatId } = await treeGoal(app, provider, "Learn S", [milestone("a", "Alpha"), milestone("b", "Beta", ["a"]), milestone("c", "Gamma")]);
    app.engine.cancel(chatId);
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { currentMilestoneId: null });
    await app.handle("goals.milestone", { goalId, key: "c", action: "drop" });
    provider.scripts.length = 0;
    provider.scripts.push(async ({ call }) => {
      // Gamma comes back after Beta while Alpha takes it back as a prerequisite: Beta already comes after Alpha.
      await expect(
        call("set_outline", { ...WORDS, subject: "Subject S", capstone: CAPSTONE, milestones: [milestone("a", "Alpha", ["c"]), milestone("b", "Beta", ["a"]), milestone("c", "Gamma", ["b"])] }),
      ).rejects.toThrow(/in the plan as it stands/);
      return "That order would loop.";
    });
    await app.handle("goals.addMilestones", { goalId, text: "gamma back, before alpha" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.outline!.milestones.find((m) => m.key === "c")!.dropped).toBe(true);
    // Checks on a shared idea count for the milestone they were asked in.
    const shared = app.repo.insertClaim({ name: "Shared", statement: "A shared idea holds.", jobId: null });
    const [alpha, beta] = [claimOf(app, goalId, "a"), claimOf(app, goalId, "b")];
    for (let i = 0; i < 3; i++) app.repo.insertEvidence({ claimId: shared.id, type: "checked_wrong", confidence: 5, chatId, goalId, cardKind: "check", written: true, targetId: beta, note: null, jobId: null });
    expect(app.repo.checkAttempts(goalId, shared.id, null, beta)).toBe(3);
    expect(app.repo.checkAttempts(goalId, shared.id, null, alpha)).toBe(0);
    // The learner's latest word on an idea wins over a rule's earlier set-aside.
    app.repo.logGoalChange(goalId, shared.id, "parked", null);
    app.repo.logGoalChange(goalId, shared.id, "unparked", null, true);
    app.repo.logGoalChange(goalId, shared.id, "parked", null, true);
    expect(app.repo.parkedSince(goalId, null)).not.toContain(shared.id);
    // Wrapped up: nothing waits or starts, and its milestones and final task can't be deleted while it can reopen.
    await app.handle("goals.wrapUp", { goalId });
    expect(app.goal(goalId)!.tree!.milestones.filter((m) => m.state !== "dropped").map((m) => `${m.key}:${m.state}:${m.waitsOn.length}`)).toEqual(["a:unreached:0", "b:unreached:0"]);
    const capPlan = planDelete(app.repo, { claimId: app.repo.goal(goalId)!.capstoneClaimId! }, () => false);
    expect(capPlan.plan.blocked).toMatch(/is what the goal/);
    expect(app.goal(goalId)!.tree!.capstone!.state).toBe("unreached");
    expect(app.repo.goal(goalId)!.outline!.startedRevision).toBe(1);
  });
});

describe("the runner on Effect", () => {
  it("sends streaming text to the renderer at most every 50ms, and keeps it as the block when the turn ends mid-stream", async () => {
    const { app, provider, events } = setup();
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ stream }) => {
      for (const piece of ["Packets ", "find ", "their ", "way."]) await stream(piece);
      await new Promise((r) => setTimeout(r, 120));
      await stream(" Hop by hop.");
      return "";
    });
    app.engine.send(chatId, "How do packets travel?");
    await idle(app, chatId);
    const deltas = events.filter((e): e is Extract<ServerEvent, { type: "chat.delta" }> => e.type === "chat.delta");
    // Several pieces go in one update; the last one carries all of it.
    expect(deltas.length).toBeGreaterThanOrEqual(1);
    expect(deltas.length).toBeLessThan(5);
    expect(deltas[0]!.text.startsWith("Packets find their way.")).toBe(true);
    const parts = app.repo.messages(chatId).flatMap((m) => m.parts);
    expect(parts.some((p) => p.type === "text" && p.text === "Packets find their way. Hop by hop.")).toBe(true);
  });

  it("builds the server as a layer: recovers on build, closes the database on dispose", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lati-layer-"));
    const provider = new FakeProvider();
    const runtime = ManagedRuntime.make(
      Lati.layer({ dataDir: dir, env: Promise.resolve({}), host: { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, emit: () => {} }).pipe(
        Layer.provide(Layer.succeed(Provider, provider)),
      ),
    );
    const server = await runtime.runPromise(Lati.use((s) => Effect.succeed(s)));
    expect(server.repo.claimCount()).toBe(0);
    await runtime.dispose();
    expect(() => server.repo.claimCount()).toThrow();
    // Closed: calls are refused, not run against a closed database.
    await expect(server.handle("chats.list", {})).rejects.toThrow(/closing/);
  });

  it("stops a turn that goes quiet, closing the provider's process, and offers Retry", async () => {
    const { app, provider } = setup({ stallMs: 80, tickMs: 10 });
    const chatId = app.engine.createFree();
    let closed = false;
    provider.scripts.push(async ({ signal }) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      closed = true;
      return "";
    });
    app.engine.send(chatId, "Anyone there?");
    await idle(app, chatId);
    expect(outcome(app, chatId).notice).toMatchObject({ tone: "warning", text: expect.stringContaining("stopped responding") });
    expect(outcome(app, chatId).status.status).toBe("failed");
    expect(app.engine.resumable(chatId)).toMatchObject({ kind: "retry" });
    await new Promise((r) => setTimeout(r, 20));
    expect(closed).toBe(true);
  });

  it("stops a turn that keeps retrying past the budget, and one that runs past the turn limit", async () => {
    const budget = setup({ retryBudgetMs: 60, tickMs: 10 });
    const one = budget.app.engine.createFree();
    budget.provider.scripts.push(async ({ retry, signal }) => {
      await retry();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    budget.app.engine.send(one, "Hello?");
    await idle(budget.app, one);
    expect(outcome(budget.app, one).notice).toMatchObject({ text: expect.stringContaining("kept retrying") });

    const limit = setup({ turnLimitMs: 120, tickMs: 10 });
    const two = limit.app.engine.createFree();
    limit.provider.scripts.push(async ({ stream, signal }) => {
      // Busy all along (so never stalled), but never done.
      while (!signal.aborted) {
        await stream(".");
        await new Promise((r) => setTimeout(r, 10));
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
    expect(app.repo.messages(chatId).flatMap((m) => m.parts).some((p) => p.type === "text" && p.text === "Answered from a fresh session.")).toBe(true);
  });

  it("drops a step's half-streamed text when the learner moves on, and stops a turn whose chat is deleted", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ stream, signal }) => {
      await stream("Half of an explanation that");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    const chatId = legacyGoal(app, "Learn T", { targets: ["t"], claims: [{ key: "t", name: "T", statement: "T holds." }, { key: "a", name: "A", statement: "A holds." }], edges: [{ premise: "a", claim: "t" }] });
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 70));
    app.engine.skipMeasure(app.repo.chat(chatId)!.goalId!);
    await idle(app, chatId);
    const texts = app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p as { text: string }).text);
    expect(texts.some((t) => t.includes("Half of an explanation"))).toBe(false);

    let closed = false;
    const free = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      closed = true;
      return "";
    });
    const started = provider.prompts.length;
    app.engine.send(free, "A question");
    // Wait for the turn itself (not just the job): a delete during setup never starts it, so nothing would close.
    while (provider.prompts.length === started) await new Promise((r) => setTimeout(r, 2));
    await app.handle("chats.delete", { chatIds: [free] });
    await new Promise((r) => setTimeout(r, 30));
    expect(closed).toBe(true);
    expect(app.engine.jobState(free)).toBeNull();
  });

  it("lets the caller finish before a stopped step unwinds: rescope drops a waiting side question, Stop keeps its notices in order", async () => {
    const { app, provider } = setup();
    const hang: Script = async ({ signal }) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    };
    provider.scripts.push(hang);
    const chatId = legacyGoal(app, "Learn T", { targets: ["t"], claims: [{ key: "t", name: "T", statement: "T holds." }, { key: "a", name: "A", statement: "A holds." }], edges: [{ premise: "a", claim: "t" }] });
    // The measure turn is under way (Claude launched) before the learner asks and rescopes.
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    app.engine.send(chatId, "Side question: what's a packet?");
    provider.scripts.push(async () => "");
    await app.handle("goals.rescope", { goalId: app.repo.chat(chatId)!.goalId!, text: "just routing" });
    await idle(app, chatId);
    const notices = () => app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice").map((p) => (p as { text: string }).text);
    expect(notices().some((t) => t.includes("wasn't sent"))).toBe(true);
    expect(provider.prompts.some((p) => p.includes("what's a packet"))).toBe(false);

    const free = app.engine.createFree();
    provider.scripts.length = 0;
    provider.scripts.push(hang);
    app.engine.send(free, "first");
    while (!app.engine.jobState(free)) await new Promise((r) => setTimeout(r, 2));
    app.engine.send(free, "second");
    app.engine.cancel(free);
    await idle(app, free);
    const order = app.repo.messages(free).flatMap((m) => m.parts).filter((p) => p.type === "notice").map((p) => (p as { text: string }).text);
    expect(order[0]).toContain("wasn't sent");
    expect(order[1]).toContain("Stopped");
  });

  it("starts the next step only after the last one's provider has closed", async () => {
    const order: string[] = [];
    const slow: ProviderService = {
      id: "claude",
      detect: () => Effect.succeed({ id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, message: null }),
      runTurn: (input) =>
        Stream.unwrap(
          Effect.gen(function* () {
            order.push(`start ${input.prompt.includes("second") ? "second" : "first"}`);
            yield* Effect.acquireRelease(Effect.void, () => Effect.sleep("40 millis").pipe(Effect.andThen(Effect.sync(() => order.push("closed")))));
            return input.prompt.includes("second") ? Stream.make({ type: "text", text: "Done." } as const, { type: "done" } as const) : Stream.never;
          }),
        ),
    };
    const dir = mkdtempSync(path.join(tmpdir(), "lati-slow-"));
    const app = new LatiApp(dir, slow, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "first");
    while (!app.engine.jobState(chatId)) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 10));
    app.engine.cancel(chatId);
    app.engine.send(chatId, "second");
    await idle(app, chatId);
    expect(order).toEqual(["start first", "closed", "start second", "closed"]);
  });

  it("keeps a committed step when something fails after the commit, and cleans up a chat deleted with text held", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lati-after-"));
    const provider = new FakeProvider();
    let throwOnce = true;
    const app = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, (e) => {
      if (e.type === "graph.changed" && throwOnce) {
        throwOnce = false;
        throw new Error("renderer went away");
      }
    });
    const chatId = app.engine.createFree();
    provider.scripts.push(async () => "Saved answer.");
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    const job = app.repo.db.prepare("SELECT status FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId) as { status: string };
    expect(job.status).toBe("done");
    const parts = app.repo.messages(chatId).flatMap((m) => m.parts);
    expect(parts.some((p) => p.type === "text" && p.text === "Saved answer.")).toBe(true);
    expect(parts.some((p) => p.type === "notice" && p.text.includes("Lati hit an error"))).toBe(false);

    // An outline turn holds its text; the chat is deleted mid-turn.
    provider.scripts.push(async ({ say, signal }) => {
      await say("Some notes before any outline.");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    const goalChat = app.engine.createGoal("Learn S");
    while (!app.engine.jobState(goalChat)) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 20));
    await app.handle("chats.delete", { chatIds: [goalChat] });
    await new Promise((r) => setTimeout(r, 30));
    expect(app.engine.jobState(goalChat)).toBeNull();
    expect(app.engine.queued(goalChat)).toBe(0);
    await expect(app.handle("constructor" as "chats.list", {})).rejects.toThrow(/Unknown method/);
  });

  it("keeps a stopped step stopped when a notification fails after, and never opens a fresh session once stopped", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lati-stop-"));
    const provider = new FakeProvider();
    let failNext = false;
    const app = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, (e) => {
      if (failNext && e.type === "graph.changed") {
        failNext = false;
        throw new Error("renderer went away");
      }
    });
    const chatId = app.engine.createFree();
    provider.scripts.push(async ({ signal }) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    app.engine.send(chatId, "first");
    while (!app.engine.jobState(chatId)) await new Promise((r) => setTimeout(r, 2));
    failNext = true;
    app.engine.cancel(chatId);
    await idle(app, chatId);
    const notices = app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ text: expect.stringContaining("Stopped") });
    expect((app.repo.db.prepare("SELECT status FROM jobs WHERE chat_id = ?").get(chatId) as { status: string }).status).toBe("cancelled");

    // A lost session reported just as the learner stops: no fresh session is opened for it.
    app.repo.setProviderSession(chatId, "gone");
    provider.scripts.length = 0;
    provider.scripts.push(async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("No conversation found with session ID: gone");
    });
    app.engine.send(chatId, "second");
    while (!app.engine.jobState(chatId)) await new Promise((r) => setTimeout(r, 2));
    const before = provider.prompts.length;
    app.engine.cancel(chatId);
    await idle(app, chatId);
    await new Promise((r) => setTimeout(r, 40));
    expect(provider.prompts.length).toBe(before);
  });

  it("never launches Claude for a step stopped during its setup, and keeps a stopped outline turn stopped when the renderer errors", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lati-gap-"));
    const provider = new FakeProvider();
    let releaseEnv!: () => void;
    const env = new Promise<Record<string, string | undefined>>((resolve) => (releaseEnv = () => resolve({})));
    let failChat = false;
    const app = new LatiApp(dir, provider, env, { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, (e) => {
      if (failChat && e.type === "chat.changed") {
        failChat = false;
        throw new Error("renderer went away");
      }
    });
    const chatId = app.engine.createFree();
    app.engine.send(chatId, "first");
    while (!app.engine.jobState(chatId)) await new Promise((r) => setTimeout(r, 2));
    // The environment settles in the same tick as Stop: the turn must not launch.
    app.engine.cancel(chatId);
    releaseEnv();
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(0);
    expect(app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice").at(-1)).toMatchObject({ text: expect.stringContaining("Stopped") });

    // An outline turn with text held back is stopped, and the renderer errors while it's announced.
    provider.scripts.push(async ({ say, signal }) => {
      await say("A question back before any outline.");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    const goalChat = app.engine.createGoal("Learn S");
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 20));
    failChat = true;
    app.engine.cancel(goalChat);
    await idle(app, goalChat);
    const job = app.repo.db.prepare("SELECT status FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(goalChat) as { status: string };
    expect(job.status).toBe("cancelled");
    const notices = app.repo.messages(goalChat).flatMap((m) => m.parts).filter((p) => p.type === "notice").map((p) => (p as { text: string }).text);
    expect(notices).toEqual([expect.stringContaining("Stopped")]);
  });

  it("retires a step the learner moved on from during its setup without launching it, even when its leftovers won't delete", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "lati-retire-"));
    const provider = new FakeProvider();
    let releaseEnv!: () => void;
    const env = new Promise<Record<string, string | undefined>>((resolve) => (releaseEnv = () => resolve({})));
    const app = new LatiApp(dir, provider, env, { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
    const chatId = legacyGoal(app, "Learn T", { targets: ["t"], claims: [{ key: "t", name: "T", statement: "T holds." }, { key: "a", name: "A", statement: "A holds." }], edges: [{ premise: "a", claim: "t" }] });
    while (app.engine.jobState(chatId)?.kind !== "measure") await new Promise((r) => setTimeout(r, 2));
    // Skip lands while the measure step is still setting up, and its leftovers refuse to delete once.
    const deleteMessage = app.repo.deleteMessage.bind(app.repo);
    let failOnce = true;
    app.repo.deleteMessage = (id: string) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("disk full");
      }
      deleteMessage(id);
    };
    app.engine.skipMeasure(app.repo.chat(chatId)!.goalId!);
    releaseEnv();
    await idle(app, chatId);
    expect(provider.prompts).toHaveLength(0);
    const job = app.repo.db.prepare("SELECT status, error FROM jobs WHERE chat_id = ? AND kind = 'measure'").get(chatId) as { status: string; error: string };
    expect(job).toEqual({ status: "cancelled", error: "superseded" });
    expect(app.engine.resumable(chatId)?.kind).not.toBe("retry");
    expect(app.repo.messages(chatId).flatMap((m) => m.parts).some((p) => p.type === "notice" && /Stopped|error/.test(p.text))).toBe(false);
    expect(failOnce).toBe(true); // nothing to delete: the step never wrote anything

    // A launched step that streamed text, skipped while its leftovers refuse to delete: still retired, never retried.
    provider.scripts.push(async ({ stream, signal }) => {
      await stream("Half a question about");
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return "";
    });
    const second = legacyGoal(app, "Learn U", { targets: ["u"], claims: [{ key: "u", name: "U", statement: "U holds." }, { key: "b", name: "B", statement: "B holds." }], edges: [{ premise: "b", claim: "u" }] });
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 70));
    app.engine.skipMeasure(app.repo.chat(second)!.goalId!);
    await idle(app, second);
    expect(failOnce).toBe(false);
    const retired = app.repo.db.prepare("SELECT status, error FROM jobs WHERE chat_id = ? AND kind = 'measure'").get(second) as { status: string; error: string };
    expect(retired).toEqual({ status: "cancelled", error: "superseded" });
    expect(app.engine.resumable(second)?.kind).not.toBe("retry");
    // Its leftover text isn't shown (nor recapped to the next tutor).
    const view = (await app.handle("chats.get", { chatId: second })) as { messages: { parts: { type: string; text?: string }[] }[] };
    expect(view.messages.flatMap((m) => m.parts).some((p) => p.text?.includes("Half a question"))).toBe(false);
  });

  it("keeps a failed side question's partial answer visible when a rescope retires its Retry", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async () => "");
    const chatId = legacyGoal(app, "Learn T", { targets: ["t"], claims: [{ key: "t", name: "T", statement: "T holds." }, { key: "a", name: "A", statement: "A holds." }], edges: [{ premise: "a", claim: "t" }] });
    await idle(app, chatId);
    provider.scripts.length = 0;
    provider.scripts.push(async ({ say }) => {
      await say("A partial answer about packets.");
      throw new Error("usage limit");
    });
    app.engine.send(chatId, "What's a packet?");
    await idle(app, chatId);
    provider.scripts.push(async () => "");
    await app.handle("goals.rescope", { goalId: app.repo.chat(chatId)!.goalId!, text: "just routing" });
    await idle(app, chatId);
    expect((app.repo.db.prepare("SELECT error FROM jobs WHERE chat_id = ? AND kind = 'chat'").get(chatId) as { error: string }).error).toBe("retired");
    const view = (await app.handle("chats.get", { chatId })) as { messages: { parts: { type: string; text?: string }[] }[] };
    expect(view.messages.flatMap((m) => m.parts).some((p) => p.text === "A partial answer about packets.")).toBe(true);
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
    const job = app.repo.db.prepare("SELECT status, error FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId) as { status: string; error: string };
    expect(job).toEqual({ status: "failed", error: "Failed: superseded" });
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
    const job = app.repo.db.prepare("SELECT status FROM jobs WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId) as { status: string };
    expect(job.status).toBe("failed");
    expect(app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice").at(-1)).toMatchObject({ text: "This step failed. Retry it." });
  });

  it("closes a job that broke Lati's own code as failed, freeing the chat", async () => {
    const { app } = setup();
    const chatId = app.engine.createFree();
    (app.engine as unknown as { promptIdsFor: () => never }).promptIdsFor = () => {
      throw new Error("boom");
    };
    app.engine.send(chatId, "Hello");
    await idle(app, chatId);
    expect(app.engine.jobState(chatId)).toBeNull();
    expect(outcome(app, chatId).notice).toMatchObject({ text: expect.stringContaining("Lati hit an error") });
  });
});

describe("LearnHarness import", () => {
  it("imports claims and chains, and re-importing merges instead of duplicating", async () => {
    const { app, dir } = setup();
    const lh = path.join(dir, "LearnHarness", "data");
    mkdirSync(path.join(lh, "graph"), { recursive: true });
    mkdirSync(path.join(lh, "chats"), { recursive: true });
    const node = (id: string, name: string, statement: string, chatId = "c1") =>
      JSON.stringify({ id, name, statement, aliases: [], createdAt: "2026-10-01T00:00:00Z", provenance: [{ chatId, messageId: "m" }] });
    writeFileSync(
      path.join(lh, "graph", "nodes.jsonl"),
      [node("n_1", "Packets", "All network data travels as packets."), node("n_2", "Routing", "Routers forward packets."), node("n_3", "Addresses", "Packets carry addresses.", "src_abc")].join("\n"),
    );
    writeFileSync(
      path.join(lh, "graph", "chains.jsonl"),
      JSON.stringify({ id: "arg_1", premises: ["n_1", "n_3"], conclusion: "n_2", provenance: [], createdAt: "2026-10-01T00:00:00Z" }),
    );
    writeFileSync(path.join(lh, "chats", "c1.json"), JSON.stringify({ id: "c1", title: "Networking basics" }));
    writeFileSync(path.join(lh, "auth.json"), "{\"secret\":true}");

    const first = await app.handle("import.learnHarness", { path: path.join(dir, "LearnHarness") });
    expect(first).toMatchObject({ claims: 3, edges: 2, sessions: 2 });
    const second = await app.handle("import.learnHarness", { path: lh });
    expect(second).toMatchObject({ claims: 0, mergedClaims: 3, edges: 0 });
    expect(app.repo.claimCount()).toBe(3);

    const routing = app.repo.claimByOrigin("lh:n_2")!;
    const detail = await app.handle("graph.claim", { claimId: routing.id });
    expect(detail.premises.map((c) => c.name).toSorted()).toEqual(["Addresses", "Packets"]);
    expect(detail.sources[0]).toMatchObject({ kind: "lh_session", label: "Networking basics" });
    // Imported claims are taught, not verified.
    expect(detail.status).toBe("unknown");
    expect((await app.handle("graph.search", { query: "packets" })).length).toBeGreaterThan(0);
  });
});

describe("explanations and quick questions", () => {
  /** A goal in Teach with A to learn (a premise of the target T), and the turn that opens on it. */
  function teaching() {
    const ctx = setup();
    const { app } = ctx;
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.insertEdge(a.id, t.id, null);
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, a.id, "draft", 1, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    return { ...ctx, a, t, chat, goal };
  }

  async function asideDone(app: LatiApp, chatId: string, cardId: string) {
    for (let i = 0; i < 200; i++) {
      if (!app.engine.aside(chatId, cardId).running) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("the helper never finished");
  }

  it("refuses a prediction with nothing written before it, and takes one after a short lead-in", async () => {
    const { app, provider, a, chat, goal } = teaching();
    provider.scripts.push(async ({ call, say }) => {
      await expect(call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a.id] })).rejects.toThrow(/Set up the new case/);
      await say("Both recipes have eight slots.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("predict");
  });

  it("runs the tutor at its effort, and the quick helper on its own model, effort and no web", async () => {
    const { app, provider, a, chat, goal } = teaching();
    await app.handle("settings.save", { tutorEffort: "high", quickModel: "claude-haiku-5-5", quickEffort: "low" });
    provider.scripts.push(async ({ call, say }) => {
      await say("Two recipes, one rule.");
      await call("ask", { kind: "predict", question: "Guess what A says?", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    expect(provider.inputs.at(-1)!.effort).toBe("high");
    expect(provider.inputs.at(-1)!.model).toBe("claude-sonnet-5-5");
    const card = lastCard(app, chat.id);

    provider.scripts.push(async ({ say }) => {
      await say("It asks what you'd expect A to do in that case.");
      return "";
    });
    await app.handle("asides.send", { chatId: chat.id, cardId: card.id, text: "What is it asking?" });
    expect(app.engine.aside(chat.id, card.id).running).toBe(true);
    await asideDone(app, chat.id, card.id);
    const helper = provider.inputs.at(-1)!;
    expect(helper.model).toBe("claude-haiku-5-5");
    expect(helper.effort).toBe("low");
    expect(helper.noWeb).toBe(true);
    expect(helper.tools).toEqual([]);
    expect(helper.resumeSessionId).toBeNull();
    // The helper sees the lesson and the card, and is told a prediction is a guess: no answer given away.
    expect(helper.prompt).toContain("Two recipes, one rule.");
    expect(helper.prompt).toContain("Guess what A says?");
    expect(helper.prompt).toContain("open prediction");
    const view = await app.handle("asides.get", { chatId: chat.id, cardId: card.id });
    expect(view.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "What is it asking?"],
      ["helper", "It asks what you'd expect A to do in that case."],
    ]);
    // The tutor's own conversation is untouched: no session, no message, no job.
    expect(app.repo.messages(chat.id).some((m) => m.role === "user")).toBe(false);
    expect(app.engine.queued(chat.id)).toBe(0);

    // A follow-up resends the small chat so far.
    provider.scripts.push(async ({ say }) => {
      await say("Yes.");
      return "";
    });
    await app.handle("asides.send", { chatId: chat.id, cardId: card.id, text: "So just a guess?" });
    await asideDone(app, chat.id, card.id);
    expect(provider.inputs.at(-1)!.prompt).toContain("Learner: What is it asking?");
    expect(provider.inputs.at(-1)!.prompt).toContain("You: It asks what you'd expect A to do");

    // Answering the card tells the tutor what they asked.
    provider.scripts.push(async ({ input, call, say }) => {
      expect(input.prompt).toContain("they asked a quick helper");
      expect(input.prompt).toContain("- What is it asking?");
      expect(input.prompt).toContain("- So just a guess?");
      await say("Your guess was close; here is what A says and why it has to be so.");
      await call("ask", { kind: "check", question: "Check A", claimIds: [a.id] });
      return "";
    });
    app.engine.answerCard(chat.id, card.id, { ...answer(3), confidence: null });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("check");
  });

  it("allows one helper answer at a time per card, and records a failure as an error line", async () => {
    const { app, provider, a, chat, goal } = teaching();
    provider.scripts.push(async ({ call, say }) => {
      await say("A case.");
      await call("ask", { kind: "predict", question: "Guess?", claimIds: [a.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    const card = lastCard(app, chat.id);
    let release!: () => void;
    provider.scripts.push(async () => {
      await new Promise<void>((r) => (release = r));
      throw new Error("Claude Code process exited with code 1");
    });
    await app.handle("asides.send", { chatId: chat.id, cardId: card.id, text: "One?" });
    await expect(app.handle("asides.send", { chatId: chat.id, cardId: card.id, text: "Two?" })).rejects.toThrow(/Wait for the answer/);
    // The helper's turn has started once the fake has seen its prompt.
    for (let i = 0; i < 100 && provider.inputs.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    release();
    await asideDone(app, chat.id, card.id);
    const view = app.engine.aside(chat.id, card.id);
    expect(view.messages.map((m) => m.role)).toEqual(["user", "error"]);
    expect(view.messages[1]!.text).toMatch(/exited with code 1/);
  });

});

describe("pace: too easy, too hard, and I know this already", () => {
  /** A tree goal whose milestone M rests on A and B, questions skipped: teaching starts at A. Returns ids. */
  async function teachingTree() {
    const ctx = setup();
    const { app, provider } = ctx;
    let goalId = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["m"],
        claims: [{ key: "m", existingId: current(app, goalId) }, { key: "A", name: "A", statement: "A holds in this branch." }, { key: "B", name: "B", statement: "B holds in this branch." }],
        edges: [{ premise: "A", claim: "m" }, { premise: "B", claim: "m" }],
      });
      return "";
    });
    // Its first question, asked by the measure job the draft hands over to.
    provider.scripts.push(async ({ call, input }) => {
      const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)![1]!;
      await call("ask", { kind: "measure", question: "Which?", claimIds: [want], choices: ["x", "y", "z"], modelSolution: "x" });
      return "";
    });
    goalId = (await treeGoal(app, provider, "Learn M")).goalId;
    const chatId = app.repo.goal(goalId)!.chatId;
    await idle(app, chatId);
    const names = () => ids2(app, chatId);
    return { ...ctx, goalId, chatId, names };
  }

  /** Skip the questions, then teach A up to its check (the step that follows is queued). */
  async function toFirstCheck(t: Awaited<ReturnType<typeof teachingTree>>) {
    const { app, provider, goalId, chatId, names } = t;
    provider.scripts.push(async ({ call, say }) => {
      await say("Here is A, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use A here. Give one reason.", claimIds: [names().A!] });
      return "";
    });
    app.engine.skipMeasure(goalId);
    await idle(app, chatId);
    return lastCard(app, chatId);
  }

  it("too easy on a held check opens the next idea with a test-out probe, once, and the probe stays the open card after commit", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5, "A, since…"), felt: "easy" });
    let probeId = "";
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Marked: too easy");
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).toContain("tests out first");
      expect(res).toContain(`[${names().B}]`);
      await call("ask", { kind: "probe", question: "B, in your own words, here?", claimIds: [names().B!], modelSolution: "Because." });
      probeId = lastCard(app, chatId).id;
      // While the turn finishes, the probe is the open card already.
      expect(app.engine.openCardId(chatId)).toBe(probeId);
      return "";
    });
    await idle(app, chatId);
    const probe = lastCard(app, chatId);
    expect(probe.id).toBe(probeId);
    expect(probe.framing).toMatch(/too easy, so this one starts with a question/);
    // Settled with the grade: the source row names the probe; the probe stays open after the commit.
    const source = app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!;
    expect(source.felt).toBe("easy");
    expect(source.optIn).toBe(probeId);
    expect(app.engine.openCardId(chatId)).toBe(probeId);
    // Answered (and passed) unmarked: no second probe; the milestone is taught next.
    app.engine.answerCard(chatId, probeId, answer(5, "B because…"));
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: probeId, verdict: "correct" });
      expect(res).not.toContain("probe this claim");
      expect(res).toContain("Start teaching it");
      return "";
    });
    await idle(app, chatId);
  });

  it("reminds a step that moved to a probe, and forgot to ask it, to probe with no teaching first", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5, "A, since…"), felt: "easy" });
    provider.scripts.push(
      async ({ call }) => {
        expect(await call("grade", { cardId: check.id, verdict: "correct" })).toContain("tests out first");
        return "Held.";
      },
      async ({ call, input }) => {
        expect(input.prompt).toContain(`The claim to probe (ask kind "probe", with no teaching first):\n- [${names().B}]`);
        expect(input.prompt).not.toContain("Your lesson is on screen");
        await call("ask", { kind: "probe", question: "B, in your own words, here?", claimIds: [names().B!], modelSolution: "Because." });
        return "";
      },
    );
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("probe");
  });

  it("a too easy mark lapses when no new idea follows, and never wakes later", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    // B is already known, so after A the next step is the milestone itself (a target): no test-out.
    app.repo.insertEvidence({ claimId: names().B!, type: "self_reported", confidence: null, chatId, goalId, note: null, jobId: null });
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "easy" });
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).not.toContain("tests out first");
      await say("Here is the milestone itself, from what you now hold, one move at a time.");
      return "";
    });
    await idle(app, chatId);
    expect(app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!.optIn).toBe("lapsed");
  });

  it("too hard with \"I don't know\" on a Teach probe reaches the next step, which is marked smaller", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "easy" });
    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: check.id, verdict: "correct" });
      await call("ask", { kind: "probe", question: "B here?", claimIds: [names().B!], modelSolution: "Because." });
      return "";
    });
    await idle(app, chatId);
    const probe = lastCard(app, chatId);
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("marked it too hard");
      await say("B, from the ground up, with one worked example.");
      await call("ask", { kind: "check", question: "Use B. One reason.", claimIds: [names().B!] });
      return "";
    });
    app.engine.answerCard(chatId, probe.id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true, felt: "hard" });
    await idle(app, chatId);
    const miss = app.repo.evidence(names().B!).find((e) => e.cardKind === "probe")!;
    expect(miss).toMatchObject({ felt: "hard", targetId: current(app, t.goalId) });
    expect(lastCard(app, chatId).framing).toBe("Smaller steps for this one.");
  });

  it("\"I know this already\" in Teach marks the idea known from the card, moves on, and Undo revokes just that tap", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    const check = await toFirstCheck(t);
    // Not on a target, not while the tutor writes, not a card that isn't open.
    expect(() => app.engine.knowFromCard(chatId, "01ARZ3NDEKTSV4RRFFQ69G5FAV")).toThrow(/closed/);
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("They marked A as already known");
      await say("On to B, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use B. One reason.", claimIds: [names().B!] });
      return "";
    });
    app.engine.knowFromCard(chatId, check.id);
    await idle(app, chatId);
    const closed = app.repo.findCard(chatId, check.id)!.card;
    expect(closed.answer).toMatchObject({ knownAlready: true });
    expect(closed.verdict).toBeNull();
    const tap = app.repo.evidenceRow(closed.knownTap!.evidenceId)!;
    expect(tap).toMatchObject({ type: "self_reported", origin: "card", targetId: current(app, goalId) });
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(true);
    expect(app.repo.schedule(names().A!)).not.toBeNull();
    expect(app.engine.cardFlags(chatId, closed).canUndoKnown).toBe(true);
    // Undo after the follow-up committed: the tap is revoked (kept on record), its Practice slot goes, B's card stays.
    const bCard = lastCard(app, chatId);
    app.engine.unknowFromCard(chatId, check.id);
    expect(app.repo.evidenceRow(tap.id)!.revokedAt).not.toBeNull();
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(false);
    expect(app.repo.schedule(names().A!)).toBeNull();
    expect(app.engine.openCardId(chatId)).toBe(bCard.id);
    // Idempotent.
    expect(() => app.engine.unknowFromCard(chatId, check.id)).not.toThrow();
    await idle(app, chatId);
  });

  it("Undo while the tap's next step is still waiting replaces that step with one from the committed state", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId, names } = t;
    const check = await toFirstCheck(t);
    provider.scripts.push(async ({ input, say, call }) => {
      // A is back in the plan, first in order: taught again, not skipped as known.
      expect(input.prompt).toContain(`Claim to teach now:\n- [${names().A}]`);
      expect(input.prompt).not.toContain("already known");
      await say("A again, built from what you hold, one move at a time.");
      await call("ask", { kind: "check", question: "Use A. One reason.", claimIds: [names().A!] });
      return "";
    });
    app.engine.knowFromCard(chatId, check.id);
    app.engine.unknowFromCard(chatId, check.id);
    await idle(app, chatId);
    expect(app.repo.knownSet([names().A!], null).has(names().A!)).toBe(false);
    expect(lastCard(app, chatId).claimIds).toEqual([names().A]);
    expect(app.engine.resumable(chatId)).toBeNull();
    expect(app.repo.goal(goalId)!.currentClaimId).toBe(names().A);
  });

  it("after a too hard mark, the next new idea is taught, never probed cold", async () => {
    const t = await teachingTree();
    const { app, provider, chatId, names } = t;
    const check = await toFirstCheck(t);
    app.engine.answerCard(chatId, check.id, { ...answer(5), felt: "hard" });
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: check.id, verdict: "correct" });
      expect(res).toContain("Start teaching it");
      expect(res).not.toContain("probe this claim");
      await say("B, in smaller steps, with one worked example first.");
      return "";
    }, askCheck(() => ({ question: "Use B. One reason.", claimIds: [names().B!] })));
    await idle(app, chatId);
    expect(app.repo.evidence(names().A!).find((e) => e.cardKind === "check")!.felt).toBe("hard");
    expect(lastCard(app, chatId).framing).toBe("Smaller steps for this one.");
  });

  it("never lets a card tap stand in for a target's written answer, here or in another goal", () => {
    const { app } = setup();
    const c = app.repo.insertClaim({ name: "C", statement: "C holds.", jobId: null });
    const chat = app.repo.insertChat("goal", "Old goal");
    const old = app.repo.insertGoal(chat.id, "Old goal");
    app.repo.setChatGoal(chat.id, old.id);
    app.repo.addGoalClaim(old.id, c.id, "target", 0, null);
    app.repo.updateGoal(old.id, { stage: "teach", startDate: nowIso() });
    app.repo.insertEvidence({ claimId: c.id, type: "self_reported", confidence: null, chatId: null, goalId: null, origin: "card", note: null, jobId: null });
    const d = deriveGoal(app.repo, old.id, null)!;
    expect(d.states.find((s) => s.claimId === c.id)!.known).toBe(false);
    // A Plan tap still reaches it, as today.
    app.repo.insertEvidence({ claimId: c.id, type: "self_reported", confidence: null, chatId: null, goalId: old.id, note: null, jobId: null });
    expect(deriveGoal(app.repo, old.id, null)!.states.find((s) => s.claimId === c.id)!.known).toBe(true);
  });

  it("\"I know this already\" in Measure: the search reads it as known, it uses a question while it stands, and the next job is told", async () => {
    const t = await teachingTree();
    const { app, provider, goalId, chatId } = t;
    const first = lastCard(app, chatId);
    expect(first.kind).toBe("measure");
    expect(first.framing).toMatch(/Misses here are expected/);
    let second = "";
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toMatch(/They said they already know \w, so Lati skipped that question/);
      expect(input.prompt).not.toContain("I don't know");
      expect(input.prompt).toContain("They reported knowing a part of this goal target");
      const want = /claimIds \["([^"]+)"\]/.exec(input.prompt)!;
      await call("ask", { kind: "probe", question: "In your own words, here?", claimIds: [want[1]!], modelSolution: "x", rubric: ["Use Main", "one part", "another part"] });
      second = lastCard(app, chatId).id;
      return "";
    });
    app.engine.knowFromCard(chatId, first.id);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, first.id)!.card.answer).toMatchObject({ knownAlready: true });
    const d = deriveGoal(app.repo, goalId, null)!;
    expect(d.states.find((s) => s.claimId === first.claimIds[0])!.known).toBe(true);
    expect(second).not.toBe("");
  });

  it("rejects a partial grade on a plain click: the pick decides", async () => {
    const t = await teachingTree();
    const { app, provider, chatId } = t;
    const first = lastCard(app, chatId);
    app.engine.answerCard(chatId, first.id, { text: "", choice: "x", confidence: 4, reasoning: "", dontKnow: false });
    provider.scripts.push(async ({ call }) => {
      await expect(call("grade", { cardId: first.id, verdict: "partial" })).rejects.toThrow(/A plain click is correct or wrong/);
      const res = await call("grade", { cardId: first.id, verdict: "correct" });
      const want = /kind "(\w+)", claimIds \["([^"]+)"\]/.exec(res);
      if (want?.[1] === "probe") await call("ask", { kind: "probe", question: "In your own words, here?", claimIds: [want[2]!], modelSolution: "x", rubric: ["Use Main", "one part", "another part"] });
      else if (want) await call("ask", { kind: "measure", question: "Which?", claimIds: [want[2]!], choices: ["x", "y", "z"], modelSolution: "x" });
      return "";
    });
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, first.id)!.card.verdict).toBe("correct");
  });

  it("keeps answers away from the renderer until a card is graded", async () => {
    const t = await teachingTree();
    const { app, chatId } = t;
    const view = await app.handle("chats.get", { chatId });
    const card = view.messages.flatMap((m) => m.parts).flatMap((p) => (p.type === "card" ? [p.card] : [])).at(-1)!;
    expect(card.modelSolution).toBeNull();
    expect(card.isTarget).toBe(false);
    expect(view.goal!.goal.capstoneRubric).toBeNull();
  });

  it("shows the resume cue on every other eligible return to a check left open, and never on a fresh one", async () => {
    const t = await teachingTree();
    const { app, chatId } = t;
    const check = await toFirstCheck(t);
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: false });
    const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    app.repo.db.prepare("INSERT INTO card_events (id, chat_id, card_id, event, meta, at) VALUES (?, ?, ?, 'exposed', NULL, ?)").run("01ARZ3NDEKTSV4RRFFQ69G5FA1", chatId, check.id, old);
    app.repo.db.prepare("DELETE FROM card_events WHERE event = 'returned'").run();
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: true });
    // Its own return just now makes it fresh again.
    expect(app.engine.cardEvent(chatId, check.id, "returned")).toEqual({ cue: false });
  });
});

describe("shaping a goal: the tutor's reading and question, replies, one name", () => {
  const parts = (app: LatiApp, chatId: string) => app.repo.messages(chatId).flatMap((m) => m.parts);
  const twoMilestones = [milestone("a", "Alpha"), milestone("b", "Beta", ["a"])];
  const outlineWith =
    (extra: Record<string, unknown>, ms: MilestoneSpec[] = twoMilestones, subject = "Subject S"): Script =>
    async ({ call }) => {
      await call("set_outline", { subject, capstone: CAPSTONE, milestones: ms, ...extra });
      return "";
    };
  const goalOf = (app: LatiApp, chatId: string) => app.repo.goal(app.repo.chat(chatId)!.goalId!)!;

  it("asks for the tutor's words before Start: a reading, a question on the first outline, replies only with a question, a short subject", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call }) => {
      const base = { subject: "Subject S", capstone: CAPSTONE, milestones: twoMilestones };
      await expect(call("set_outline", base)).rejects.toThrow(/Add reading/);
      await expect(call("set_outline", { ...base, reading: WORDS.reading })).rejects.toThrow(/Ask your question/);
      await expect(call("set_outline", { ...base, ...WORDS, subject: "A subject named in far more words than any goal title needs" })).rejects.toThrow(/48 characters/);
      await call("set_outline", { ...base, ...WORDS, replies: ["Almost nothing", "Most of it"] });
      return "";
    });
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goal = goalOf(app, chatId);
    expect(goal.outline).toMatchObject({ reading: WORDS.reading, question: WORDS.question, replies: ["Almost nothing", "Most of it"] });
    expect(parts(app, chatId).find((p) => p.type === "outline")).toMatchObject({ outline: { reading: WORDS.reading, question: WORDS.question } });

    // A revision may skip the question; replies still need one.
    provider.scripts.push(async ({ call }) => {
      await expect(call("set_outline", { subject: "Subject S", capstone: CAPSTONE, milestones: twoMilestones, reading: "Dropped nothing.", replies: ["Yes"] })).rejects.toThrow(/Replies answer a question/);
      await call("set_outline", { subject: "Subject S", capstone: CAPSTONE, milestones: [...twoMilestones, milestone("c", "Gamma")], reading: "Added Gamma, as you asked." });
      return "";
    });
    app.engine.send(chatId, "add gamma");
    await idle(app, chatId);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "Added Gamma, as you asked." });
    expect(goalOf(app, chatId).outline!.question).toBeUndefined();

    // Start keeps the words.
    app.engine.startOutline(goal.id, 2, ["a", "b", "c"]);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "Added Gamma, as you asked." });
  });

  it("doesn't force a second question after a clarifying one was answered", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async () => "Which part of S do you mean?");
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    provider.scripts.push(outlineWith({ reading: "You meant the practical part, so it starts there." }));
    app.engine.send(chatId, "the practical part");
    await idle(app, chatId);
    expect(goalOf(app, chatId).outline).toMatchObject({ reading: "You meant the practical part, so it starts there." });
  });

  it("names the goal by its subject while the chat keeps a title Lati gave it, never over the learner's own", async () => {
    const { app, provider, events } = setup();
    const long = "I want to learn S properly, from the ground up, because my job needs it and I keep running into it every week";
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal(long);
    expect(app.repo.chat(chatId)!.title).toBe(`${long.slice(0, 77)}…`);
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject S");
    expect(events.some((e) => e.type === "chats.changed")).toBe(true);
    // A new subject follows while the title is still the old one.
    provider.scripts.push(outlineWith({ reading: "Narrowed it." }, twoMilestones, "Subject S, narrowed"));
    app.engine.send(chatId, "narrow it");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject S, narrowed");
    // Renamed by the learner (even while the turn runs): kept.
    provider.scripts.push(async ({ call }) => {
      app.repo.renameChat(chatId, "My S");
      await call("set_outline", { subject: "Subject T", capstone: CAPSTONE, milestones: twoMilestones, reading: "Changed the subject." });
      return "";
    });
    app.engine.send(chatId, "make it T");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("My S");
    expect(goalOf(app, chatId).outline!.subject).toBe("Subject T");
  });

  it("never renames after Start: adding milestones keeps the name", async () => {
    const { app, provider } = setup();
    const { chatId, goalId } = await treeGoal(app, provider, "Learn S", twoMilestones);
    expect(app.repo.chat(chatId)!.title).toBe("The subject");
    app.repo.renameChat(chatId, "Learn S");
    await idle(app, chatId);
    provider.scripts.push(async ({ call }) => {
      await call("set_outline", { subject: "Another subject", capstone: CAPSTONE, milestones: [...twoMilestones, milestone("c", "Gamma")] });
      return "";
    });
    app.engine.addMilestones(goalId, "add gamma");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Learn S");
  });

  it("tells the outline job what the card asked and what was unticked on it, while that card is current", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    let prompt = "";
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      return "Nothing changes: the basics stay as quick checks.";
    });
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: ["b", "zz"] });
    await idle(app, chatId);
    expect(prompt).toContain(`You asked: "${WORDS.question}"`);
    expect(prompt).toContain(`You told them: ${WORDS.reading}`);
    expect(prompt).toContain("They unticked: Beta. If you rewrite the outline, drop those");
    expect(prompt).toContain("Their message: Most of it");
    // The card's state is kept with the step, so a retry still has it.
    const job = app.repo.db.prepare("SELECT input FROM jobs WHERE kind = 'scope' ORDER BY rowid DESC LIMIT 1").get() as { input: string };
    expect(JSON.parse(job.input)).toMatchObject({ shaping: { revision: 1, leftOut: ["b", "zz"] } });

    // From a card that's no longer current: neither.
    provider.scripts.push(outlineWith({ reading: "Added Gamma." }, [...twoMilestones, milestone("c", "Gamma")]));
    app.engine.send(chatId, "add gamma", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      return "Fine.";
    });
    app.engine.send(chatId, "ok", { revision: 1, leftOut: ["a"] });
    await idle(app, chatId);
    expect(prompt).not.toContain("You asked");
    expect(prompt).not.toContain("They unticked");
  });

  it("carries what was said while shaping into later jobs: the tutor's words and the learner's settled replies, not the first message twice or a failed one", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // A reply whose step fails doesn't count.
    provider.scripts.push(async () => {
      throw new Error("boom");
    });
    app.engine.send(chatId, "I only want the theory");
    await idle(app, chatId);
    provider.scripts.push(outlineWith({ reading: "You know most of it, so the basics are quick checks." }));
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 2, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("Goal: Learn S\nWhile shaping it, before Start:");
    expect(expandPrompt).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(expandPrompt).toContain("They: Most of it");
    expect(expandPrompt).toContain("You: You know most of it, so the basics are quick checks.");
    expect(expandPrompt).toContain("Subject: Subject S");
    expect(expandPrompt).not.toContain("only want the theory");
    expect(expandPrompt).not.toContain("They: Learn S");
    expect(expandPrompt).not.toContain("They: Start:");
  });

  it("keeps the rest of the shaping when one reply is very long (clipped, never the whole brief lost)", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async () => "Noted: the list already fits that.");
    app.engine.send(chatId, `Here is my job description: ${"x".repeat(1200)}`, { revision: 1, leftOut: [] });
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("They: Here is my job description: xxx");
    expect(expandPrompt).toContain("…");
    expect(expandPrompt).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(expandPrompt).toContain("You: Noted: the list already fits that.");
  });

  it("never tells the tutor a message answered a question its writer hadn't seen yet", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    // Typed while the first outline is still being written: no card yet.
    app.engine.send(chatId, "Actually I use Python");
    let prompt = "";
    provider.scripts.push(async ({ input }) => {
      prompt = input.prompt;
      return "Python examples it is.";
    });
    await idle(app, chatId);
    expect(prompt).toContain("Their message: Actually I use Python");
    expect(prompt).not.toContain("You asked");
    expect(prompt).not.toContain("You told them");
  });

  it("stops repeating the card's question once a reply to it was answered", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith({ ...WORDS, replies: ["Almost nothing", "Most of it"] }));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const prompts: string[] = [];
    provider.scripts.push(async ({ input }) => {
      prompts.push(input.prompt);
      return "Then the list stays: Measure will skip what you hold.";
    });
    provider.scripts.push(async ({ input }) => {
      prompts.push(input.prompt);
      return "Motion fits under the second part.";
    });
    app.engine.send(chatId, "Most of it", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    app.engine.send(chatId, "add motion", { revision: 1, leftOut: [] });
    await idle(app, chatId);
    expect(prompts[0]).toContain("You asked:");
    expect(prompts[1]).not.toContain("You asked:");
    expect(prompts[1]).toContain(`You told them: ${WORDS.reading}`);
  });

  it("keeps a goal's own title when another goal already goes by its subject", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const first = app.engine.createGoal("Learn S");
    await idle(app, first);
    expect(app.repo.chat(first)!.title).toBe("Subject S");
    provider.scripts.push(outlineWith(WORDS));
    const second = app.engine.createGoal("Learn S again, the practical side");
    await idle(app, second);
    expect(app.repo.chat(second)!.title).toBe("Learn S again, the practical side");
  });

  it("fixes the brief at Start and leaves out an answer the learner stopped halfway", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ say, signal }) => {
      await say("Half of an answer about");
      await new Promise((r) => signal.addEventListener("abort", r));
      return "";
    });
    app.engine.send(chatId, "what about mobile?", { revision: 1, leftOut: [] });
    while (provider.prompts.length < 2) await new Promise((r) => setTimeout(r, 2));
    await new Promise((r) => setTimeout(r, 20));
    app.engine.cancel(chatId);
    await idle(app, chatId);
    expect(app.repo.undoneUserMessageIds(chatId).size).toBe(1);
    // What it had written stays in the chat, but not in the brief.
    expect(parts(app, chatId).some((p) => p.type === "text" && p.text.includes("Half of an answer"))).toBe(true);
    provider.scripts.push(async () => "");
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    const brief = app.repo.goal(goalId)!.outline!.brief!;
    expect(brief).toContain(`You: ${WORDS.reading} ${WORDS.question}`);
    expect(brief).not.toContain("Half of an answer");
    expect(brief).not.toContain("what about mobile");
  });

  it("follows the subject past a draft whose subject another goal had taken", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS, twoMilestones, "Subject taken"));
    const other = app.engine.createGoal("Learn the taken thing");
    await idle(app, other);
    provider.scripts.push(outlineWith(WORDS, twoMilestones, "Subject A"));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject A");
    provider.scripts.push(outlineWith({ reading: "Renamed." }, twoMilestones, "Subject taken"));
    app.engine.send(chatId, "call it the taken thing");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject A");
    provider.scripts.push(outlineWith({ reading: "Renamed again." }, twoMilestones, "Subject C"));
    app.engine.send(chatId, "call it Subject C");
    await idle(app, chatId);
    expect(app.repo.chat(chatId)!.title).toBe("Subject C");
  });

  it("counts a failed reply once its retry succeeds", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async () => {
      throw new Error("boom");
    });
    app.engine.send(chatId, "Mostly theory, please");
    await idle(app, chatId);
    provider.scripts.push(async () => "Theory it is: the list already leans that way.");
    app.engine.retry(chatId);
    await idle(app, chatId);
    let expandPrompt = "";
    provider.scripts.push(async ({ input }) => {
      expandPrompt = input.prompt;
      return "";
    });
    app.engine.startOutline(goalId, 1, ["a", "b"]);
    await idle(app, chatId);
    expect(expandPrompt).toContain("They: Mostly theory, please");
    expect(expandPrompt).toContain("You: Theory it is");
  });

  it("names existing goals by their subject once (migration 16), keeping titles the learner set and the sidebar order", async () => {
    const { app, provider, dir } = setup();
    const a = await treeGoal(app, provider, "Learn S, the long way round");
    await idle(app, a.chatId);
    const b = await treeGoal(app, provider, "Learn T", [milestone("t", "Tee")]);
    // As before this change: the chat still carries its cut-off first message; the other was renamed by the learner.
    app.repo.db.prepare("UPDATE chats SET title = ?, updated_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").run(autoTitle("Learn S, the long way round"), a.chatId);
    app.repo.renameChat(b.chatId, "My T");
    app.repo.db.exec("PRAGMA user_version = 15");
    const db = openDb(path.join(dir, "lati.db"));
    const title = (id: string) => db.prepare("SELECT title, updated_at FROM chats WHERE id = ?").get(id) as { title: string; updated_at: string };
    expect(title(a.chatId)).toEqual({ title: "The subject", updated_at: "2026-01-01T00:00:00.000Z" });
    expect(title(b.chatId).title).toBe("My T");
    db.close();
  });

  it("recaps outline cards, so a lost session still knows what it asked", async () => {
    const { app, provider } = setup();
    provider.scripts.push(outlineWith(WORDS));
    const chatId = app.engine.createGoal("Learn S");
    await idle(app, chatId);
    const recap = app.engine["recap"](app.repo.visibleMessages(chatId)) as string;
    expect(recap).toContain(`tutor outline: Subject S: Alpha, Beta. ${WORDS.reading} ${WORDS.question}`);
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
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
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
    while (provider.prompts.length === 0) await new Promise((r) => setTimeout(r, 2));
    expect(app.engine.anyBusy()).toBe(true);
    // No Antigravity in this build: the switch is refused either way; Claude to Claude is fine.
    await expect(app.handle("settings.save", { provider: "antigravity" })).rejects.toThrow();
    release();
    await idle(app, chatId);
    expect(app.engine.anyBusy()).toBe(false);
    expect((await app.handle("settings.save", { provider: "claude" })).provider).toBe("claude");
  });

  it("sends Claude's model and effort, and no model or effort for Antigravity", () => {
    const base = { tutorModel: "claude-opus-5-5", tutorEffort: "high", quickModel: "claude-haiku-5-5", quickEffort: "auto", claudeConnection: "auto", claudeProxyUrl: null, claudeProxyTokenSet: false, antigravityTutorThinking: "auto", antigravityQuickThinking: "low" } as const;
    expect(turnModel({ ...base, provider: "claude", antigravityTutorModel: "g", antigravityQuickModel: null }, "tutor")).toEqual({ model: "claude-opus-5-5", effort: "high" });
    expect(turnModel({ ...base, provider: "claude", antigravityTutorModel: "g", antigravityQuickModel: null }, "quick")).toEqual({ model: "claude-haiku-5-5" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: "g", antigravityQuickModel: null }, "tutor")).toEqual({ model: "g" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: "g", antigravityQuickModel: null }, "quick")).toEqual({ model: null, effort: "low" });
    expect(turnModel({ ...base, provider: "antigravity", antigravityTutorModel: null, antigravityQuickModel: null, antigravityTutorThinking: "medium" }, "tutor")).toEqual({ model: null, effort: "medium" });
  });
});
