import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

/** One reader, so notifications and requests arrive in stdout order: the delivery barrier depends on it. */

export interface AcpSpawn {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export class AcpRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | null,
    readonly kind: "request" | "exit" | "timeout" | "transport" | "signin",
  ) {
    super(message);
  }
}

export type IncomingMessage =
  | { type: "notification"; method: string; params: unknown }
  | { type: "request"; id: string | number; method: string; params: unknown };

interface ConnectionHandlers {
  onMessage(message: IncomingMessage): void;
  onForeignLine?(line: string): boolean;
  onExit?(error: AcpRpcError): void;
}

const MAX_LINE = 16 * 1024 * 1024;
const STDERR_TAIL = 4_000;

/** Keeps secrets out of text shown to the learner or logged. */
function redact(text: string): string {
  return text
    .replace(/([?&][^=\s&]*=)[^\s&"']+/g, "$1…")
    .replace(/\b(Bearer)\s+[\w.~+/-]+=*/gi, "$1 …")
    .replace(/\bya29\.[\w-]+/g, "…");
}

/** Signals a `detached` child's whole process group. */
export function signalGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

export class AcpConnection {
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: AcpRpcError) => void; timer: NodeJS.Timeout | null }>();
  private buffer = "";
  private stderrTail = "";
  private ended: AcpRpcError | null = null;
  private readonly exited: Promise<void>;

  constructor(
    spawnInput: AcpSpawn,
    private readonly handlers: ConnectionHandlers,
  ) {
    this.child = spawn(spawnInput.command, spawnInput.args, {
      cwd: spawnInput.cwd,
      env: spawnInput.env,
      stdio: ["pipe", "pipe", "pipe"],
      // Its own process group, so closing it reaches anything it started.
      detached: true,
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: string) => (this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL)));
    // A closed stdin (the agent exited) must not crash Lati.
    this.child.stdin.on("error", () => {});
    this.exited = new Promise((resolve) => {
      this.child.on("error", (error) => {
        this.end(new AcpRpcError(`Couldn't start ${spawnInput.command}: ${error.message}`, null, "exit"));
        resolve();
      });
      this.child.on("exit", (code, signal) => {
        this.end(new AcpRpcError(`The agent exited (${signal ?? `code ${code}`}).${this.stderrSuffix()}`, null, "exit"));
        resolve();
      });
    });
  }

  get isEnded(): boolean {
    return this.ended !== null;
  }

  private stderrSuffix(): string {
    const tail = redact(this.stderrTail.trim()).split("\n").slice(-6).join("\n");
    return tail ? `\n${tail}` : "";
  }

  request(method: string, params: unknown, timeoutMs: number | null = null): Promise<unknown> {
    if (this.ended) return Promise.reject(this.ended);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              reject(new AcpRpcError(`The agent didn't answer ${method} within ${Math.round(timeoutMs / 1000)} seconds.`, null, "timeout"));
            }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  respond(id: string | number, result: unknown): void {
    this.write({ jsonrpc: "2.0", id, result });
  }

  respondError(id: string | number, code: number, message: string): void {
    this.write({ jsonrpc: "2.0", id, error: { code, message } });
  }

  async kill(forceAfterMs = 500): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) return;
    this.child.stdin.end();
    signalGroup(this.child, "SIGTERM");
    const forced = setTimeout(() => signalGroup(this.child, "SIGKILL"), forceAfterMs);
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, forceAfterMs + 300))]);
    clearTimeout(forced);
  }

  private write(message: unknown): void {
    if (this.ended || !this.child.stdin.writable) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE) {
      this.fail(new AcpRpcError("The agent sent a protocol line that is too large.", null, "transport"));
      return;
    }
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1 && !this.ended) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, "");
      this.buffer = this.buffer.slice(newline + 1);
      if (line.trim()) this.onLine(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let message: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      if (this.handlers.onForeignLine?.(line)) this.fail(new AcpRpcError("Antigravity isn't signed in.", null, "signin"));
      return;
    }
    if (typeof message !== "object" || message === null) return;
    const hasId = typeof message.id === "number" || typeof message.id === "string";
    if (typeof message.method === "string") {
      if (hasId) this.handlers.onMessage({ type: "request", id: message.id as string | number, method: message.method, params: message.params });
      else this.handlers.onMessage({ type: "notification", method: message.method, params: message.params });
      return;
    }
    if (!hasId) return;
    const waiter = this.pending.get(Number(message.id));
    if (!waiter) return;
    this.pending.delete(Number(message.id));
    if (waiter.timer) clearTimeout(waiter.timer);
    if (message.error) {
      const code = typeof message.error.code === "number" ? message.error.code : -32603;
      waiter.reject(new AcpRpcError(typeof message.error.message === "string" ? message.error.message : "The agent reported an error.", code, "request"));
    } else {
      waiter.resolve(message.result);
    }
  }

  fail(error: AcpRpcError): void {
    this.end(error);
    void this.kill();
  }

  private end(error: AcpRpcError): void {
    if (this.ended) return;
    this.ended = error;
    for (const [id, waiter] of this.pending) {
      if (waiter.timer) clearTimeout(waiter.timer);
      waiter.reject(error);
      this.pending.delete(id);
    }
    this.handlers.onExit?.(error);
  }
}
