import { mkdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  RpcInputs,
  type ProviderStatus,
  type RpcInput,
  type RpcMethod,
  type RpcOutputs,
  type ServerEvent,
  type Settings,
} from "@lati/contracts";
import { firstSchedule } from "@lati/learning-core";
import type { ProviderAdapter } from "@lati/providers";
import { openDb, transaction } from "./db.ts";
import { Engine } from "./engine.ts";
import { importLearnHarness } from "./import-learnharness.ts";
import { Prompts } from "./prompts.ts";
import { Repo } from "./repo.ts";
import { chatView, claimDetail, goalView, graphView } from "./views.ts";

export const DEFAULT_SETTINGS: Settings = { tutorModel: "claude-sonnet-5-5" };

export interface AppHost {
  /** Opens a folder picker; null when cancelled. */
  pickFolder(title: string, defaultPath: string): Promise<string | null>;
  /** Opens a save dialog; null when cancelled. */
  pickSaveFile(title: string, defaultName: string): Promise<string | null>;
  homeDir: string;
}

/** The local server: one per app. The Electron main process wires it to IPC. */
export class LatiApp {
  readonly repo: Repo;
  readonly prompts: Prompts;
  readonly engine: Engine;
  private providers: ProviderStatus[] = [];

  constructor(
    readonly dataDir: string,
    private readonly provider: ProviderAdapter,
    private readonly env: Promise<Record<string, string | undefined>>,
    private readonly host: AppHost,
    private readonly emit: (event: ServerEvent) => void,
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.repo = new Repo(openDb(path.join(dataDir, "lati.db")));
    this.prompts = new Prompts(this.repo);
    this.engine = new Engine({
      repo: this.repo,
      provider,
      prompts: this.prompts,
      sessionsDir: path.join(dataDir, "sessions"),
      emit,
      env: () => this.env,
      settings: () => this.settings(),
    });
  }

  /** Recover before the renderer can start new jobs; provider detection runs in the background. */
  start(): void {
    this.engine.recover();
    this.repo.discardOrphanedPending();
    void this.refreshProviders();
  }

  settings(): Settings {
    return this.repo.settings(DEFAULT_SETTINGS);
  }

  async refreshProviders(): Promise<ProviderStatus[]> {
    this.providers = [await this.provider.detect(await this.env)];
    this.emit({ type: "providers.changed" });
    return this.providers;
  }

  async handle<M extends RpcMethod>(method: M, raw: unknown): Promise<RpcOutputs[M]> {
    const schema = RpcInputs[method];
    if (!schema) throw new Error(`Unknown method ${String(method)}`);
    const input = schema.parse(raw) as RpcInput<M>;
    return (await this.dispatch(method, input)) as RpcOutputs[M];
  }

  private async dispatch(method: RpcMethod, input: unknown): Promise<unknown> {
    const repo = this.repo;
    const engine = this.engine;
    switch (method) {
      case "app.bootstrap":
        return {
          providers: this.providers,
          settings: this.settings(),
          chats: repo.listChats(),
          practice: repo.practiceSummary(new Date().toISOString()),
          claimCount: repo.claimCount(),
          dataDir: this.dataDir,
        };
      case "providers.refresh":
        return this.refreshProviders();
      case "chats.list":
        return repo.listChats();
      case "chats.get": {
        const { chatId } = input as RpcInput<"chats.get">;
        return chatView(repo, engine, chatId);
      }
      case "chats.createGoal":
        return { chatId: engine.createGoal((input as RpcInput<"chats.createGoal">).text) };
      case "chats.createFree":
        return { chatId: engine.createFree() };
      case "chats.createPractice":
        return { chatId: engine.createPractice() };
      case "chats.send": {
        const { chatId, text } = input as RpcInput<"chats.send">;
        engine.send(chatId, text);
        return { ok: true };
      }
      case "chats.answerCard": {
        const { chatId, cardId, answer } = input as RpcInput<"chats.answerCard">;
        engine.answerCard(chatId, cardId, answer);
        return { ok: true };
      }
      case "chats.nextProblem":
        engine.nextProblem((input as RpcInput<"chats.nextProblem">).chatId);
        return { ok: true };
      case "chats.cancel":
        engine.cancel((input as RpcInput<"chats.cancel">).chatId);
        return { ok: true };
      case "chats.retry":
        engine.retry((input as RpcInput<"chats.retry">).chatId);
        return { ok: true };
      case "chats.rename": {
        const { chatId, title } = input as RpcInput<"chats.rename">;
        repo.renameChat(chatId, title);
        this.emit({ type: "chats.changed" });
        this.emit({ type: "chat.changed", chatId });
        return { ok: true };
      }
      case "chats.delete": {
        const { chatId } = input as RpcInput<"chats.delete">;
        if (!repo.chat(chatId)) throw new Error("Chat not found.");
        // Undo the running job's pending writes in the same breath as the delete.
        engine.cancel(chatId);
        const running = engine.jobState(chatId);
        transaction(repo.db, () => {
          if (running) repo.discardJob(running.id, "cancelled", null);
          repo.deleteChat(chatId);
        });
        const sessions = path.join(this.dataDir, "sessions");
        const dir = path.resolve(sessions, chatId);
        if (path.dirname(dir) === path.resolve(sessions)) await rm(dir, { recursive: true, force: true });
        this.emit({ type: "chats.changed" });
        this.emit({ type: "graph.changed" });
        return { ok: true };
      }
      case "goals.planAction": {
        const { goalId, claimId, action } = input as RpcInput<"goals.planAction">;
        const goal = repo.goal(goalId);
        if (!goal) throw new Error("Goal not found.");
        if (!repo.goalClaims(goalId).some((r) => r.claimId === claimId)) throw new Error("That claim isn't in this goal.");
        if (action === "know") {
          // "I know this" makes the claim known, so it enters Practice, which tests it later.
          transaction(repo.db, () => {
            repo.insertEvidence({ claimId, type: "self_reported", confidence: null, chatId: goal.chatId, goalId, note: "I know this", jobId: null });
            if (!repo.schedule(claimId)) {
              const first = firstSchedule(new Date());
              repo.setSchedule(claimId, first.step, first.dueAt);
            }
          });
          if (goal.stage === "teach") engine.claimRetired(goal.chatId, claimId);
        } else if (action === "unknow") {
          // Undo "I know this": remove the tap itself, and its Practice slot unless something verified it.
          transaction(repo.db, () => {
            repo.deleteSelfReports(goalId, claimId);
            repo.unscheduleIfUnverified(claimId);
          });
        } else {
          repo.logGoalChange(goalId, claimId, action === "park" ? "parked" : "unparked", null);
          // Setting aside the claim being taught retires its open card and moves on.
          if (action === "park" && goal.stage === "teach") engine.claimRetired(goal.chatId, claimId);
        }
        this.emit({ type: "chat.changed", chatId: goal.chatId });
        this.emit({ type: "graph.changed" });
        return { ok: true };
      }
      case "goals.start": {
        const { goalId, endDate } = input as RpcInput<"goals.start">;
        engine.startTeaching(goalId, endDate);
        return { ok: true };
      }
      case "graph.get":
        return graphView(repo, (input as RpcInput<"graph.get">).goalId, (input as RpcInput<"graph.get">).claimId ?? null);
      case "graph.claim":
        return claimDetail(repo, (input as RpcInput<"graph.claim">).claimId);
      case "graph.search":
        return repo.searchClaims((input as RpcInput<"graph.search">).query, 20);
      case "import.learnHarness": {
        let dir = (input as RpcInput<"import.learnHarness">).path;
        if (!dir) {
          dir = await this.host.pickFolder(
            "Choose your LearnHarness data folder",
            path.join(this.host.homeDir, "Library", "Application Support", "LearnHarness", "data"),
          );
          if (!dir) return null;
        }
        const result = await importLearnHarness(repo, dir);
        this.emit({ type: "graph.changed" });
        return result;
      }
      case "prompts.list":
        return this.prompts.list();
      case "prompts.save": {
        const { id, body } = input as RpcInput<"prompts.save">;
        return this.prompts.save(id, body);
      }
      case "prompts.reset":
        return this.prompts.reset((input as RpcInput<"prompts.reset">).id);
      case "settings.save": {
        for (const [k, v] of Object.entries(input as RpcInput<"settings.save">)) repo.saveSetting(k, v);
        return this.settings();
      }
      case "data.export": {
        const file = await this.host.pickSaveFile("Export Lati data", `lati-export-${new Date().toISOString().slice(0, 10)}.json`);
        if (!file) return null;
        await writeFile(file, JSON.stringify(this.exportAll(), null, 2));
        return { path: file };
      }
    }
  }

  /** Whole graph and history as one JSON file (backup before sync exists). */
  exportAll(): Record<string, unknown> {
    const tables = ["claims", "edges", "claim_sources", "claim_edits", "evidence", "schedule", "goals", "goal_claims", "goal_log", "chats", "messages", "prompts", "settings", "imports"];
    const out: Record<string, unknown> = { app: "lati", format: 1, exportedAt: new Date().toISOString() };
    for (const t of tables) out[t] = this.repo.db.prepare(`SELECT * FROM ${t} WHERE ${t === "claims" || t === "edges" || t === "evidence" || t === "claim_sources" || t === "goal_claims" || t === "goal_log" ? "job_id IS NULL" : "1"}`).all();
    return out;
  }

  /** For tests and the goal view outside a chat. */
  goal(goalId: string) {
    return goalView(this.repo, goalId);
  }
}
