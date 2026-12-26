import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ServerEvent } from "@lati/contracts";
import { depthsFromTargets, evidenceForVerdict, normalizeStatement } from "@lati/learning-core";
import type { Antigravity, ProviderService, TurnLimits } from "@lati/providers";
import { Effect } from "effect";
import { afterEach } from "vitest";
import { LatiApp, type AppHost } from "./app.ts";
import { nowIso, openDb } from "./db.ts";
import type { Timing } from "./runner.ts";
import { Repo } from "./repo.ts";

export const LIMITS: TurnLimits = { stallMs: 60_000, turnMs: 60_000, quickMs: 60_000 };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  // Newest first, so a directory goes only once the databases in it are closed.
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** A directory that's removed after the test. */
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface AppOptions {
  dir?: string;
  env?: Promise<Record<string, string | undefined>>;
  emit?: (event: ServerEvent) => void;
  timing?: Partial<Timing>;
  secrets?: NonNullable<AppHost["secrets"]>;
  antigravity?: Antigravity;
}

export const testHost = (dir: string): AppHost => ({ homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null });

const holders = new Map<string, LatiApp>();

/** An app that's closed after the test. Opening its folder again stands for a restart after a crash, which frees the lock. */
export function openApp(provider: ProviderService, { dir = tempDir(), env = Promise.resolve({}), emit = () => {}, timing, secrets, antigravity }: AppOptions = {}): LatiApp {
  holders.get(dir)?.["unlock"]();
  const app = new LatiApp(dir, provider, env, { ...testHost(dir), ...(secrets ? { secrets } : {}) }, emit, { ...(timing ? { timing } : {}), ...(antigravity ? { antigravity } : {}) });
  holders.set(dir, app);
  cleanups.push(async () => {
    await Effect.runPromise(app.close());
    if (app.repo.db.isOpen) app.repo.db.close();
  });
  return app;
}

export function openRepo(): Repo {
  const db = openDb(path.join(tempDir(), "lati.db"));
  cleanups.push(() => db.close());
  return new Repo(db);
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (done()) return;
    await sleep(2);
  }
  throw new Error("it never happened");
}

/** Waits for a chat's running and queued jobs. */
export const idle = (app: LatiApp, chatId: string) => until(() => !app.engine.jobState(chatId) && app.engine.queued(chatId) === 0);

export interface TreeSeed {
  title?: string;
  /** Where the first milestone stands: its questions, or being taught. "done": every milestone reached, the goal closed. */
  at: "measure" | "teach" | "done";
  /** The first is the one being learned. Each one's key is its name. */
  milestones?: string[];
  /** Each idea and what it sits directly under, in draft order. An idea already in the graph is reused. */
  ideas?: Record<string, string[]>;
}

export const statementOf = (name: string) => `${name} holds here.`;

/** A started tree goal, written straight to the database: nothing is queued. */
export function seedTree(repo: Repo, { milestones = ["T"], ideas = {}, at, title = `Learn ${milestones[0]}` }: TreeSeed) {
  const chatId = repo.insertChat("goal", title).id;
  const goalId = repo.insertGoal(chatId, title).id;
  repo.setChatGoal(chatId, goalId);

  const ids: Record<string, string> = {};
  const owned = new Set<string>();
  for (const name of [...milestones, ...Object.keys(ideas)]) {
    const existing = repo.committedClaimByNorm(normalizeStatement(statementOf(name)));
    ids[name] = existing?.id ?? repo.insertClaim({ name, statement: statementOf(name), jobId: null }).id;
    if (!existing) owned.add(name);
  }
  const edges = Object.entries(ideas).flatMap(([idea, unders]) => unders.map((under) => ({ premiseId: ids[idea]!, claimId: ids[under]! })));
  for (const e of edges) repo.insertEdge(e.premiseId, e.claimId, null);

  const all = Object.values(ids);
  const branches = milestones.map((name) => ({ root: ids[name]!, depths: depthsFromTargets([ids[name]!], all, edges) }));
  const startedAt = nowIso();
  for (const [order, name] of milestones.entries()) {
    const id = ids[name]!;
    repo.addGoalClaim(goalId, id, "target", 0, null);
    repo.setBranch(goalId, id, id, owned.has(name));
    repo.setMilestone(goalId, id, { milestoneOrder: order, ...(at === "done" ? { expanded: true, reachedAt: startedAt } : {}) });
  }
  for (const name of Object.keys(ideas)) {
    const branch = branches.find((b) => b.depths.has(ids[name]!)) ?? branches[0]!;
    repo.addGoalClaim(goalId, ids[name]!, "draft", branch.depths.get(ids[name]!) ?? 1, null);
    repo.setBranch(goalId, ids[name]!, branch.root, owned.has(name));
  }

  const first = ids[milestones[0]!]!;
  repo.updateGoal(goalId, {
    outline: {
      subject: title,
      capstone: null,
      milestones: milestones.map((name) => ({ key: name, name, statement: statementOf(name), canDo: `Use ${name}`, preview: [`${name}: one part`, `${name}: another part`], after: [], claimId: ids[name]! })),
      startedAt,
      startedRevision: 1,
    },
    outlineRevision: 1,
    ...(at === "done" ? { stage: "done", closedReason: "reached", closedAt: startedAt } : { stage: "teach", currentMilestoneId: first }),
  });
  if (at !== "done") repo.setMilestone(goalId, first, { expanded: true, measureFrom: startedAt, attemptFrom: startedAt });
  if (at === "teach") endQuestions(repo, goalId);
  return { chatId, goalId, ids };
}

/** The current milestone's questions are over: what the learner answers from here on is teaching. */
export function endQuestions(repo: Repo, goalId: string): void {
  repo.setMilestone(goalId, repo.goal(goalId)!.currentMilestoneId!, { measuredAt: nowIso() });
}

/** One more idea in the current milestone's branch. `proposedFor`: the claim it was proposed as a missing premise of. */
export function addIdea(repo: Repo, goalId: string, name: string, { under, depth = 1, proposedFor = null }: { under: string[]; depth?: number; proposedFor?: string | null }): string {
  const { id } = repo.insertClaim({ name, statement: statementOf(name), jobId: null });
  for (const claimId of under) repo.insertEdge(id, claimId, null);
  repo.addGoalClaim(goalId, id, "draft", depth, null, proposedFor);
  repo.setBranch(goalId, id, repo.goal(goalId)!.currentMilestoneId!, true);
  return id;
}

/** An answer already graded: in this goal, for the milestone being learned, or (null) somewhere else. */
export function addAnswer(repo: Repo, goalId: string | null, claimId: string, cardKind: "measure" | "probe" | "check" | "problem", verdict: "correct" | "wrong"): void {
  const goal = goalId === null ? null : repo.goal(goalId)!;
  repo.insertEvidence({
    claimId,
    type: evidenceForVerdict(cardKind, verdict),
    confidence: 5,
    chatId: goal?.chatId ?? null,
    goalId,
    cardKind,
    targetId: goal?.currentMilestoneId ?? null,
    note: null,
    jobId: null,
  });
}
