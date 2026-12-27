import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import type { ServerEvent } from "@lati/contracts";
import type { Caller } from "./handlers.ts";
import { VISUAL_FRAME_PATH, readVisualFrame, servedIndex, visualFrameHeaders } from "./visual-frame.ts";
import { SESSION_MS, type WebAccess } from "./web-access.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
const COOKIE = "lati_session";
/** An IPv4 address or .local name, never a public domain name, so DNS rebinding can't pass. */
const LAN_HOST = /^(\d{1,3}(\.\d{1,3}){3}|[a-z0-9-]+\.local)(:\d+)?$/i;

const signInPage = (error: string | null): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><meta name="color-scheme" content="light dark" /><title>Lati</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; min-height: 100vh; margin: 0; display: grid; place-items: center; background: light-dark(#fbfbf9, #121211); color: light-dark(#1b1b19, #eeeeea); }
form { width: min(320px, calc(100vw - 32px)); }
h1 { font-size: 24px; margin: 0 0 4px; }
p { margin: 0 0 20px; }
input, button { box-sizing: border-box; width: 100%; font: inherit; padding: 12px; border-radius: 10px; }
input { margin: 6px 0 12px; font-size: 22px; letter-spacing: 0.08em; text-align: center; border: 1px solid light-dark(#8a8a84, #77776f); background: light-dark(#fff, #1c1c1a); color: inherit; }
button { border: 0; background: #3a5bd9; color: #fff; font-weight: 600; }
.error { color: light-dark(#b3261e, #ff9d94); }
</style></head><body><form method="post" action="/access/sign-in">
<h1>Sign in to Lati</h1><p>On the computer running Lati, run <code>npm run web:code</code> in its folder to get a code.</p>
${error ? `<p class="error" role="alert">${error}</p>` : ""}
<label for="code">Code</label><input id="code" name="code" autocomplete="one-time-code" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="20" required autofocus />
<button>Sign in</button></form></body></html>`;

const MAX_BODY = 5 * 1024 * 1024;
const MAX_BACKLOG = 4 * 1024 * 1024;
/** Keeps idle event streams open through proxies. */
const PING_MS = 20_000;

export interface WebServerOptions {
  distDir: string;
  /** Trusted without sign-in: this computer, or a proxy on it that decides who gets in. */
  origins: string[];
  /** Tunnelled requests come from 127.0.0.1 like this computer's own, so they get a server where every browser signs in. */
  publicOrigin?: string;
  access?: WebAccess;
  lan?: boolean;
  handle(method: string, input: unknown, caller: Caller): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
}

export function createWebServer(options: WebServerOptions): { server: Server; publicServer: Server; emit(event: ServerEvent): void } {
  const origins = new Set(options.origins.map((o) => new URL(o).origin));
  const hosts = new Set([...origins].map((o) => new URL(o).host));
  const root = path.resolve(options.distDir);
  /** Open event streams, with the session each came in on (null: this computer). */
  const streams = new Map<ServerResponse, string | null>();
  const access = options.access;
  const publicOrigin = options.publicOrigin ? new URL(options.publicOrigin) : null;
  if (publicOrigin && publicOrigin.protocol !== "https:") throw new Error("Lati's public address must be https.");

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, cache = "no-store") => {
    res.writeHead(status, { "content-type": type, "cache-control": cache, "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
    res.end(body);
  };
  const text = (res: ServerResponse, status: number, body: string) => send(res, status, "text/plain; charset=utf-8", body);

  const readBody = async (req: IncomingMessage, max: number): Promise<string | null> => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > max) return null;
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  };
  /** A session that ended, or a device that stopped reading, loses its stream: it reconnects and reloads if it may. */
  const push = (stream: ServerResponse, chunk: string) => {
    const session = streams.get(stream);
    if ((session && !access?.allows(session)) || stream.writableLength > MAX_BACKLOG) stream.destroy();
    else stream.write(chunk);
  };
  const page = (res: ServerResponse, status: number, error: string | null) => {
    // Not no-referrer: with it, browsers send the form with "Origin: null".
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    res.end(signInPage(error));
  };

  const admit = async (req: IncomingMessage, res: ServerResponse, pathname: string, origin: string): Promise<string | null> => {
    const secure = origin.startsWith("https:");
    // Over https, the prefix keeps other sites on the domain from setting it.
    const cookie = secure ? `__Host-${COOKIE}` : COOKIE;
    if (!access) return text(res, 403, "Forbidden"), null;
    if (req.method === "POST" && pathname === "/access/sign-in") {
      if (req.headers.origin !== origin) return text(res, 403, "Forbidden"), null;
      const token = access.signIn(new URLSearchParams((await readBody(req, 1024)) ?? "").get("code") ?? "");
      if (!token) return page(res, 401, "That code didn't work. It may have expired or been used: get a new one and try again."), null;
      res.writeHead(303, { location: "/", "cache-control": "no-store", "set-cookie": `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}` });
      res.end();
      return null;
    }
    const token = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${cookie}=`))?.slice(cookie.length + 1) ?? null;
    if (access.allows(token)) return token;
    if (req.method === "GET" && pathname === "/") page(res, 200, null);
    else text(res, 401, "Sign in first");
    return null;
  };

  const route = async (req: IncomingMessage, res: ServerResponse, isPublic: boolean): Promise<void> => {
    // Judged by the server and connection it came in on, never by a header the other side can choose.
    const local = !isPublic && req.socket.remoteAddress === "127.0.0.1";
    const host = req.headers.host ?? "";
    // The host check stops DNS rebinding; the origin check below stops other sites' pages calling in.
    if (isPublic ? host !== publicOrigin?.host : local ? !hosts.has(host) : !LAN_HOST.test(host)) return text(res, 403, "Forbidden");
    const [pathname = "/"] = (req.url ?? "/").split("?");
    // Before sign-in: the page holds nothing private, and its own frame can't be relied on to carry the session.
    if (req.method === "GET" && pathname === VISUAL_FRAME_PATH) {
      const frame = await readVisualFrame(root).catch(() => null);
      if (!frame) return text(res, 404, "Not found");
      res.writeHead(200, visualFrameHeaders(true));
      res.end(frame);
      return;
    }
    const deviceOrigin = isPublic ? publicOrigin!.origin : `http://${host}`;
    const session = local ? null : await admit(req, res, pathname, deviceOrigin);
    if (!local && !session) return;
    const sameOrigin = local ? origins.has(req.headers.origin ?? "") : req.headers.origin === deviceOrigin;

    // Codes are made on this computer only.
    if (local && access && req.method === "POST" && sameOrigin) {
      if (pathname === "/access/code" || pathname === "/access/reusable-code") return send(res, 200, "application/json", JSON.stringify({ code: pathname === "/access/code" ? access.newCode() : access.newReusableCode(), publicOrigin: publicOrigin?.origin ?? null, lan: options.lan ?? false }));
      if (pathname === "/access/sign-out-all") {
        access.revokeAll();
        for (const [stream, signedIn] of streams) if (signedIn) stream.destroy();
        return text(res, 200, "ok");
      }
    }

    if (pathname.startsWith("/rpc/")) {
      if (req.method !== "POST") return text(res, 405, "Method not allowed");
      // JSON only: a plain form post from another site needs no preflight.
      if (!sameOrigin || req.headers["content-type"] !== "application/json") return text(res, 403, "Forbidden");
      const body = await readBody(req, MAX_BODY);
      if (body === null) return text(res, 413, "Too large");
      // Signed out while the body was still arriving.
      if (session && !access?.allows(session)) return text(res, 401, "Sign in first");
      let input: unknown;
      try {
        input = JSON.parse(body);
      } catch {
        return text(res, 400, "Bad request");
      }
      return send(res, 200, "application/json", JSON.stringify(await options.handle(pathname.slice("/rpc/".length), input, local ? "owner" : "device")));
    }

    if (req.method !== "GET") return text(res, 405, "Method not allowed");
    if (pathname === "/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      res.write(": connected\n\n");
      streams.set(res, session);
      const ping = setInterval(() => push(res, ": ping\n\n"), PING_MS);
      res.on("close", () => {
        clearInterval(ping);
        streams.delete(res);
      });
      return;
    }

    let file: string;
    try {
      file = path.resolve(root, `.${pathname === "/" ? "/index.html" : decodeURIComponent(pathname)}`);
    } catch {
      return text(res, 400, "Bad request");
    }
    if (!file.startsWith(root + path.sep)) return text(res, 404, "Not found");
    const body = await readFile(file).catch(() => null);
    if (!body) return text(res, 404, "Not found");
    const type = TYPES[path.extname(file)] ?? "application/octet-stream";
    // Tells the page to talk to this server, and who it is (apps/web/src/lib/web-bridge.ts).
    if (file === path.join(root, "index.html")) return send(res, 200, type, servedIndex(body.toString("utf8")).replace("</head>", `<meta name="lati-server" content="${local ? "owner" : "device"}" /></head>`));
    send(res, 200, type, body, pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-store");
  };

  const serve = (isPublic: boolean): Server =>
    createServer((req, res) => {
      route(req, res, isPublic).catch((error: unknown) => {
        console.error("[lati] request failed:", error);
        if (res.headersSent) res.destroy();
        else text(res, 500, "Something went wrong");
      });
    });
  return {
    server: serve(false),
    publicServer: serve(true),
    emit: (event) => {
      for (const stream of streams.keys()) push(stream, `data: ${JSON.stringify(event)}\n\n`);
    },
  };
}
