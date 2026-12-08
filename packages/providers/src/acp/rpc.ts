import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

/**
 * Newline-delimited JSON-RPC 2.0 over a child process's stdio: the transport the Agent Client Protocol uses. One reader
 * handles stdout line by line, so the agent's notifications and its requests reach `onMessage` in the order it wrote
 * them (the guarantee the delivery barrier rests on). Protocol-only: what the messages mean is the session's business.
 */

export interface AcpSpawn {
  command: string;
  args: string[];
  cwd: string;
  /** The child's complete environment (nothing is inherited). */
  env: Record<string, string>;
}

/** An error the agent answered with, or one the transport hit. */
export class AcpRpcError extends Error {
  constructor(
    message: string,
    /** JSON-RPC error code; null for transport failures (exit, timeout, bad output). */
    readonly code: number | null,
    readonly kind: "request" | "exit" | "timeout" | "transport" | "signin",
  ) {
    super(message);
  }
}

export type IncomingMessage =
  | { type: "notification"; method: string; params: unknown }
  | { type: "request"; id: string | number; method: string; params: unknown };

export interface ConnectionHandlers {
  /** Every notification and request from the agent, in stdout order. A request must be answered with `respond`. */
  onMessage(message: IncomingMessage): void;
  /** A raw stdout line that isn't JSON-RPC; return true to fail the connection with `signin` (a sign-in prompt). */
  onForeignLine?(line: string): boolean;
  onStderr?(chunk: string): void;
  /** The process ended (or couldn't start). Pending requests have already failed. */
  onExit?(error: AcpRpcError): void;
}

const MAX_LINE = 16 * 1024 * 1024;
const STDERR_TAIL = 4_000;

/** Removes things that look like secrets or long query strings from text shown to the learner or logged. */
export function redact(text: string): string {
  return text
    .replace(/([?&][^=\s&]*=)[^\s&"']+/g, "$1…")
    .replace(/\b(Bearer)\s+[\w.~+/-]+=*/gi, "$1 …")
    .replace(/\bya29\.[\w-]+/g, "…");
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
    this.child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-STDERR_TAIL);
      handlers.onStderr?.(chunk);
    });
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

  get pid(): number | undefined {
    return this.child.pid;
  }

  get isEnded(): boolean {
    return this.ended !== null;
  }

  /** The last lines the agent wrote to stderr, redacted, for error messages. */
  stderrSuffix(): string {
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

  /** Closes stdin, then SIGTERM to the group, then SIGKILL after `forceAfterMs`. Resolves once it's gone (or gave up). */
  async kill(forceAfterMs = 500): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null || this.child.pid === undefined) return;
    this.child.stdin.end();
    this.signal("SIGTERM");
    const forced = setTimeout(() => this.signal("SIGKILL"), forceAfterMs);
    await Promise.race([this.exited, new Promise((r) => setTimeout(r, forceAfterMs + 300))]);
    clearTimeout(forced);
  }

  private signal(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (pid === undefined) return;
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        this.child.kill(signal);
      } catch {
        // Already gone.
      }
    }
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

  /** Fails the connection (pending requests reject with `error`) and closes the process. */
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
