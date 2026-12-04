import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Card, ProviderStatus, ServerEvent } from "@lati/contracts";
import type { ProviderAdapter, ProviderEvent, TurnInput } from "@lati/providers";
import { describe, expect, it } from "vitest";
import { LatiApp } from "./app.ts";
import { nowIso } from "./db.ts";
import { planDelete } from "./graph-delete.ts";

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

/** The scope step for a subject of one area: it's picked at once, so the goal goes straight on to drafting. */
const mapOne = async ({ call }: { call: (name: string, args: unknown) => Promise<string> }) => {
  await call("set_scope", { subject: "The subject", areas: [{ id: "main", name: "The whole of it", line: "Everything this goal is about." }], suggested: ["main"] });
  return "";
};

/** A new goal whose subject maps to one area: the scripts queued for it start at drafting. */
function startGoal(app: LatiApp, provider: FakeProvider, text: string): string {
  provider.scripts.unshift(mapOne);
  return app.engine.createGoal(text);
}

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
    const draft: Script = async ({ call }) => {
      await call("search_claims", { query: "packets routing" });
      const res = await call("add_draft_tree", {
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
      // Lati names the first click: the middle of the chain, never the target.
      expect(res).toContain(`claimIds ["${id("Packets")}"]`);
      expect(res).toContain("without listing the ideas");
      return "This goal is about how data finds its way. A few quick questions first.";
    };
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
    provider.scripts.push(draft, measureA);

    const chatId = startGoal(app, provider, "Understand how routing works");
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
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Claim to teach now");
      expect(input.prompt).toContain("placed: rely on it");
      await call("ask", { kind: "predict", question: "Guess: how does a packet find its way?", claimIds: [id("Routing")] });
      return "";
    });
    app.engine.startTeaching(goalId, null);
    await idle(app, chatId);

    // Routing is the target: its lesson ends with no card, and its check comes in its own step.
    const checkStep = (question: string): Script => async ({ call, input }) => {
      expect(input.prompt).toContain("Ask its check now");
      await call("ask", { kind: "check", question, claimIds: [id("Routing")], modelSolution: "hop by hop" });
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
      await call("propose_premise", { claimId: id("Routing"), name: "Addresses", statement: "Every packet carries a destination address." });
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
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["t"],
        claims: [{ key: "t", name: "X", statement: "X is a thing that holds." }],
        edges: [],
      });
      throw new Error("provider crashed");
    });
    const chatId = startGoal(app, provider, "Learn X");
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
        await call("add_draft_tree", {
          targets: ["t"],
          claims: [
            { key: "t", name: "Y", statement: "Y holds always." },
            { key: "b", name: "YBase", statement: "Y's base holds always." },
          ],
          edges: [{ premise: "b", claim: "t" }],
        });
        return "";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Y?", claimIds: [ids2(app, chatId).YBase!], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = startGoal(app, provider, "Learn Y");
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
    provider.scripts.push(
      async ({ call }) => {
        await call("add_draft_tree", {
          targets: ["t"],
          claims: [
            { key: "t", name: "Z", statement: "Z always holds." },
            { key: "b", name: "ZBase", statement: "Z's base always holds." },
          ],
          edges: [{ premise: "b", claim: "t" }],
        });
        return "Draft.";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does Z's base hold?", claimIds: [ids2(app, chatId).ZBase!], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = startGoal(app, provider, "Learn Z");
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
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["k"], claims: [{ key: "k", existingId: known.id }], edges: [] });
      return "It rests on something you know.";
    });
    const chatId = startGoal(app, provider, "Learn K");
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
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["p"], claims: [{ key: "p", name: "Photons", statement: "Light comes in photons." }], edges: [] });
      pendingId = app.repo.pendingClaimIds().values().next().value!;
      await gate;
      throw new Error("first chat fails");
    });
    const first = startGoal(app, provider, "Learn photons");
    await new Promise((r) => setTimeout(r, 20));
    provider.scripts.push(async ({ call }) => {
      expect(await call("search_claims", { query: "photons light" })).toContain("No similar claims");
      await expect(
        call("add_draft_tree", { targets: ["p"], claims: [{ key: "p", existingId: pendingId }], edges: [] }),
      ).rejects.toThrow(/No existing claim/);
      return "Which part of light?";
    });
    const second = startGoal(app, provider, "Learn light");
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
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Both?", claimIds: [byName.Top, byName.Base], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await expect(call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Top?", claimIds: [byName.Top], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await expect(call("ask", { kind: "probe", question: "Top in words?", claimIds: [byName.Top], modelSolution: "Yes" })).rejects.toThrow(/this claim alone/);
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Base?", claimIds: [byName.Base], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = startGoal(app, provider, "Learn top");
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
    const chatId = startGoal(app, provider, "Learn the target");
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
        await call("add_draft_tree", {
          targets: ["t"],
          claims: [
            { key: "t", name: "W", statement: "W always holds." },
            { key: "b", name: "WBase", statement: "W's base always holds." },
          ],
          edges: [{ premise: "b", claim: "t" }],
        });
        return "Draft.";
      },
      async ({ call }) => {
        await call("ask", { kind: "measure", choices: ["Yes", "No", "Not sure it applies"], question: "Does W's base hold?", claimIds: [ids2(app, chatId).WBase!], modelSolution: "Yes" });
        return "";
      },
    );
    const chatId = startGoal(app, provider, "Learn W");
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
    const chatId = startGoal(app, provider, "Learn light");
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
      expect(res).toContain("Ask the next \"Where you are\" question about this claim alone");
      await call("ask", measureCard(res.match(/\[([0-9A-Z]{26})\] Packets/)![1]!));
      return "";
    });
    const chatId = startGoal(app, provider, "Understand routing");
    await idle(app, chatId);
    // The map, then the draft (which asks the first question itself): no measuring job in between.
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
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", {
        targets: ["t"],
        claims: [{ key: "t", name: "History", statement: "ARPANET first linked four sites in 1969." }, { key: "b", existingId: reused.id }],
        edges: [{ premise: "b", claim: "t" }],
      });
      return "Your goal rests on the history of the network.";
    });
    provider.scripts.push(async () => "");
    const chatId = startGoal(app, provider, "The internet");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    const history = app.repo.goalClaims(goalId).map((r) => r.claimId).find((id) => id !== reused.id)!;
    provider.scripts.length = 0;
    // The words go to the scope step, which maps it again (one area: picked at once); then the plan is rebuilt.
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("Change of scope: just how packets move");
      await call("set_scope", { subject: "How packets move", areas: [{ id: "packets", name: "Packets", line: "How data is split and sent." }], suggested: ["packets"] });
      return "";
    });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: ["t"], claims: [{ key: "t", name: "Packets", statement: "All internet data travels in packets." }], edges: [] });
      return "Your goal rests on packets.";
    });
    provider.scripts.push(async () => "");
    await app.handle("goals.rescope", { goalId, text: "just how packets move" });
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.scope!.subject).toBe("How packets move");
    expect(app.repo.claim(history)).toBeNull();
    expect(app.repo.claim(reused.id)).not.toBeNull();
    expect(app.repo.claims(app.repo.goalClaims(goalId).map((r) => r.claimId)).map((c) => c.name)).toEqual(["Packets"]);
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
    provider.scripts.push(async ({ call }) => {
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
    provider.scripts.push(async ({ call }) => {
      const res = await call("grade", { cardId: probe.id, verdict: "wrong" });
      expect(res).toContain("Next claim");
      expect(res).toContain(`[${g.a.id}]`);
      await call("ask", { kind: "predict", question: "Guess why A holds?", claimIds: [g.a.id] });
      return "";
    });
    app.engine.answerCard(g.chat.id, probe.id, answer(4, "No idea really, a guess."));
    await idle(app, g.chat.id);
    expect(app.goal(g.goal.id)!.plan.find((p) => p.claim.id === g.a.id)!.placed).toBe(false);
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

describe("the subject's areas: map, pick, build, and what reached means", () => {
  const UX = {
    subject: "UI/UX design for developers",
    areas: [
      { id: "hierarchy", name: "Hierarchy & spacing", line: "What's noticed first and what belongs together." },
      { id: "type", name: "Typography", line: "Sizes, weights and line height that read well." },
      { id: "color", name: "Color", line: "A palette with one accent and readable contrast." },
      { id: "components", name: "Components & states", line: "Buttons, inputs and their hover, focus and error states." },
    ],
    suggested: ["hierarchy", "type", "color"],
  };
  const mapUx = async ({ call, say }: { call: (n: string, a: unknown) => Promise<string>; say: (t: string) => Promise<void> }) => {
    await say("Let me split this subject into its parts.");
    await call("set_scope", UX);
    return "";
  };
  const scopeParts = (app: LatiApp, chatId: string) => app.repo.messages(chatId).flatMap((m) => m.parts).filter((p) => p.type === "scope");
  const texts = (app: LatiApp, chatId: string) => app.repo.messages(chatId).flatMap((m) => m.parts).flatMap((p) => (p.type === "text" ? [p.text] : []));

  it("maps the subject first and waits for the learner to pick, with nothing of the map's prose shown", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("Map the subject with set_scope");
      await expect(call("set_scope", { ...UX, areas: [...UX.areas, UX.areas[0]] })).rejects.toThrow(/own id/);
      await expect(call("set_scope", { ...UX, suggested: ["nope"] })).rejects.toThrow(/aren't areas/);
      return mapUx({ call, say: async () => {} });
    });
    const chatId = app.engine.createGoal("i want my apps to look like someone with taste designed them");
    await idle(app, chatId);
    const goal = app.repo.goal(app.repo.chat(chatId)!.goalId!)!;
    expect([goal.stage, goal.scopeRevision, goal.scope!.confirmedAt]).toEqual(["draft", 1, null]);
    expect(scopeParts(app, chatId)).toMatchObject([{ revision: 1, subject: UX.subject, suggested: UX.suggested }]);
    expect(texts(app, chatId).some((t) => t.includes("split this subject"))).toBe(false);
    // Waiting on the learner: no Continue.
    expect(app.engine.resumable(chatId)).toBeNull();
  });

  it("shows the scope step's answer when it maps nothing (a question, or a side question while picking)", async () => {
    const { app, provider } = setup();
    provider.scripts.push(async () => "Which part of physics: mechanics or electricity?");
    const chatId = app.engine.createGoal("learn physics");
    await idle(app, chatId);
    expect(texts(app, chatId)).toContain("Which part of physics: mechanics or electricity?");
    expect(app.repo.goal(app.repo.chat(chatId)!.goalId!)!.scope).toBeNull();
  });

  it("builds the plan for the picked areas: one target each, with its skill; notes before the tree never show", async () => {
    const { app, provider } = setup();
    provider.scripts.push(mapUx);
    const chatId = app.engine.createGoal("make my apps look designed");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // Picking is checked: a bad set, a stale card.
    await expect(app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["nope"] })).rejects.toThrow(/one to three/);
    await expect(app.handle("goals.confirmScope", { goalId, revision: 0, areaIds: ["type"] })).rejects.toThrow(/changed; pick again/);
    provider.scripts.push(async ({ call, say, input }) => {
      expect(input.prompt).toContain("Typography");
      expect(input.prompt).toContain("Components & states");
      await say("Existing link runs the other way; I'll drop it.");
      const claims = [
        { key: "t", name: "Type scale", statement: "Readable type uses a few sizes from one ratio, with weight and line height doing the rest." },
        { key: "c", name: "Component states", statement: "Every control shows its hover, focus, disabled and error states distinctly." },
        { key: "p", name: "Ratios", statement: "A ratio scale multiplies each size by the same factor." },
      ];
      const edges = [{ premise: "p", claim: "t" }];
      await expect(call("add_draft_tree", { targets: [{ key: "t", area: "type", canDo: "Set text with a scale" }], claims, edges })).rejects.toThrow(/No target covers these picked areas: components/);
      await expect(call("add_draft_tree", { targets: [{ key: "t", area: "color", canDo: "x x x" }, { key: "c", area: "components", canDo: "y y y" }], claims, edges })).rejects.toThrow(/wasn't picked/);
      await call("add_draft_tree", {
        targets: [
          { key: "t", area: "type", canDo: "Set a screen's text with a few sizes from one scale" },
          { key: "c", area: "components", canDo: "Design a control's every state" },
        ],
        claims,
        edges,
      });
      await say("This goal is about type and the states of controls. A few quick questions first.");
      return "";
    });
    provider.scripts.push(async () => "");
    await app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["type", "components"] });
    // A repeat of the same pick is fine; another pick isn't.
    await app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["type", "components"] });
    await expect(app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["color"] })).rejects.toThrow(/Already building/);
    await idle(app, chatId);
    const view = app.goal(goalId)!;
    const targets = view.plan.filter((p) => p.role === "target");
    expect(targets.map((t) => [t.area, t.canDo]).toSorted()).toEqual([
      ["components", "Design a control's every state"],
      ["type", "Set a screen's text with a few sizes from one scale"],
    ]);
    expect(texts(app, chatId).some((t) => t.includes("runs the other way"))).toBe(false);
    expect(texts(app, chatId).some((t) => t.includes("A few quick questions"))).toBe(true);
  });

  it("lets a typed message pick, map again, or just get an answer while the areas wait", async () => {
    const { app, provider } = setup();
    provider.scripts.push(mapUx);
    const chatId = app.engine.createGoal("make my apps look designed");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    // A question: answered, the card stays.
    provider.scripts.push(async () => "Color covers palettes, contrast and dark mode.");
    app.engine.send(chatId, "what does color cover?");
    await idle(app, chatId);
    expect(texts(app, chatId)).toContain("Color covers palettes, contrast and dark mode.");
    expect(app.repo.goal(goalId)!.scopeRevision).toBe(1);
    // A different map: a new card at a new revision; the old one goes stale.
    provider.scripts.push(async ({ call, input }) => {
      expect(input.prompt).toContain("drop color, add accessibility");
      await call("set_scope", { ...UX, areas: [...UX.areas.filter((a) => a.id !== "color"), { id: "a11y", name: "Accessibility", line: "Contrast, focus and keyboard use." }], suggested: ["type", "a11y"] });
      return "";
    });
    app.engine.send(chatId, "drop color, add accessibility");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.scopeRevision).toBe(2);
    expect(scopeParts(app, chatId).map((p) => p.type === "scope" && p.revision)).toEqual([1, 2]);
    // A pick in words: confirmed when the step commits, and the plan is built.
    provider.scripts.push(async ({ call }) => {
      await expect(call("confirm_scope", { areaIds: ["zzz"] })).rejects.toThrow(/aren't area ids/);
      await call("confirm_scope", { areaIds: ["type"] });
      return "";
    });
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: [{ key: "t", area: "type", canDo: "Set text with one scale" }], claims: [{ key: "t", name: "Type scale", statement: "Readable type uses a few sizes from one ratio." }], edges: [] });
      return "";
    });
    provider.scripts.push(async () => "");
    app.engine.send(chatId, "just typography, go");
    await idle(app, chatId);
    expect(app.repo.goal(goalId)!.scope!.chosen).toEqual(["type"]);
    expect(app.repo.goalClaims(goalId).length).toBe(1);
  });

  it("can't end a confirmed draft on a question, and drops a build for a scope that changed", async () => {
    const { app, provider } = setup();
    provider.scripts.push(mapUx);
    const chatId = app.engine.createGoal("make my apps look designed");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async () => "Do you mean web or mobile?", async () => "Still asking: web or mobile?");
    await app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["type"] });
    await idle(app, chatId);
    // It needed a tree: the step failed (Retry), with the follow-up asked.
    expect(provider.prompts.at(-1)).toContain("add_draft_tree");
    expect(app.engine.resumable(chatId)?.kind).toBe("retry");
    // A build queued for an older revision does nothing.
    app.repo.updateGoal(goalId, { scopeRevision: 5 });
    const before = provider.prompts.length;
    app.engine.retry(chatId);
    await idle(app, chatId);
    expect(provider.prompts.length).toBe(before);
  });

  it("changing the scope reopens the same areas to pick again, keeping the goal's line", async () => {
    const { app, provider } = setup();
    provider.scripts.push(mapUx);
    const chatId = app.engine.createGoal("make my apps look designed");
    await idle(app, chatId);
    const goalId = app.repo.chat(chatId)!.goalId!;
    provider.scripts.push(async ({ call }) => {
      await call("add_draft_tree", { targets: [{ key: "t", area: "type", canDo: "Set text with one scale" }], claims: [{ key: "t", name: "Type scale", statement: "Readable type uses a few sizes from one ratio." }], edges: [] });
      return "";
    });
    provider.scripts.push(async () => "");
    await app.handle("goals.confirmScope", { goalId, revision: 1, areaIds: ["type"] });
    await idle(app, chatId);
    app.repo.updateGoal(goalId, { lineId: "LINE".padEnd(26, "0") });
    await app.handle("goals.rescope", { goalId, text: "" });
    const goal = app.repo.goal(goalId)!;
    expect([goal.stage, goal.scopeRevision, goal.scope!.chosen, goal.scope!.confirmedAt, goal.lineId]).toEqual(["draft", 2, [], null, "LINE".padEnd(26, "0")]);
    expect(scopeParts(app, chatId).at(-1)).toMatchObject({ revision: 2, subject: UX.subject });
    expect(app.repo.goalClaims(goalId)).toEqual([]);
  });

  it("frames a finished goal: how each skill was shown, the subject's areas, and the next area as a goal in the same line", async () => {
    const { app } = setup();
    const chat = app.repo.insertChat("goal", "Type and color");
    const goal = app.repo.insertGoal(chat.id, "Type and color");
    app.repo.setChatGoal(chat.id, goal.id);
    const mk = (name: string) => app.repo.insertClaim({ name, statement: `${name} holds here.`, jobId: null });
    const [t, c] = [mk("Type scale"), mk("Palette")];
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.addGoalClaim(goal.id, c.id, "target", 0, null);
    app.repo.setTargetSkill(goal.id, t.id, "type", "Set text with one scale");
    app.repo.setTargetSkill(goal.id, c.id, "color", "Build a palette");
    app.repo.updateGoal(goal.id, { scope: { ...UX, chosen: ["type", "color"], confirmedAt: nowIso() }, scopeRevision: 1 });
    await new Promise((r) => setTimeout(r, 5));
    app.repo.insertEvidence({ claimId: t.id, type: "checked_correct", confidence: 5, chatId: chat.id, goalId: goal.id, cardKind: "check", written: true, note: null, jobId: null });
    app.repo.insertEvidence({ claimId: c.id, type: "self_reported", confidence: null, chatId: chat.id, goalId: goal.id, note: "I know this", jobId: null });
    app.repo.updateGoal(goal.id, { stage: "done" });
    app.repo.insertMessage(chat.id, "system", [{ type: "notice", tone: "progress", text: "Goal reached." }]);
    // A later miss in Practice doesn't change how it was shown.
    await new Promise((r) => setTimeout(r, 5));
    app.repo.insertEvidence({ claimId: t.id, type: "missed", confidence: 4, chatId: null, goalId: null, cardKind: "problem", written: true, note: null, jobId: null });
    const outcome = app.goal(goal.id)!.outcome!;
    expect(outcome.skills.map((s) => [s.skill, s.how])).toEqual([
      ["Set text with one scale", "written"],
      ["Build a palette", "self"],
    ]);
    expect(outcome.areas.map((a) => [a.id, a.mark])).toEqual([
      ["hierarchy", "open"],
      ["type", "here"],
      ["color", "here"],
      ["components", "open"],
    ]);
    // The next area: a goal in the same line, waiting on its area card (no mapping step).
    const next = await app.handle("goals.nextInLine", { goalId: goal.id, areaId: "components" });
    const g2 = app.repo.goal(app.repo.chat(next.chatId)!.goalId!)!;
    expect([g2.stage, g2.lineId, g2.scope!.suggested, g2.scopeRevision]).toEqual(["draft", goal.id, ["components"], 1]);
    expect(scopeParts(app, next.chatId)).toHaveLength(1);
    expect(app.repo.chat(next.chatId)!.title).toBe("UI/UX design for developers: Components & states");
    // Its card shows what the line already reached.
    expect(app.goal(g2.id)!.reachedInLine.toSorted()).toEqual(["color", "type"]);
  });

  it("maps a finished goal from before areas on request, with nothing placed", async () => {
    const { app, provider } = setup();
    const chat = app.repo.insertChat("goal", "Old goal");
    const goal = app.repo.insertGoal(chat.id, "Old goal");
    app.repo.setChatGoal(chat.id, goal.id);
    app.repo.updateGoal(goal.id, { stage: "done" });
    provider.scripts.push(async ({ input, call }) => {
      expect(input.prompt).toContain("A goal the learner finished");
      await call("set_scope", UX);
      return "";
    });
    await app.handle("goals.mapSubject", { goalId: goal.id });
    await idle(app, chat.id);
    const scope = app.repo.goal(goal.id)!.scope!;
    expect([scope.chosen, scope.suggested, scope.confirmedAt !== null]).toEqual([[], [], true]);
    expect(scopeParts(app, chat.id)).toHaveLength(0);
    expect(app.goal(goal.id)!.outcome!.areas.every((a) => a.mark === "open")).toBe(true);
    await expect(app.handle("goals.mapSubject", { goalId: goal.id })).rejects.toThrow(/already mapped/);
  });

  it("clears a target's due check when it's marked known", async () => {
    const { app } = setup();
    const chat = app.repo.insertChat("goal", "Learn T");
    const goal = app.repo.insertGoal(chat.id, "Learn T");
    app.repo.setChatGoal(chat.id, goal.id);
    const t = app.repo.insertClaim({ name: "T", statement: "T holds here.", jobId: null });
    app.repo.addGoalClaim(goal.id, t.id, "target", 0, null);
    app.repo.updateGoal(goal.id, { stage: "teach", startDate: nowIso(), checkDue: t.id, currentClaimId: t.id });
    await app.handle("goals.planAction", { goalId: goal.id, claimId: t.id, action: "know" });
    expect(app.repo.goal(goal.id)!.checkDue).toBeNull();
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
