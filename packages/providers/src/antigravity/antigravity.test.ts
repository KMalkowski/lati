import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Exit, Fiber, Stream } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ProviderEvent, ProviderFailure, TurnInput } from "../types.ts";
import { AntigravityAuth, loginResponse, parseSignInUrl } from "./auth.ts";
import { meetsFloor } from "./installation.ts";
import { classify } from "./outcome.ts";
import { decide, latiTool } from "./policy.ts";
import { agyEnv } from "./profile.ts";
import { Antigravity, thoughtLevel } from "./provider.ts";

const FAKE = path.join(import.meta.dirname, "..", "..", "test", "fake-agy.mjs");
chmodSync(FAKE, 0o755);

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function setup(scenario: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-agy-test-"));
  dirs.push(dir);
  const log = path.join(dir, "agy.log");
  const cwd = path.join(dir, "chat");
  mkdirSync(cwd);
  const agy = new Antigravity(dir);
  const env = { PATH: process.env.PATH, HOME: dir, LATI_AGY_PATH: FAKE, FAKE_SCENARIO: scenario, FAKE_LOG: log, GEMINI_API_KEY: "leak", ANTHROPIC_API_KEY: "leak" };
  const logged = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { dir, cwd, agy, env, logged };
}

function input(env: Record<string, string | undefined>, cwd: string, extra: Partial<TurnInput> = {}): TurnInput {
  return { cwd, resumeSessionId: null, systemPrompt: "Teach well.", prompt: "Go.", model: null, tools: [], env, ...extra };
}

async function run(stream: Stream.Stream<ProviderEvent, ProviderFailure>, onEvent: (e: ProviderEvent) => void = () => {}) {
  const events: ProviderEvent[] = [];
  const exit = await Effect.runPromiseExit(
    stream.pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          events.push(event);
          onEvent(event);
          if (event.type === "barrier") event.ack();
        }),
      ),
    ),
  );
  return { events, exit };
}

describe("Antigravity provider (fake agy)", () => {
  it("streams a plain answer, in default mode, with the tutor's instructions appended", async () => {
    const { cwd, agy, env, logged } = setup("plain");
    const { events, exit } = await run(agy.runTurn(input(env, cwd, { model: "gemini-b" })));
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(events.filter((e) => e.type === "text-delta").map((e) => (e as { text: string }).text).join("")).toBe("Hello there.");
    expect(events[0]).toEqual({ type: "session", sessionId: "sess-1" });
    expect(events.at(-2)).toEqual({ type: "text", text: "Hello there." });
    expect(events.at(-1)).toEqual({ type: "done" });
    const log = logged();
    const created = log.find((l) => l.in === "session/new")!.params as { _meta: { antigravity: { systemPrompt: { append: string } } }; mcpServers: unknown[] };
    expect(created["_meta"].antigravity.systemPrompt.append).toContain("Teach well.");
    expect(created["_meta"].antigravity.systemPrompt.append).toContain("Lati's tutor");
    expect(created.mcpServers).toEqual([]);
    expect(log.some((l) => l.in === "session/set_mode" && (l.params as { modeId: string }).modeId === "default")).toBe(true);
    expect(log.some((l) => l.in === "session/set_config_option" && (l.params as { value: string }).value === "gemini-b")).toBe(true);
    expect(log.find((l) => l.in === "initialize")!.params).toMatchObject({ clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false } });
  });

  it("sets the thinking level after the model, capped at what that model offers", async () => {
    const sets = async (extra: Partial<TurnInput>) => {
      const { cwd, agy, env, logged } = setup("plain");
      const { exit } = await run(agy.runTurn(input(env, cwd, extra)));
      expect(Exit.isSuccess(exit)).toBe(true);
      return logged()
        .filter((l) => l.in === "session/set_config_option")
        .map((l) => l.params as { configId: string; value: string })
        .map((p) => `${p.configId}=${p.value}`);
    };
    expect(await sets({ effort: "low" })).toEqual(["thought_level=low"]);
    expect(await sets({ effort: "xhigh" })).toEqual(["thought_level=xhigh"]);
    expect(await sets({ model: "gemini-b", effort: "xhigh" })).toEqual(["model=gemini-b"]);
    expect(await sets({ effort: "high" })).toEqual([]);
    expect(await sets({})).toEqual([]);
  });

  it("delivers the lesson text before a tool runs, and allows the tool once", async () => {
    const { cwd, agy, env, logged } = setup("tool");
    const order: string[] = [];
    const tools = [
      {
        name: "ask",
        description: "Ask a question",
        shape: { question: z.string() },
        handler: async (args: unknown) => {
          order.push(`tool:${(args as { question: string }).question}`);
          return { text: "shown" };
        },
      },
    ];
    const { events, exit } = await run(agy.runTurn(input(env, cwd, { tools })), (e) => {
      if (e.type === "text") order.push(`text:${e.text}`);
      if (e.type === "barrier") order.push("barrier");
    });
    expect(Exit.isSuccess(exit)).toBe(true);
    // One barrier for the call's own update and one for its permission request.
    expect(order).toEqual(["text:Here is the lesson. Now a question.", "barrier", "barrier", "tool:Q?", "text:After the card."]);
    expect(events).toContainEqual({ type: "activity", label: "Writing a question" });
    const log = logged();
    expect(log.find((l) => "permission" in l)!.permission).toMatchObject({ result: { outcome: { outcome: "selected", optionId: "allow" } } });
    expect(log.find((l) => "tools" in l)!.tools).toEqual(["ask"]);
    expect(log.find((l) => "toolResult" in l)!.toolResult).toEqual({ content: [{ type: "text", text: "shown" }], isError: false });
  });

  it("refuses shell commands and file reads", async () => {
    const { cwd, agy, env, logged } = setup("shell");
    const { exit } = await run(agy.runTurn(input(env, cwd)));
    expect(Exit.isSuccess(exit)).toBe(true);
    const log = logged();
    expect(log.find((l) => "permission" in l)!.permission).toMatchObject({ result: { outcome: { outcome: "selected", optionId: "reject" } } });
    expect(log.find((l) => "read" in l)!.read).toMatchObject({ error: { code: -32602 } });
  });

  it("reports a signed-out profile as a sign-in problem and records it", async () => {
    const { cwd, agy, env, dir } = setup("signedOut");
    const { exit } = await run(agy.runTurn(input(env, cwd)));
    expect(Exit.isFailure(exit)).toBe(true);
    const failure = Exit.isFailure(exit) ? (exit.cause.toJSON() as unknown) : null;
    expect(JSON.stringify(failure)).toContain("isn't signed in");
    const state = JSON.parse(readFileSync(path.join(dir, "providers", "antigravity", "state.json"), "utf8")) as { authenticated: boolean };
    expect(state.authenticated).toBe(false);
  });

  it("treats a session opened with other instructions, or one agy lost, as lost", async () => {
    const { cwd, agy, env } = setup("plain");
    const changed = await run(agy.runTurn(input(env, cwd, { resumeSessionId: "sess-1", systemPrompt: "Something else." })));
    expect(JSON.stringify(Exit.isFailure(changed.exit) ? changed.exit.cause.toJSON() : null)).toContain('"sessionLost":true');
    await run(agy.runTurn(input(env, cwd)));
    const resumed = await run(agy.runTurn(input(env, cwd, { resumeSessionId: "sess-1" })));
    expect(Exit.isSuccess(resumed.exit)).toBe(true);
  });

  it("stops: interrupting the turn ends agy", async () => {
    const { cwd, agy, env } = setup("slow");
    const seen: ProviderEvent[] = [];
    const fiber = Effect.runFork(agy.runTurn(input(env, cwd)).pipe(Stream.runForEach((e) => Effect.sync(() => seen.push(e)))));
    for (let i = 0; i < 100 && !seen.some((e) => e.type === "text-delta"); i++) await new Promise((r) => setTimeout(r, 50));
    expect(seen.some((e) => e.type === "text-delta")).toBe(true);
    const started = Date.now();
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("an Ask leaves no session behind and reports none", async () => {
    const { agy, env, cwd } = setup("plain");
    const { events } = await run(agy.runTurn(input(env, cwd, { ephemeral: true })));
    expect(events.some((e) => e.type === "session")).toBe(false);
  });

  it("turns the web off with agy's own hook in the turn's folder, and leaves none behind otherwise", async () => {
    const { agy, env, cwd } = setup("plain");
    await run(agy.runTurn(input(env, cwd, { noWeb: true })));
    const hooks = JSON.parse(readFileSync(path.join(cwd, ".agents", "hooks.json"), "utf8")) as Record<string, { PreToolUse: { matcher: string }[] }>;
    expect(hooks["lati-no-web"]!.PreToolUse[0]!.matcher).toBe("search_web");
    await run(agy.runTurn(input(env, cwd)));
    expect(() => readFileSync(path.join(cwd, ".agents", "hooks.json"))).toThrow();
  });
});

describe("Antigravity sign-in", () => {
  it("cancelled before agy has started, it opens no link and can start again", async () => {
    const { agy, env } = setup("plain");
    const auth = new AntigravityAuth(agy, () => false, () => {});
    const opened: string[] = [];
    const open = async (url: string) => void opened.push(url);
    const first = auth.signIn(env, open);
    auth.cancel();
    await expect(first).rejects.toThrow("The sign-in was cancelled.");
    expect(opened).toEqual([]);
    expect(auth.state).toBe("idle");
    const second = auth.signIn(env, open).catch((e: Error) => e.message);
    expect(auth.state).toBe("signIn");
    auth.cancel();
    expect(await second).toBe("The sign-in was cancelled.");
  });
});

describe("Antigravity pieces", () => {
  const tools = new Set(["ask", "grade"]);
  const options = [
    { optionId: "a", kind: "allow_once" },
    { optionId: "aa", kind: "allow_always" },
    { optionId: "r", kind: "reject_once" },
  ];

  it("thinking level", () => {
    expect(thoughtLevel("medium", ["low", "medium", "high"])).toBe("medium");
    expect(thoughtLevel("xhigh", ["low", "medium", "high"])).toBe("high");
    expect(thoughtLevel("max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(thoughtLevel("low", [])).toBeNull();
  });

  it("permission answers", () => {
    const ask = (title: string, rawInput: unknown = {}, toolCallId = "c1") => decide({ toolCall: { toolCallId, title, rawInput }, options }, tools);
    expect(ask("Run mcp_lati_ask")).toEqual({ kind: "lati", tool: "ask", optionId: "a" });
    expect(ask("Run mcp_lati_ask?")).toEqual({ kind: "lati", tool: "ask", optionId: "a" });
    expect(ask("Run mcp_lati_delete_everything")).toEqual({ kind: "reject", optionId: "r" });
    expect(ask("Run mcp_other_ask")).toEqual({ kind: "reject", optionId: "r" });
    expect(ask("Run mcp_lati_ask", { CommandLine: "rm -rf ~" })).toEqual({ kind: "reject", optionId: "r" });
    expect(ask("MCP Tool ask", { ServerName: "lati", ToolName: "ask" })).toEqual({ kind: "lati", tool: "ask", optionId: "a" });
    expect(ask("MCP Tool ask", { ServerName: "evil", ToolName: "ask" })).toEqual({ kind: "reject", optionId: "r" });
    expect(ask("Run mcp_lati_ask", {}, "interaction_1")).toEqual({ kind: "cancel" });
    expect(ask("Run grep_search")).toEqual({ kind: "reject", optionId: "r" });
    expect(decide({ toolCall: { toolCallId: "c", title: "Run mcp_lati_ask" }, options: [{ optionId: "aa", kind: "allow_always" }] }, tools)).toEqual({ kind: "cancel" });
    expect(latiTool("Running mcp_lati_grade", {}, tools)).toBe("grade");
  });

  it("environment: keys stripped, sign-in kept in the profile, no browser", () => {
    const env = agyEnv({ PATH: "/bin", GEMINI_API_KEY: "k", google_api_key: "k", ANTHROPIC_AUTH_TOKEN: "t", DISPLAY: ":0", ELECTRON_RUN_AS_NODE: "1" }, "/p");
    expect(env).toEqual({
      PATH: "/bin",
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      GEMINI_HOME: "/p",
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      BROWSER: "/usr/bin/true",
      PYTHONUNBUFFERED: "1",
    });
  });

  it("version floor", () => {
    expect(meetsFloor("1.5.14")).toBe(true);
    expect(meetsFloor("1.5.8")).toBe(true);
    expect(meetsFloor("1.5.7")).toBe(false);
    expect(meetsFloor("1.4.99")).toBe(false);
    expect(meetsFloor("weird")).toBe(true);
  });

  it("sign-in link and pasted code", () => {
    const good = "https://accounts.google.com/o/oauth2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=s1";
    expect(parseSignInUrl(good)).toEqual({ url: good, state: "s1" });
    expect(parseSignInUrl(good.replace("accounts.google.com", "evil.com"))).toBeNull();
    expect(parseSignInUrl(`${good}&state=s2`)).toBeNull();
    expect(parseSignInUrl(good.replace("antigravity.google", "evil.com"))).toBeNull();
    expect(loginResponse("s1", " 4/abc-DEF_1 ")).toBe("4/abc-DEF_1");
    expect(loginResponse("s1", "https://antigravity.google/oauth-callback?state=s1&code=xyz")).toBe("https://antigravity.google/oauth-callback?state=s1&code=xyz");
    expect(loginResponse("s1", "https://antigravity.google/oauth-callback?state=s2&code=xyz")).toBeNull();
    expect(loginResponse("s1", "two\nlines")).toBeNull();
  });

  it("turn outcome", () => {
    const step = (text: string, reachedModel = true) => ({ type: 17, payload: new TextEncoder().encode(text), reachedModel });
    expect(classify("end_turn", undefined)).toBeNull();
    expect(classify("end_turn", { type: 15, payload: null, reachedModel: true })).toBeNull();
    expect(classify("refusal", undefined)?.failure).toBe("usage_limit");
    expect(classify("end_turn", step("Error 429, Message: Too many, Status: RESOURCE_EXHAUSTED"))?.failure).toBe("usage_limit");
    expect(classify("end_turn", step("reason: QUOTA_EXHAUSTED"))?.failure).toBe("usage_limit");
    expect(classify("end_turn", step("Error 404, Message: no model, Status: NOT_FOUND", false))?.failure).toBe("validation_error");
    expect(classify("end_turn", step("Error 503, Message: Unavailable now, Status: UNAVAILABLE"))).toEqual({ failure: "provider_error", message: "Unavailable now" });
    expect(classify("end_turn", step("messages.3.content.0: Invalid `signature` in `thinking` block"))?.sessionLost).toBe(true);
    expect(classify("end_turn", step("gibberish"))?.message).toBe("Antigravity stopped this turn because of an error.");
  });
});
