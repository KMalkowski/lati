import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import type { DeviceStatus, RpcMethod, ServerEvent } from "@lati/contracts";
import type { LatiApp } from "./app.ts";
import { VISUAL_FRAME_PATH, readVisualFrame, servedIndex, visualFrameHeaders } from "./visual-frame.ts";

// New desktop methods stay private until explicitly reviewed here.
const allowed = new Set<string>([
  "app.bootstrap", "study.library", "study.notes", "study.annotate", "study.summary", "study.review", "study.target", "study.preferences", "study.defaults", "study.finish",
  "chats.list", "chats.get", "chats.createGoal", "chats.createFree", "chats.createPractice", "chats.send", "chats.note",
  "chats.answerCard", "chats.nextProblem", "chats.cancel", "chats.retry", "chats.rename", "chats.delete", "chats.read",
  "recall.answer", "recall.later", "recall.dispute", "facts.get", "facts.delete",
  "asides.get", "asides.send", "cards.event", "cards.background", "cards.know", "cards.unknow",
  "goals.planAction", "goals.skipMeasure", "goals.startOutline", "goals.milestone",
  "goals.startCapstone", "goals.addMilestones", "goals.wrapUp", "goals.keepGoing",
  "graph.get", "graph.claim", "graph.search", "graph.planDelete", "graph.delete",
] satisfies RpcMethod[]);

const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const pair = z.object({ code: z.string().max(64), name: z.string().trim().min(1).max(48) }).strict();
const call = z.object({ method: z.string(), input: z.unknown() }).strict();
const types: Record<string, string> = {
  ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
  ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json",
};

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 512 * 1024) throw new Error("Too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
}

interface Workspace {
  app: LatiApp;
  streams: Set<ServerResponse>;
}

function publish(streams: Set<ServerResponse>, event: ServerEvent | null) {
  if (!streams.size) return;
  const line = JSON.stringify(event) + "\n";
  for (const stream of streams) {
    // Drop a stalled reader. A reconnect always reloads authoritative state.
    if (stream.writableLength > 1024 * 1024) stream.destroy();
    else stream.write(line);
  }
}

/** Loopback transport behind a private HTTPS reverse proxy. Identity comes only from a paired credential. */
export class RemoteServer {
  private readonly workspaces = new Map<string, Workspace>();
  private invitation: DeviceStatus["invite"] = null;
  private failures = 0;
  private readonly http = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    void this.request(req, res).catch(() => {
      if (!res.headersSent) json(res, 400, { error: "Could not read the request." });
      else res.destroy();
    });
  });
  private closed = false;
  private heartbeat?: NodeJS.Timeout;
  private readonly db;

  constructor(private readonly desktop: LatiApp, private readonly webDir: string, private readonly origin: string) {
    this.db = desktop.repo.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS paired_clients (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL)`);
  }

  async listen() {
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(0, "127.0.0.1", () => { this.http.off("error", reject); resolve(); });
    });
    this.heartbeat = setInterval(() => {
      for (const { streams } of this.workspaces.values()) publish(streams, null);
    }, 15_000);
    const address = this.http.address();
    if (!address || typeof address === "string") throw new Error("No local port available.");
    return address.port;
  }

  invite() {
    this.failures = 0;
    this.invitation = { code: randomBytes(8).toString("hex"), expires: Date.now() + 5 * 60_000 };
    return this.invitation;
  }

  cancel() { this.invitation = null; }

  get pending() {
    if (this.invitation && this.invitation.expires <= Date.now()) this.cancel();
    return this.invitation;
  }

  clients() {
    return this.db.prepare("SELECT id, name, created FROM paired_clients ORDER BY created DESC").all().map((row) => ({
      id: String(row.id), name: String(row.name), created: Number(row.created),
      connected: Boolean(this.workspaces.get(String(row.id))?.streams.size),
    }));
  }

  async revoke(id: string) {
    this.db.prepare("DELETE FROM paired_clients WHERE id=?").run(id);
    const workspace = this.workspaces.get(id);
    if (!workspace) return;
    this.workspaces.delete(id);
    for (const stream of workspace.streams) stream.end();
    await Effect.runPromise(workspace.app.close());
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.cancel();
    clearInterval(this.heartbeat);
    this.http.close();
    this.http.closeAllConnections();
    const apps = [...this.workspaces.values()];
    this.workspaces.clear();
    await Promise.all(apps.map(({ app }) => Effect.runPromise(app.close())));
  }

  private workspace(id: string) {
    const existing = this.workspaces.get(id);
    if (existing) return existing;
    const streams = new Set<ServerResponse>();
    const app = this.desktop.openClient(id, (event) => publish(streams, event));
    const workspace = { app, streams };
    this.workspaces.set(id, workspace);
    return workspace;
  }

  private async request(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    if (req.method === "GET") return this.staticFile(req.url ?? "", res);
    if (req.method !== "POST" || req.headers.origin !== this.origin || req.headers["content-type"] !== "application/json") {
      return json(res, 403, { error: "Access denied." });
    }
    const input = await body(req);
    if (this.closed) return res.destroy();
    if (req.url === "/pair") {
      const parsed = pair.safeParse(input);
      const pending = this.pending;
      if (!parsed.success || !pending || parsed.data.code !== pending.code) {
        if (++this.failures >= 10) this.cancel();
        return json(res, 403, { error: "Code invalid or expired. Create a new code on your Mac." });
      }
      this.cancel();
      const token = randomBytes(32).toString("base64url");
      this.db.prepare("INSERT INTO paired_clients VALUES (?,?,?,?)").run(randomUUID(), parsed.data.name, Date.now(), digest(token));
      return json(res, 200, { token, name: parsed.data.name });
    }
    const token = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "")?.[1];
    const row = token && this.db.prepare("SELECT id,name FROM paired_clients WHERE digest=?").get(digest(token));
    if (!row) return json(res, 401, { error: "Pair this browser with Lati on your Mac." });
    const id = String(row.id);
    if (req.url === "/session") return json(res, 200, { name: row.name });
    if (req.url === "/disconnect") {
      await this.revoke(id);
      return json(res, 200, { ok: true });
    }
    const { app, streams } = this.workspace(id);
    if (req.url === "/events") {
      if (streams.size >= 8) return json(res, 429, { error: "Too many open tabs." });
      res.writeHead(200, { "Content-Type": "application/x-ndjson", "X-Accel-Buffering": "no" });
      streams.add(res);
      res.on("close", () => streams.delete(res));
      res.write("null\n");
      return;
    }
    const parsed = call.safeParse(input);
    if (req.url !== "/rpc" || !parsed.success || !allowed.has(parsed.data.method)) {
      return json(res, 403, { ok: false, error: "This action is unavailable on a connected device." });
    }
    try {
      // Even no-op updates (mark read, cancel, rename) must reject stale or foreign thread ids.
      const args = parsed.data.input;
      if (args && typeof args === "object") {
        const ids = "chatIds" in args && Array.isArray(args.chatIds) ? args.chatIds : "chatId" in args ? [args.chatId] : [];
        if (ids.length > 5000 || ids.some((key) => typeof key !== "string" || !app.repo.chat(key))) {
          return json(res, 404, { ok: false, error: "Thread not found." });
        }
      }
      const value = await app.handle(parsed.data.method as RpcMethod, args);
      if (this.workspaces.get(id)?.app === app) json(res, 200, { ok: true, value });
      else json(res, 401, { ok: false, error: "Device disconnected." });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const safe = message.length < 240 && !/[/\\]|SQLITE|SQL error|constraint failed/i.test(message);
      json(res, 400, { ok: false, error: safe && message ? message : "Could not complete this action." });
    }
  }

  private async staticFile(url: string, res: ServerResponse) {
    if (url === "/" || url === "/index.html") {
      const html = await readFile(path.join(this.webDir, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(servedIndex(html).replace("<head>", '<head><meta name="lati-client" content="remote"><link rel="manifest" href="/lati.webmanifest"><link rel="apple-touch-icon" href="/lati.png">'));
      return;
    }
    if (url === VISUAL_FRAME_PATH) {
      const frame = await readVisualFrame(this.webDir).catch(() => null);
      if (!frame) return json(res, 404, {});
      res.writeHead(200, visualFrameHeaders(true));
      res.end(frame);
      return;
    }
    const mime = types[path.extname(url)];
    if (!mime || !/^\/(?:assets\/)?[a-zA-Z0-9_-]+\.[a-z0-9]+$/.test(url)) return json(res, 404, {});
    try {
      const bytes = await readFile(path.join(this.webDir, url.slice(1)));
      if (url.startsWith("/assets/")) res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
      res.writeHead(200, { "Content-Type": mime });
      res.end(bytes);
    } catch { json(res, 404, {}); }
  }
}
