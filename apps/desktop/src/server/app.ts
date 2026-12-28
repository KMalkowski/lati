import { mkdirSync } from "node:fs";
import path from "node:path";
import { RpcInputs, type DeviceStatus, type RpcInput, type RpcMethod, type RpcOutputs, type ServerEvent } from "@lati/contracts";
import { type Antigravity, Provider, type ProviderService } from "@lati/providers";
import { Context, Effect, Layer, Option, Schedule, type Scope, Schema } from "effect";
import type { SecretStore } from "./connection.ts";
import { lockDataDir } from "./data-lock.ts";
import { openDb } from "./db.ts";
import { Engine } from "./engine.ts";
import { createHandlers, mayCall, type Caller, type Handlers, withoutHostDetails } from "./handlers.ts";
import { Prompts } from "./prompts.ts";
import { Repo } from "./repo.ts";
import type { Timing } from "./runner.ts";
import { Tutor } from "./tutor.ts";
import { goalView } from "./views.ts";
import type { VisualCheck } from "./visuals.ts";

export interface AppHost {
  pickFolder(title: string, defaultPath: string): Promise<string | null>;
  pickSaveFile(title: string, defaultName: string): Promise<string | null>;
  pickMaterial?(): Promise<{ name: string; text: string; truncated: boolean } | null>;
  devices?(input: RpcInput<"devices.control">): Promise<DeviceStatus>;
  homeDir: string;
  copyText?(text: string): void;
  secrets?: SecretStore;
  openExternal?(url: string): Promise<void>;
  /** Runs a tutor-written visual out of sight and lists what breaks. Without it, only the written rules are checked. */
  checkVisual?: VisualCheck;
}

export interface LatiOptions {
  dataDir: string;
  env: Promise<Record<string, string | undefined>>;
  host: AppHost;
  emit: (event: ServerEvent) => void;
  antigravity?: Antigravity;
}

export class Lati extends Context.Service<Lati, LatiApp>()("lati/desktop/Lati") {
  static layer(options: LatiOptions): Layer.Layer<Lati, never, Provider> {
    return Layer.effect(
      Lati,
      Effect.gen(function* () {
        const provider = yield* Provider;
        const server = yield* Effect.acquireRelease(
          Effect.sync(() => new LatiApp(options.dataDir, provider, options.env, options.host, options.emit, { antigravity: options.antigravity })),
          (opened) => opened.close(),
        );
        yield* server.boot();
        return Lati.of(server);
      }),
    );
  }
}

export class RpcError extends Schema.TaggedError<RpcError>()("RpcError", { message: Schema.String }) {}

export class LatiApp {
  readonly repo: Repo;
  readonly prompts: Prompts;
  readonly engine: Engine;
  readonly tutor: Tutor;
  private readonly clients = new Map<string, { app: LatiApp; emit: (event: ServerEvent) => void }>();

  constructor(
    readonly dataDir: string,
    private readonly claude: ProviderService,
    private readonly env: Promise<Record<string, string | undefined>>,
    private readonly host: AppHost,
    private readonly emit: (event: ServerEvent) => void,
    private readonly options: { timing?: Partial<Timing>; antigravity?: Antigravity; parent?: LatiApp } = {},
  ) {
    mkdirSync(dataDir, { recursive: true });
    this.unlock = lockDataDir(dataDir);
    try {
      this.repo = new Repo(openDb(path.join(dataDir, "lati.db")));
    } catch (error) {
      this.unlock();
      throw error;
    }
    this.prompts = new Prompts(this.repo);
    const { antigravity, timing, parent } = options;
    if (parent) {
      this.tutor = parent.tutor;
      this.engine = new Engine({ repo: this.repo, tutor: parent.tutor.clientRunner(), prompts: this.prompts, sessionsDir: path.join(dataDir, "sessions"), emit, timing, checkVisual: host.checkVisual });
      this.handlers = createHandlers({ dataDir, repo: this.repo, engine: this.engine, prompts: this.prompts, host, emit, tutor: this.tutor, client: true });
    } else {
      const broadcastProviders = (event: ServerEvent) => {
        emit(event);
        if (event.type === "providers.changed") for (const c of this.clients.values()) c.emit(event);
      };
      this.tutor = new Tutor({
        dataDir,
        repo: this.repo,
        claude,
        antigravity,
        env,
        secrets: host.secrets,
        openExternal: host.openExternal,
        emit: broadcastProviders,
        busy: () => this.anyBusy(),
        desktopAccess: true,
        onProviderSwitch: () => {
          const current = this.tutor.settings().provider;
          for (const c of this.clients.values()) c.app.syncProvider(current);
        },
        onAntigravitySignOut: () => {
          for (const c of this.clients.values()) c.app.repo.clearProviderSessions();
        },
      });
      this.engine = new Engine({ repo: this.repo, tutor: this.tutor, prompts: this.prompts, sessionsDir: path.join(dataDir, "sessions"), emit, timing, checkVisual: host.checkVisual });
      this.handlers = createHandlers({ dataDir, repo: this.repo, engine: this.engine, prompts: this.prompts, host, emit, tutor: this.tutor });
    }
  }

  /** Opens an isolated workspace for one paired browser, sharing only the host's provider and credentials. */
  openClient(id: string, emit: (event: ServerEvent) => void): LatiApp {
    const dir = path.join(this.dataDir, "clients", id);
    const child = new LatiApp(dir, this.claude, this.env, this.host, emit, { timing: this.options.timing, parent: this });
    child.syncProvider(this.tutor.settings().provider);
    child.recoverAll();
    this.clients.set(id, { app: child, emit });
    return child;
  }

  private syncProvider(provider: string): void {
    if (this.repo.savedSettings().clientProvider !== provider) {
      this.repo.clearProviderSessions();
      this.repo.saveSetting("clientProvider", provider);
    }
  }

  anyBusy(): boolean {
    if (this.engine.anyBusy()) return true;
    for (const c of this.clients.values()) if (c.app.engine.anyBusy()) return true;
    return false;
  }

  start(): void {
    this.recoverAll();
    Effect.runFork(this.tutor.refresh());
  }

  boot(): Effect.Effect<void, never, Scope.Scope> {
    return Effect.sync(() => this.recoverAll()).pipe(Effect.andThen(Effect.forkScoped(this.tutor.refresh())), Effect.asVoid);
  }

  private recoverAll(): void {
    this.engine.recover();
    this.repo.discardOrphanedPending();
  }

  close(): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      if (this.closing) return;
      this.closing = true;
      if (this.options.parent) {
        for (const [id, entry] of this.options.parent.clients) if (entry.app === this) this.options.parent.clients.delete(id);
      } else {
        for (const c of Array.from(this.clients.values())) yield* c.app.close();
        this.tutor.close();
      }
      const drained = yield* Effect.promise(() => this.engine.shutdown());
      const quiet = yield* Effect.sync(() => this.inflight === 0).pipe(
        Effect.repeat({ until: (done) => done, schedule: Schedule.spaced("25 millis") }),
        Effect.timeoutOption("2 seconds"),
      );
      this.engine.close();
      if (drained && Option.isSome(quiet)) {
        this.repo.db.close();
        this.unlock();
      }
      // SQLite is safe left open; closing it under a running step isn't.
      else console.warn("[lati] work still running at quit: leaving the database open");
    });
  }

  private readonly handlers: Handlers;
  private readonly unlock: () => void;
  private closing = false;
  private inflight = 0;

  handle<M extends RpcMethod>(method: M, raw: unknown, caller: Caller = "owner"): Promise<RpcOutputs[M]> {
    const call = Effect.gen({ self: this }, function* () {
      if (this.closing) return yield* new RpcError({ message: "Lati is closing." });
      // Own keys only, never inherited names such as `constructor`.
      const schema = Object.hasOwn(RpcInputs, method) ? RpcInputs[method] : undefined;
      if (!schema) return yield* new RpcError({ message: `Unknown method ${String(method)}` });
      if (!mayCall(caller, method)) return yield* new RpcError({ message: "Only the computer running Lati can do this." });
      const parsed = schema.safeParse(raw);
      if (!parsed.success) return yield* new RpcError({ message: parsed.error.issues.map((i) => i.message).join("; ") || "Invalid input." });
      this.inflight++;
      const run = async () => {
        try {
          return await this.handlers[method](parsed.data as RpcInput<M>, caller);
        } catch (error) {
          if (caller === "owner" || !(error instanceof Error)) throw error;
          throw new Error(withoutHostDetails(error.message), { cause: error });
        }
      };
      return yield* Effect.promise(run).pipe(Effect.ensuring(Effect.sync(() => this.inflight--)));
    });
    return Effect.runPromise(call);
  }

  goal(goalId: string) {
    return goalView(this.repo, goalId);
  }
}
