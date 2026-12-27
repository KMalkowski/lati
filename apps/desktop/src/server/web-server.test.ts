import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SESSION_MS, WebAccess } from "./web-access.ts";
import { createWebServer } from "./web-server.ts";

const ORIGIN = "https://lati.example:8444";
const HOST = "lati.example:8444";
let dir: string;
let web: ReturnType<typeof createWebServer>;
let calls: unknown[];

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "lati-web-"));
  writeFileSync(path.join(dir, "index.html"), "<html><head></head></html>");
  calls = [];
  web = createWebServer({
    distDir: dir,
    origins: [ORIGIN],
    handle: async (method, input, caller) => {
      calls.push([method, input, caller]);
      return { ok: true, value: 1 };
    },
  });
  await new Promise<void>((r) => web.server.listen(0, "127.0.0.1", r));
});
afterEach(() => {
  web.server.closeAllConnections();
  web.server.close();
  rmSync(dir, { recursive: true });
});

const send = (server: Server, method: string, url: string, headers: Record<string, string>, body?: string) =>
  new Promise<{ status: number; cookie: string; body: string; headers: IncomingHttpHeaders }>((resolve, reject) => {
    const req = request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", method, path: url, headers }, (res) => {
      let out = "";
      res.on("data", (d) => (out += d));
      res.on("end", () => resolve({ status: res.statusCode!, cookie: res.headers["set-cookie"]?.[0] ?? "", body: out, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(body);
  });
const call = (method: string, url: string, headers: Record<string, string>, body?: string) => send(web.server, method, url, headers, body);
const json = { "content-type": "application/json" };

describe("the web server", () => {
  it("serves the page marked as server-backed, and runs its calls", async () => {
    expect((await call("GET", "/", { host: HOST })).body).toContain('name="lati-server"');
    const res = await call("POST", "/rpc/chats.list", { host: HOST, origin: ORIGIN, ...json }, "{}");
    expect(JSON.parse(res.body)).toEqual({ ok: true, value: 1 });
    expect(calls).toEqual([["chats.list", {}, "owner"]]);
  });

  it("lets the page frame only its own origin, and gives the visual's page rules of its own", async () => {
    writeFileSync(path.join(dir, "index.html"), `<html><head><meta http-equiv="Content-Security-Policy" content="script-src 'self'; frame-src lati-visual:" /></head></html>`);
    writeFileSync(path.join(dir, "visual-frame.html"), "<p>frame</p>");
    expect((await call("GET", "/", { host: HOST })).body).toContain("script-src 'self'; frame-src 'self'\"");
    const frame = await call("GET", "/visual-frame.html", { host: HOST });
    expect(frame.body).toBe("<p>frame</p>");
    expect(frame.headers["x-frame-options"]).toBeUndefined();
    expect(frame.headers["content-security-policy"]).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts; frame-ancestors 'self'");
    expect((await call("GET", "/", { host: HOST })).headers["x-frame-options"]).toBe("DENY");
  });

  it("answers an odd path like any missing file", async () => {
    expect((await call("GET", "//", { host: HOST })).status).toBe(404);
  });

  it("refuses unknown hosts, other sites' pages and form posts", async () => {
    expect((await call("GET", "/", { host: "evil.example" })).status).toBe(403);
    expect((await call("POST", "/rpc/chats.list", { host: HOST, origin: "https://evil.example", ...json }, "{}")).status).toBe(403);
    expect((await call("POST", "/rpc/chats.list", { host: HOST, ...json }, "{}")).status).toBe(403);
    expect((await call("POST", "/rpc/chats.list", { host: HOST, origin: ORIGIN, "content-type": "text/plain" }, "{}")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("serves nothing outside the web app's folder", async () => {
    expect((await call("GET", "/..%2f..%2fetc%2fpasswd", { host: HOST })).status).toBe(404);
  });

  it("pushes events to open pages", async () => {
    const got = await new Promise<string>((resolve, reject) => {
      const req = request({ port: (web.server.address() as AddressInfo).port, host: "127.0.0.1", path: "/events", headers: { host: HOST } }, (res) => {
        res.on("data", (d: Buffer) => {
          if (String(d).includes("connected")) web.emit({ type: "chats.changed" });
          if (String(d).startsWith("data:")) {
            resolve(String(d));
            req.destroy();
          }
        });
      });
      req.on("error", reject);
      req.end();
    });
    expect(got).toBe('data: {"type":"chats.changed"}\n\n');
  });
});

describe("the public server", () => {
  const PUBLIC = "https://lati.public";
  const pub = { host: "lati.public" };
  let access: WebAccess;
  let gated: ReturnType<typeof createWebServer>;
  const callPublic = (method: string, url: string, headers: Record<string, string>, body?: string) => send(gated.publicServer, method, url, headers, body);

  beforeEach(async () => {
    access = new WebAccess(path.join(dir, "sessions.json"));
    gated = createWebServer({
      distDir: dir,
      origins: [ORIGIN],
      publicOrigin: PUBLIC,
      access,
      handle: async (method, _input, caller) => {
        calls.push(`${method} as ${caller}`);
        return { ok: true, value: 1 };
      },
    });
    await new Promise<void>((r) => gated.publicServer.listen(0, "127.0.0.1", r));
  });
  afterEach(() => {
    gated.publicServer.closeAllConnections();
    gated.publicServer.close();
  });

  it("doesn't trust 127.0.0.1, and can't be passed off as this computer", async () => {
    expect((await callPublic("GET", "/", pub)).body).toContain("Sign in to Lati");
    expect((await callPublic("GET", "/index.html", pub)).status).toBe(401);
    expect((await callPublic("GET", "/events", pub)).status).toBe(401);
    expect((await callPublic("POST", "/rpc/chats.list", { ...pub, origin: PUBLIC, ...json }, "{}")).status).toBe(401);
    expect((await callPublic("POST", "/access/code", { ...pub, origin: PUBLIC })).status).toBe(401);
    expect((await callPublic("POST", "/access/code", { host: HOST, origin: ORIGIN })).status).toBe(403);
    expect((await callPublic("POST", "/rpc/chats.list", { host: HOST, origin: ORIGIN, ...json }, "{}")).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("lets a browser in with a code, but not make codes for others", async () => {
    const res = await callPublic("POST", "/access/sign-in", { ...pub, origin: PUBLIC }, `code=${access.newCode()}`);
    expect(res.status).toBe(303);
    expect(res.cookie).toMatch(/^__Host-lati_session=.*HttpOnly; SameSite=Strict; Path=\/;.*; Secure$/);
    const cookie = res.cookie.split(";")[0]!;
    expect((await callPublic("POST", "/rpc/chats.list", { ...pub, cookie, origin: PUBLIC, ...json }, "{}")).status).toBe(200);
    expect((await callPublic("POST", "/rpc/chats.list", { ...pub, cookie, origin: "https://evil.example", ...json }, "{}")).status).toBe(403);
    expect((await callPublic("POST", "/access/code", { ...pub, cookie, origin: PUBLIC })).status).toBe(405);
    expect((await callPublic("POST", "/access/reusable-code", { ...pub, cookie, origin: PUBLIC })).status).toBe(405);
    expect(calls).toEqual(["chats.list as device"]);
    expect((await callPublic("GET", "/", { ...pub, cookie })).body).toContain('content="device"');
  });

  it("ends a device's event stream as soon as its session is over", async () => {
    let now = 1_000_000;
    access = new WebAccess(path.join(dir, "expiring.json"), () => now);
    const server = createWebServer({ distDir: dir, origins: [ORIGIN], publicOrigin: PUBLIC, access, handle: async () => ({ ok: true, value: 1 }) });
    await new Promise<void>((r) => server.publicServer.listen(0, "127.0.0.1", r));
    const cookie = `__Host-lati_session=${access.signIn(access.newCode())}`;
    const seen = await new Promise<string>((resolve, reject) => {
      let got = "";
      const req = request({ port: (server.publicServer.address() as AddressInfo).port, host: "127.0.0.1", path: "/events", headers: { ...pub, cookie } }, (res) => {
        res.on("data", (d: Buffer) => {
          got += String(d);
          if (got.endsWith("connected\n\n")) server.emit({ type: "chats.changed" });
          else {
            now += SESSION_MS;
            server.emit({ type: "graph.changed" });
          }
        });
        res.on("error", () => {});
        res.on("close", () => resolve(got));
      });
      req.on("error", reject);
      req.end();
    });
    expect(seen).toContain("chats.changed");
    expect(seen).not.toContain("graph.changed");
    server.publicServer.close();
  });
});
