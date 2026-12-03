import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Card, ProviderStatus, ServerEvent } from "@lati/contracts";
import type { ProviderAdapter, ProviderEvent, TurnInput } from "@lati/providers";
import { describe, expect, it } from "vitest";
import { LatiApp } from "./app.ts";

/** One scripted provider turn: may say text and call tools in order; the returned text comes last. */
type Script = (turn: {
  input: TurnInput;
  call: (name: string, args: unknown) => Promise<string>;
  say: (text: string) => Promise<void>;
}) => Promise<string>;

class FakeProvider implements ProviderAdapter {
  readonly id = "claude" as const;
  scripts: Script[] = [];
  prompts: string[] = [];

  async detect(): Promise<ProviderStatus> {
    return { id: "claude", name: "Fake", installed: true, version: "test", path: "/fake", authenticated: true, message: null };
  }

  async *runTurn(input: TurnInput): AsyncIterable<ProviderEvent> {
    this.prompts.push(input.prompt);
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
    void script({ input, call, say: (text) => push({ type: "text", text }) }).then(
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

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-test-"));
  const provider = new FakeProvider();
  const events: ServerEvent[] = [];
  const app = new LatiApp(
    dir,
    provider,
    Promise.resolve({}),
    { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null },
    (e) => events.push(e),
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

const ids = (app: LatiApp, goalId: string) => {
  const byName = new Map(app.repo.claims(app.repo.goalClaims(goalId).map((r) => r.claimId)).map((c) => [c.name, c.id]));
  return (name: string) => byName.get(name)!;
};

const ids2 = (app: LatiApp, chatId: string) =>
  Object.fromEntries(app.repo.claims(app.repo.goalClaims(app.repo.chat(chatId)!.goalId!).map((r) => r.claimId)).map((c) => [c.name, c.id])) as Record<string, string>;

const answer = (confidence: number, text = "because…") => ({
  text,
  choice: null,
  confidence,
  reasoning: "my reasoning",
  dontKnow: false,
});

describe("engine: the learning loop", () => {
  it("drafts, measures top-down, plans, teaches with a premise proposal, and reaches the goal", async () => {
    const { app, provider } = setup();
    const draft: Script = async ({ call }) => {
      await call("search_claims", { query: "packets routing" });
      await call("add_draft_tree", {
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
      return "Your goal rests on packets and bits.";
    };
    let goalId = "";
    let id: (n: string) => string = () => "";
    const measureT: Script = async ({ call }) => {
      await expect(call("ask", { kind: "measure", question: "What does a router do?", claimIds: [id("Routing")], modelSolution: "Yes" })).rejects.toThrow(/choices/);
      // Two options make a coin flip; repeated ones aren't real options.
      await expect(call("ask", { kind: "measure", question: "What does a router do?", choices: ["Forwards", "Stores"], claimIds: [id("Routing")], modelSolution: "Yes" })).rejects.toThrow(/three or four/);
      await expect(call("ask", { kind: "measure", question: "What does a router do?", choices: ["Forwards", "Forwards ", "Stores"], claimIds: [id("Routing")], modelSolution: "Yes" })).rejects.toThrow(/three or four/);
      await expect(call("ask", { kind: "measure", question: "What does a router do?", choices: ["Yes.", "Yes", "No"], claimIds: [id("Routing")], modelSolution: "Yes" })).rejects.toThrow(/three or four/);
      await expect(call("ask", { kind: "measure", question: "What does a router do?", choices: ["Forwards", "Stores", "Drops"], claimIds: [id("Routing")] })).rejects.toThrow(/modelSolution/);
      await expect(call("ask", { kind: "measure", question: "What does a router do?", choices: ["Forwards", "Stores", "Drops"], claimIds: [id("Routing")], modelSolution: "  " })).rejects.toThrow(/modelSolution/);
      // Signs and operators make choices different, even when the words match.
      await call("ask", { kind: "measure", choices: ["Forwards it hop by hop", "Sends it straight to the receiver", "Stores it until asked", "Forwards it hop by hop?"], question: "What does a router do?", claimIds: [id("Routing")], modelSolution: "Forwards hop by hop" });
      return "";
    };
    provider.scripts.push(draft, measureT);

    const { chatId } = { chatId: app.engine.createGoal("Understand how routing works") };
    goalId = app.repo.chat(chatId)!.goalId!;
    // The draft commits, then Measure starts automatically. Resolve ids once the draft exists.
    id = (n) => ids(app, goalId)(n);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("measure");
    expect(lastCard(app, chatId).kind).toBe("measure");
    expect(provider.prompts[1]).toContain("Still to measure");

    // Wrong on the target → measure its premise next.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("Packets");
      await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "How does data travel?", claimIds: [id("Packets")], modelSolution: "Yes" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);

    // Right (and sure) on Packets → Bits is skipped; Measure is done.
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Measuring is complete");
      await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "One more?", claimIds: [id("Routing")], modelSolution: "Yes" })).rejects.toThrow(/Measuring is complete/);
      return "You know packets; routing is new.";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("plan");
    const plan = app.goal(goalId)!;
    expect(plan.plan.filter((p) => p.needed && p.status === "unknown").map((p) => p.claim.name)).toEqual(["Routing"]);
    expect(plan.plan.find((p) => p.claim.name === "Bits")!.needed).toBe(false);

    // Start teaching: predict, then three missed checks → propose a premise.
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Claim to teach now");
      await call("ask", { kind: "predict", question: "Guess: how does a packet find its way?", claimIds: [id("Routing")] });
      return "";
    });
    app.engine.startTeaching(goalId, null);
    await idle(app, chatId);

    provider.scripts.push(async ({ call }) => {
      await expect(call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" })).rejects.toThrow(/Predictions aren't graded/);
      await expect(call("ask", { kind: "check", question: "Check 1", claimIds: [id("Routing")] })).rejects.toThrow(/Teach before you check/);
      return "";
    }, async ({ call, say }) => {
      await say("Each router reads the destination and hands the packet one hop closer. Nobody plans the whole route.");
      await call("ask", { kind: "check", question: "Check 1", claimIds: [id("Routing")], modelSolution: "hop by hop" });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, { ...answer(3), confidence: null });
    await idle(app, chatId);

    for (const n of [1, 2]) {
      provider.scripts.push(async ({ call, say }) => {
        const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
        expect(res).toContain("Not held yet");
        await say("Your answer assumes a central map of the network. There isn't one; each hop decides locally.");
        await call("ask", { kind: "check", question: `Check ${n + 1}`, claimIds: [id("Routing")] });
        return "";
      });
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }

    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      expect(res).toContain("propose_premise");
      await say("Something underneath is missing: how a router even knows where a packet is going.");
      await expect(call("ask", { kind: "check", question: "too early", claimIds: [id("Routing")] })).rejects.toThrow(/propose_premise first/);
      await call("propose_premise", { claimId: id("Routing"), name: "Addresses", statement: "Every packet carries a destination address." });
      await call("ask", { kind: "check", question: "What does a packet carry?", claimIds: [id("Addresses")] });
      return "";
    });
    app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(3));
    await idle(app, chatId);
    expect(app.repo.goalClaims(goalId).find((r) => r.claimId === id("Addresses"))!.role).toBe("remediation");

    // Premise learned → back to Routing; then Routing held → goal reached.
    provider.scripts.push(async ({ call, say }) => {
      const res = await call("grade", { cardId: lastCard(app, chatId).id, verdict: "correct" });
      expect(res).toContain("Routing");
      await say("With an address on every packet, each router can pick the next hop by looking it up.");
      await call("ask", { kind: "check", question: "Now routing?", claimIds: [id("Routing")] });
      return "";
    });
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
    // Known claims entered the practice schedule.
    expect(app.repo.schedule(id("Routing"))).not.toBeNull();
    expect(app.repo.schedule(id("Packets"))).not.toBeNull();
  });

  it("discards pending graph writes when a job fails", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["t"],
        claims: [{ key: "t", name: "X", statement: "X is a thing that holds." }],
        edges: [],
      });
      throw new Error("provider crashed");
    });
    const chatId = app.engine.createGoal("Learn X");
    await idle(app, chatId);
    expect(app.repo.claimCount()).toBe(0);
    expect(app.repo.db.prepare("SELECT count(*) AS n FROM claims").get()).toEqual({ n: 0 });
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("draft");
    const notices = app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "notice");
    expect(notices.at(-1)).toMatchObject({ tone: "warning" });
  });

  it("sends one follow-up when a required tool is missing", async () => {
    const { app, provider } = setup();
    provider.scripts.push(
      async () => "Here is a tree in prose instead.",
      async ({ input, call }) => {
        expect(input.prompt).toContain("without calling add_draft_tree");
        await call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "Y", statement: "Y holds always." }], edges: [] });
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Y?", claimIds: [app.repo.goalClaims(app.repo.chat(chatId)!.goalId!)[0]!.claimId], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = app.engine.createGoal("Learn Y");
    await idle(app, chatId);
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("measure");
  });

  it("accepts a clarifying question instead of a draft", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async () => "Which part of physics: mechanics or electricity?");
    const chatId = app.engine.createGoal("learn physics");
    await idle(app, chatId);
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("draft");
    expect(provider.scripts.length).toBe(0);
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
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "Z", statement: "Z always holds." }], edges: [] });
        return "Draft.";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does Z hold?", claimIds: [app.repo.goalClaims(app.repo.chat(chatId)!.goalId!)[0]!.claimId], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = app.engine.createGoal("Learn Z");
    await idle(app, chatId);
    const card = lastCard(app, chatId);
    const zId = card.claimIds[0]!;

    provider.scripts.push(async ({ call }) => {
      await call("grade", { cardId: card.id, verdict: "correct" });
      throw new Error("provider exited");
    });
    app.engine.answerCard(chatId, card.id, answer(5));
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBeNull();
    expect(app.repo.evidence(zId)).toHaveLength(0);
    expect(app.repo.providerSession(chatId)).toBeNull();

    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("<recap>");
      const res = await call("grade", { cardId: card.id, verdict: "correct" });
      expect(res).toContain("Measuring is complete");
      return "You hold it.";
    });
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(app.repo.findCard(chatId, card.id)!.card.verdict).toBe("correct");
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.stage).toBe("plan");
  });

  it("skips stages with nothing to do", async () => {
    const { app, provider } = setup();
    const known = app.repo.insertClaim({ name: "K", statement: "K is already known.", jobId: null });
    app.repo.insertEvidence({ claimId: known.id, type: "checked_correct", confidence: 5, chatId: null, goalId: null, note: null, jobId: null });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["k"], claims: [{ key: "k", existingId: known.id }], edges: [] });
      return "It rests on something you know.";
    });
    const chatId = app.engine.createGoal("Learn K");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // Measure had nothing to ask: straight to Plan, no agent call.
    expect(app.repo.goal(goalId)!.stage).toBe("plan");
    app.engine.startTeaching(goalId, null);
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.stage).toBe("done");
    expect(provider.scripts).toHaveLength(0);
  });

  it("keeps one chat's pending claims invisible to another", async () => {
    const { app, provider } = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let pendingId = "";
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["p"], claims: [{ key: "p", name: "Photons", statement: "Light comes in photons." }], edges: [] });
      pendingId = app.repo.pendingClaimIds().values().next().value!;
      await gate;
      throw new Error("first chat fails");
    });
    const first = app.engine.createGoal("Learn photons");
    await new Promise((r) => setTimeout(r, 20));
    provider.scripts.push(async ({ call }) => {
      expect(await call("search_claims", { query: "photons light" })).toContain("No similar claims");
      await expect(
        call("add_draft_tree", { targets: ["p"], claims: [{ key: "p", existingId: pendingId }], edges: [] }),
      ).rejects.toThrow(/No existing claim/);
      return "Which part of light?";
    });
    const second = app.engine.createGoal("Learn light");
    await idle(app, second);
    release();
    await idle(app, first);
    expect(app.repo.claimCount()).toBe(0);
  });

  it("only lets a card speak for the claims the rules allow", async () => {
    const { app, provider } = setup();
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", {
          targets: ["t"],
          claims: [
            { key: "t", name: "Top", statement: "The top claim holds." },
            { key: "b", name: "Base", statement: "The base claim holds." },
          ],
          edges: [{ premise: "b", claim: "t" }],
        });
        return "Draft.";
      },
      async ({ call }) => {
        const byName = ids2(app, chatId);
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Both?", claimIds: [byName.Top, byName.Base], modelSolution: "Yes" })).rejects.toThrow(/current list/);
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Top?", claimIds: [byName.Top], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = app.engine.createGoal("Learn top");
    await idle(app, chatId);
    expect(lastCard(app, chatId).kind).toBe("measure");
  });

  it("after a proposed premise is held, returns to the original claim, not another ready branch", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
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
      return "Draft.";
    });
    // Measure: target wrong, then both leaves wrong.
    const measure = (name: string): Script => async ({ call }) => {
      await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: `Do you know ${name}?`, claimIds: [ids2(app, chatId)[name]!], modelSolution: "Yes" });
      return "";
    };
    const gradeThen = (next: string | null): Script => async ({ call }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      if (next) await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: `Do you know ${next}?`, claimIds: [ids2(app, chatId)[next]!], modelSolution: "Yes" });
      return "";
    };
    provider.scripts.push(measure("Target"));
    const chatId = app.engine.createGoal("Learn the target");
    await idle(app, chatId);
    for (const next of ["LeafX", "LeafZ", null]) {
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
        await call("ask", { kind: "check", question: "Check X again", claimIds: [id.LeafX!] });
        return "";
      });
      app.engine.answerCard(chatId, lastCard(app, chatId).id, answer(5));
      await idle(app, chatId);
    }
    let pId = "";
    provider.scripts.push(async ({ call, say }) => {
      await call("grade", { cardId: lastCard(app, chatId).id, verdict: "wrong" });
      await call("propose_premise", { claimId: id.LeafX!, name: "PremiseP", statement: "Premise P holds." });
      pId = ids2(app, chatId).PremiseP!;
      await say("Underneath X there is P. Here is P, explained from the ground up.");
      await call("ask", { kind: "check", question: "Check P", claimIds: [pId] });
      return "";
    });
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
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "W", statement: "W always holds." }], edges: [] });
        return "Draft.";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does W hold?", claimIds: [ids2(app, chatId).W!], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = app.engine.createGoal("Learn W");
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
      await call("grade", { cardId: card.id, verdict: "correct" });
      return "Held.";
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

  it("after a prediction, the job has to end on a check", async () => {
    const { app, provider } = setup();
    const a = app.repo.insertClaim({ name: "A", statement: "A holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn A");
    const goal = app.repo.insertGoal(chat.id, "Learn A");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, a.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: a.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call }) => {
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
    app.repo.updateGoal(goal.id, { stage: "plan" });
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
    app.repo.updateGoal(goal.id, { stage: "plan" });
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
    app.repo.updateGoal(goal.id, { stage: "plan" });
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
      const pId = app.repo.goalClaims(goal.id).find((r) => r.role === "remediation")!.claimId;
      await say("Underneath X there is P. Here is P, explained from the ground up.");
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
      await say("We'll come back to P. Now X, stated as an assumption on P for now.");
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
    provider.scripts.push(async ({ input }) => {
      await new Promise<void>((resolve) => input.signal.addEventListener("abort", () => resolve()));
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
    provider.scripts.push(async ({ call }) => {
      await expect(
        call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "Fast light", statement: "light   travels FAST" }], edges: [] }),
      ).rejects.toThrow(/already exists/);
      return "Which part of light?";
    });
    const chatId = app.engine.createGoal("Learn light");
    await idle(app, chatId);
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
    provider.scripts.push(async ({ call }) => {
      await expect(call("ask", measureCard("x"))).rejects.toThrow(/Submit the draft tree first/);
      const res = await call("add_draft_tree", {
        targets: ["t"],
        claims: [
          { key: "t", name: "Routing", statement: "Routers forward packets hop by hop toward their destination." },
          { key: "a", name: "Packets", statement: "All internet data travels in packets." },
        ],
        edges: [{ premise: "a", claim: "t" }],
      });
      expect(res).toContain("ask the first measure question");
      await call("ask", measureCard(res.match(/\[([0-9A-Z]{26})\] Routing/)![1]!));
      return "";
    });
    const chatId = app.engine.createGoal("Understand routing");
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(1);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect(goal.stage).toBe("measure");
    expect(app.engine.openCardId(chatId)).toBe(lastCard(app, chatId).id);
  });

  it("records \"I don't know\" while measuring at once, and asks the next question", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("I don't know");
      expect(input.prompt).not.toContain("Grade it first");
      await call("ask", measureCard(claims[1]!.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    // Graded by code, before any tutor turn.
    expect(app.repo.findCard(chat.id, lastCard(app, chat.id).id)!.card.verdict).toBe("wrong");
    expect(app.repo.measuredSet(goal.id).has(claims[0]!.id)).toBe(true);
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([claims[1]!.id]);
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
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["t"],
        claims: [{ key: "t", name: "History", statement: "ARPANET first linked four sites in 1969." }, { key: "b", existingId: reused.id }],
        edges: [{ premise: "b", claim: "t" }],
      });
      return "Your goal rests on the history of the network.";
    });
    provider.scripts.push(async () => "");
    const chatId = app.engine.createGoal("The internet");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    const history = app.repo.goalClaims(goalId).map((r) => r.claimId).find((id) => id !== reused.id)!;
    provider.scripts.length = 0;
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Change of scope: just how packets move");
      await call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "Packets", statement: "All internet data travels in packets." }], edges: [] });
      return "Your goal rests on packets.";
    });
    provider.scripts.push(async () => "");
    await app.handle("goals.rescope", { goalId, text: "just how packets move" });
    await idle(app, chatId);
    expect(app.repo.claim(history)).toBeNull();
    expect(app.repo.claim(reused.id)).not.toBeNull();
    expect(app.repo.claims(app.repo.goalClaims(goalId).map((r) => r.claimId)).map((c) => c.name)).toEqual(["Packets"]);
    // The question budget starts over for the new scope.
    expect(app.repo.goal(goalId)!.measureFrom).not.toBeNull();
  });

  it("confirms a big idea picked right with no reason before skipping everything under it", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toMatch(/confirm it/i);
      await expect(call("ask", measureCard(claims[1]!.id))).rejects.toThrow(/Confirm only/);
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 4, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    // Not recorded until confirmed (skipping now would leave its branch on the plan), and measuring isn't over.
    expect(app.repo.measuredSet(goal.id).has(claims[0]!.id)).toBe(false);
    expect(app.repo.goal(goal.id)!.stage).toBe("measure");
    const firstPick = app.repo.messages(chat.id).flatMap((m) => m.parts).find((p) => p.type === "card" && p.card.verdict === "correct");
    expect(firstPick?.type === "card" && firstPick.card.unconfirmed).toBe(true);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).toContain("Measuring is complete");
      return "You hold the main idea.";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 4, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
    // Confirmed: the earlier card no longer says "not counted yet".
    const cards = app.repo.messages(chat.id).flatMap((m) => m.parts).flatMap((p) => (p.type === "card" ? [p.card] : []));
    expect(cards.some((c) => c.unconfirmed)).toBe(false);
  });

  it("doesn't spend a question confirming a guess", async () => {
    const { app, provider } = setup();
    const { chat, claims } = measuringGoal(app);
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      expect(res).not.toMatch(/confirm/i);
      await call("ask", measureCard(claims[1]!.id));
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 2, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).claimIds).toEqual([claims[1]!.id]);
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

  it("holds back a lucky pick on the last question too, leaving its branch on the plan", async () => {
    const { app, provider } = setup();
    const { chat, goal, claims } = measuringGoal(app);
    // Five questions already asked (and missed) on other ideas; the sixth is about the target.
    for (let i = 0; i < 5; i++) {
      app.repo.insertMessage(chat.id, "tutor", [{ type: "card", card: { id: `Q${i}`.padEnd(26, "0"), kind: "measure", claimIds: [claims[3]!.id], question: "Q?", choices: ["a", "b", "c"], answer: null, verdict: "wrong", feedback: null, modelSolution: "a" } }]);
    }
    provider.scripts.push(async ({ call }) => {
      await call("ask", measureCard(claims[0]!.id));
      return "";
    });
    app.engine["enqueue"](chat.id, { type: "continue" });
    await idle(app, chat.id);
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: lastCard(app, chat.id).id, verdict: "correct" });
      // No question left to confirm it: the tutor is told it isn't counted, and isn't asked for another question.
      expect(res).toMatch(/Not counted/);
      expect(res).not.toMatch(/ask one more/i);
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: "This", confidence: 5, reasoning: "", dontKnow: false });
    await idle(app, chat.id);
    expect(app.repo.measuredSet(goal.id).has(claims[0]!.id)).toBe(false);
    expect(app.repo.goal(goal.id)!.stage).toBe("plan");
    expect(lastCard(app, chat.id).unconfirmed).toBe(true);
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
    app.repo.insertEvidence({ claimId: claims[0]!.id, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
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

  it("lets a learner skip a prediction, and asks the tutor to explain directly", async () => {
    const { app, provider } = setup();
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.insertEvidence({ claimId: t.id, type: "checked_wrong", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "measure", note: null, jobId: null });
    app.repo.updateGoal(goal.id, { stage: "plan" });
    provider.scripts.push(async ({ call }) => {
      await call("ask", { kind: "predict", question: "What would happen?", claimIds: [t.id] });
      return "";
    });
    app.engine.startTeaching(goal.id, null);
    await idle(app, chat.id);
    provider.scripts.push(async ({ input, say, call }) => {
      expect(input.prompt).toContain("skipped the prediction");
      expect(input.prompt).toContain("Explain it directly");
      await say("Here is T, explained from what you already hold, step by step.");
      await call("ask", { kind: "check", question: "Check T", claimIds: [t.id] });
      return "";
    });
    app.engine.answerCard(chat.id, lastCard(app, chat.id).id, { text: "", choice: null, confidence: null, reasoning: "", dontKnow: true });
    await idle(app, chat.id);
    expect(lastCard(app, chat.id).kind).toBe("check");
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
