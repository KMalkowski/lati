import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderService, TurnInput } from "@lati/providers";
import { LatiApp } from "./app.ts";
import { exportAll } from "./export.ts";
import { RemoteServer } from "./remote.ts";
import { LIMITS } from "./test-support.ts";

const origin = "https://lati.test:8443";
let dir: string;
let desktop: LatiApp;
let server: RemoteServer;
let url: string;
let turns: TurnInput[];

async function start() {
  server = new RemoteServer(desktop, dir, origin);
  url = "http://127.0.0.1:" + await server.listen();
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "lati-client-"));
  turns = [];
  const provider: ProviderService = {
    limits: LIMITS,
    detect: () => Effect.succeed({ id: "claude", installed: true, authenticated: true, ready: true, name: "Test", message: null, version: null, path: "/private/path" }),
    runTurn(input) {
      turns.push(input);
      return Stream.fromIterable([{ type: "text", text: "A private explanation" }, { type: "done" }] as const);
    },
  };
  desktop = new LatiApp(dir, provider, Promise.resolve({}), { homeDir: dir, pickFolder: async () => null, pickSaveFile: async () => null }, () => {});
  await Effect.runPromise(desktop.tutor.refresh());
  await start();
});

afterEach(async () => {
  await server.close();
  await Effect.runPromise(desktop.close());
  rmSync(dir, { recursive: true, force: true });
});

function post(route: string, data: unknown, token = "", site = origin) {
  return fetch(url + route, {
    method: "POST", headers: { origin: site, "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(data),
  });
}

async function pair(name = "Phone") {
  const { code } = server.invite();
  const response = await post("/pair", { name, code });
  expect(response.status).toBe(200);
  return (await response.json()).token as string;
}

async function rpc(token: string, method: string, input: unknown = {}) {
  const response = await post("/rpc", { method, input }, token);
  return response.json();
}

describe("paired browsers", () => {
  it("only accepts a live, single-use invitation on the trusted origin", async () => {
    const { code } = server.invite();
    const data = { code, name: "Phone" };
    expect((await post("/pair", data, "", "https://elsewhere.test")).status).toBe(403);
    expect((await post("/pair", data)).status).toBe(200);
    expect((await post("/pair", data)).status).toBe(403);
    const expired = server.invite();
    expired.expires = Date.now() - 1;
    expect((await post("/pair", { ...data, code: expired.code })).status).toBe(403);
    expect((await post("/session", {})).status).toBe(401);
    expect((await post("/events", {})).status).toBe(401);
    expect((await post("/rpc", {})).status).toBe(401);
    expect(server.clients()).toHaveLength(1);
  });

  it("keeps the Mac and both clients separate through reads, writes, tutor turns and restarts", async () => {
    const local = await desktop.handle("chats.createFree", {});
    const a = await pair();
    const b = await pair("Tablet");
    const { chatId } = (await rpc(a, "chats.createFree")).value;
    const second = (await rpc(b, "chats.createFree")).value;
    expect((await rpc(a, "chats.send", { chatId, text: "First private question" })).ok).toBe(true);
    await vi.waitFor(async () => expect((await rpc(a, "study.library")).value[0]?.lesson).toBe("A private explanation"));
    expect(turns).toHaveLength(1);
    expect(turns[0]?.desktopAccess).toBeFalsy();
    expect(turns[0]?.cwd).toContain(path.join(dir, "clients", server.clients().find((c) => c.name === "Phone")!.id, "sessions", chatId));
    const message = (await rpc(a, "study.library")).value[0];
    const note = { messageId: message.messageId, saved: true, note: "Remember the example" };
    expect((await rpc(a, "study.annotate", note)).ok).toBe(true);
    expect((await rpc(b, "study.annotate", note)).ok).toBe(false);
    expect((await rpc(b, "study.library")).value).toEqual([]);
    expect((await rpc(a, "study.notes", { chatId })).value).toEqual([note]);
    expect((await rpc(b, "app.bootstrap")).value.chats.map((c: { id: string }) => c.id)).toEqual([second.chatId]);
    for (const id of [chatId, local.chatId]) {
      for (const method of ["chats.get", "chats.rename", "chats.send", "chats.cancel", "study.notes", "study.summary"]) {
        expect((await rpc(b, method, { chatId: id, title: "Not mine", text: "Not mine" })).ok).toBe(false);
      }
      expect((await rpc(b, "chats.delete", { chatIds: [second.chatId, id] })).ok).toBe(false);
    }
    expect(desktop.repo.listChats().map((c) => c.id)).toEqual([local.chatId]);
    expect((await rpc(b, "chats.list")).value).toHaveLength(1);
    expect(turns).toHaveLength(1);
    await server.close();
    await start();
    expect((await rpc(a, "chats.get", { chatId })).value.chat.title).toBe("First private question");
    expect((await rpc(a, "study.notes", { chatId })).value).toEqual([note]);
    expect((await rpc(b, "chats.get", { chatId })).ok).toBe(false);
  });

  it("only delivers a client's own events and drops open streams upon revocation", async () => {
    const a = await pair();
    const b = await pair("Tablet");
    const reader = (await post("/events", {}, a)).body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await reader.read()).value).toBe("null\n");
    await rpc(b, "chats.createFree");
    const { chatId } = (await rpc(a, "chats.createFree")).value;
    await rpc(a, "chats.rename", { chatId, title: "My chat" });
    await server.revoke(server.clients().find((client) => client.name === "Phone")!.id);
    let received = "";
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      received += result.value;
    }
    expect(received.match(/chats.changed/g)).toHaveLength(2);
    expect(received).toContain(chatId);
    expect((await post("/session", {}, a)).status).toBe(401);
    expect((await post("/session", {}, b)).status).toBe(200);
  });

  it("blocks Mac controls and redacts provider paths and proxy configuration", async () => {
    const token = await pair();
    await desktop.handle("settings.save", { claudeProxyUrl: "https://private.example", tutorEffort: "high" });
    for (const method of ["settings.save", "devices.control", "providers.signIn", "data.export", "app.copyText", "study.material", "import.learnHarness", "prompts.list", "constructor"]) {
      expect((await rpc(token, method)).ok).toBe(false);
    }
    const bootstrap = await rpc(token, "app.bootstrap");
    expect(bootstrap.value.dataDir).toBe("");
    expect(JSON.stringify(bootstrap)).not.toMatch(/private\.example|private\/path|lati-client-/);
    expect((await rpc(token, "chats.send", { chatId: "bad" })).ok).toBe(false);
    expect((await post("/disconnect", {}, token)).status).toBe(200);
    expect((await post("/session", {}, token)).status).toBe(401);
  });

  it("persists only credential digests and keeps them out of desktop exports", async () => {
    const token = await pair("Test browser");
    const rows = desktop.repo.db.prepare("SELECT * FROM paired_clients").all();
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]?.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(exportAll(desktop.repo.db))).not.toContain(rows[0]?.digest);
    expect(JSON.stringify(server.clients())).not.toContain(rows[0]?.digest);
    const previous = server.invite();
    server.cancel();
    expect((await post("/pair", { name: "Another", code: previous.code })).status).toBe(403);
  });

  it("serves only the client shell and built assets", async () => {
    writeFileSync(path.join(dir, "index.html"), "<head></head>");
    const page = await fetch(url);
    expect(await page.text()).toContain("lati-client");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect((await fetch(url + "/lati.db")).status).toBe(404);
  });

  it("serves the visual's page with rules of its own, framed only by the app", async () => {
    writeFileSync(path.join(dir, "index.html"), `<head><meta http-equiv="Content-Security-Policy" content="frame-src lati-visual:" /></head>`);
    writeFileSync(path.join(dir, "visual-frame.html"), "<p>frame</p>");
    expect(await (await fetch(url)).text()).toContain(`content="frame-src 'self'"`);
    const frame = await fetch(url + "/visual-frame.html");
    expect(await frame.text()).toBe("<p>frame</p>");
    const rules = frame.headers.get("content-security-policy")!;
    expect(rules).toContain("default-src 'none'; script-src 'unsafe-inline'");
    expect(rules).toContain("sandbox allow-scripts; frame-ancestors 'self'");
    expect(rules).not.toContain("script-src 'self'");
  });
});
