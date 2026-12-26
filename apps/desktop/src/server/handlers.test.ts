import { readFileSync } from "node:fs";
import path from "node:path";
import { RpcInputs, type RpcMethod } from "@lati/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LatiApp } from "./app.ts";
import { mayCall, withoutHostDetails } from "./handlers.ts";
import { idle, openApp, seedTree, tempDir, testHost } from "./test-support.ts";
import { FakeProvider } from "./test-tutor.ts";

describe("device caller and redaction", () => {
  it("allows methods without extra web limits for now", () => {
    const denied = (Object.keys(RpcInputs) as RpcMethod[]).filter((m) => !mayCall("device", m));
    expect(denied).toEqual([]);
  });

  it("keeps the words and strips files and addresses in withoutHostDetails", () => {
    expect(withoutHostDetails("ENOENT: no such file or directory, mkdir '/home/me/.local/share/lati/data/sessions/01'")).toBe("ENOENT: no such file or directory, mkdir '…'");
    expect(withoutHostDetails("Couldn't reach the proxy at https://user:pw@proxy.example:8443.")).toBe("Couldn't reach the proxy at …");
    expect(withoutHostDetails("ENOENT: mkdir '/home/Alice Smith/work', then \"C:\\Program Files\\Lati\"")).toBe("ENOENT: mkdir '…', then \"…\"");
    expect(withoutHostDetails("Claude usage limit reached. It resets at 18:00 and/or later (3/4).")).toBe("Claude usage limit reached. It resets at 18:00 and/or later (3/4).");
  });
});

describe("calls", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves, resets and flags an edited prompt", async () => {
    const app = openApp(new FakeProvider());
    expect((await app.handle("prompts.save", { id: "teach", body: "Mine." })).edited).toBe(true);
    expect((await app.handle("prompts.list", {})).find((p) => p.id === "teach")).toMatchObject({ body: "Mine.", defaultChanged: false });
    expect((await app.handle("prompts.reset", { id: "teach" })).edited).toBe(false);
  });

  it("exports committed rows and no secrets", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ type: "message", role: "assistant", content: [] })));
    const dir = tempDir();
    const file = path.join(dir, "exports", "lati.json");
    const secrets = { encrypt: async (s: string) => `enc:${s}`, decrypt: async (s: string) => s.slice(4) };
    const app = new LatiApp(dir, new FakeProvider(), Promise.resolve({}), { ...testHost(dir), secrets, pickSaveFile: async () => file }, () => {});
    const { goalId } = seedTree(app.repo, { at: "teach" });
    await app.handle("settings.save", { claudeProxyUrl: "https://proxy.example", claudeProxyToken: "sk-secret" });
    expect(await app.handle("data.export", {})).toEqual({ path: file });
    const saved = JSON.parse(readFileSync(file, "utf8")) as { goals: { id: string }[]; settings: { id: string }[] };
    expect(saved.goals.map((g) => g.id)).toEqual([goalId]);
    expect(saved.settings.map((r) => r.id)).toEqual(["claudeProxyUrl"]);
    await Effect.runPromise(app.close());
  });

  it("tracks study notes, library entries, targets and finishes", async () => {
    const provider = new FakeProvider();
    provider.scripts.push(async ({ say }) => {
      await say("Hashing maps arbitrary input to a fixed digest.");
      return "";
    });
    const app = openApp(provider);
    const { chatId } = await app.handle("chats.createFree", {});
    await app.handle("chats.send", { chatId, text: "Explain hashing" });
    await idle(app, chatId);
    const items = await app.handle("study.library", {});
    expect(items).toHaveLength(1);
    const saved = await app.handle("study.annotate", { messageId: items[0]!.messageId, saved: true, note: "Good analogy" });
    expect(saved).toEqual({ messageId: items[0]!.messageId, saved: true, note: "Good analogy" });
    expect(await app.handle("study.notes", { chatId })).toEqual([saved]);
    expect((await app.handle("study.target", { chatId, target: 5 })).target).toBe(5);
    expect((await app.handle("study.finish", { chatId })).target).toBe(5);
  });
});

describe("one data folder", () => {
  it("belongs to one Lati at a time, and is free again once that closes", async () => {
    const dir = tempDir();
    const open = () => new LatiApp(dir, new FakeProvider(), Promise.resolve({}), testHost(dir), () => {});
    const first = open();
    expect(open).toThrow(/already running with the data in/);
    await Effect.runPromise(first.close());
    await Effect.runPromise(open().close());
  });
});
