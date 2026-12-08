#!/usr/bin/env node
// A stand-in for Google's `agy`, for tests: `--version`, `acp --help`, and an ACP v1 server whose turn follows
// FAKE_SCENARIO. It records what it was sent to FAKE_LOG (one JSON line per message).
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log(process.env.FAKE_VERSION ?? "1.5.14");
  process.exit(0);
}
if (args[0] === "acp" && args.includes("--help")) {
  console.log("Usage: antigravity acp [flags]");
  process.exit(0);
}
if (args.includes("--login")) {
  console.log("Open this link and paste the code:");
  console.log("https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&state=abc123");
  process.stdin.setEncoding("utf8");
  process.stdin.once("data", (code) => process.exit(code.trim() === "good-code" ? 0 : 1));
  setTimeout(() => process.exit(2), 30_000);
} else {
  serve();
}

function serve() {
  const scenario = process.env.FAKE_SCENARIO ?? "plain";
  const log = (entry) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`);
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let nextId = 1000;
  const waiting = new Map();
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      send({ id, method, params });
    });
  let mcp = null;
  let model = "gemini-a";
  let thought = "high";
  const configOptions = () => [
    { id: "model", name: "Model", type: "select", currentValue: model, options: [{ value: "gemini-a", name: "Gemini A" }, { value: "gemini-b", name: "Gemini B" }] },
    // Like Gemini 4 Carbon, gemini-b offers no xhigh.
    { id: "thought_level", name: "Thinking Level", type: "select", currentValue: thought, options: (model === "gemini-b" ? ["low", "medium", "high"] : ["low", "medium", "high", "xhigh"]).map((value) => ({ value, name: value })) },
  ];
  let sessionId = "sess-1";
  const update = (u) => send({ method: "session/update", params: { sessionId, update: u } });
  const say = (text) => update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

  /** Starts Lati's stdio MCP server the way agy would, and calls a tool on it. */
  const mcpClient = (server) => {
    const env = Object.fromEntries(server.env.map((e) => [e.name, e.value]));
    const child = spawn(server.command, server.args, { env: { PATH: process.env.PATH, ...env }, stdio: ["pipe", "pipe", "inherit"] });
    let buffer = "";
    const pending = new Map();
    let id = 1;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const msg = JSON.parse(line);
        pending.get(msg.id)?.(msg);
      }
    });
    const call = (method, params) =>
      new Promise((resolve) => {
        const n = id++;
        pending.set(n, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method, params })}\n`);
      });
    return { call, close: () => child.stdin.end() };
  };

  const turn = async (promptId) => {
    if (scenario === "plain") {
      say("Hello ");
      say("there.");
    } else if (scenario === "tool") {
      say("Here is the lesson. ");
      say("Now a question.");
      update({ sessionUpdate: "tool_call", toolCallId: "call-1", title: "Run mcp_lati_ask", kind: "other", status: "pending", rawInput: { question: "Q?" } });
      const answer = await request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "call-1", title: "Run mcp_lati_ask", kind: "other", rawInput: { question: "Q?" } },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "always", name: "Always", kind: "allow_always" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      log({ permission: answer });
      if (answer.result?.outcome?.optionId === "allow") {
        await mcp.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
        const listed = await mcp.call("tools/list", {});
        log({ tools: listed.result.tools.map((t) => t.name) });
        const result = await mcp.call("tools/call", { name: "ask", arguments: { question: "Q?" } });
        log({ toolResult: result.result });
        update({ sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" });
      }
      say("After the card.");
    } else if (scenario === "shell") {
      const answer = await request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "call-2", title: "Run command", kind: "execute", rawInput: { CommandLine: "ls ~" } },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      log({ permission: answer });
      const read = await request("fs/read_text_file", { sessionId, path: "/etc/hosts" });
      log({ read });
      say("Done.");
    } else if (scenario === "slow") {
      say("Starting…");
      await new Promise((r) => setTimeout(r, 60_000));
    }
    send({ id: promptId, result: { stopReason: "end_turn" } });
  };

  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      const msg = JSON.parse(line);
      log({ in: msg.method ?? "response", params: msg.params, result: msg.result, error: msg.error });
      if (msg.method === undefined) {
        waiting.get(msg.id)?.(msg);
        waiting.delete(msg.id);
        continue;
      }
      switch (msg.method) {
        case "initialize":
          send({
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, auth: { logout: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } },
              agentInfo: { name: "Antigravity ACP Server", version: process.env.FAKE_VERSION ?? "1.5.14" },
              authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
            },
          });
          break;
        case "authenticate":
          if (scenario === "signedOut") send({ id: msg.id, error: { code: -32603, message: "No browser is available here (this is a remote (SSH) session)." } });
          else send({ id: msg.id, result: {} });
          break;
        case "session/new":
        case "session/resume":
          if (msg.method === "session/resume" && msg.params.sessionId === "gone") {
            send({ id: msg.id, error: { code: -32603, message: "conversation not found" } });
            break;
          }
          if (msg.method === "session/resume") sessionId = msg.params.sessionId;
          if (msg.params.mcpServers?.length) mcp = mcpClient(msg.params.mcpServers[0]);
          send({
            id: msg.id,
            result: {
              ...(msg.method === "session/new" ? { sessionId } : {}),
              modes: { currentModeId: "auto", availableModes: [{ id: "default" }, { id: "auto" }] },
              configOptions: configOptions(),
            },
          });
          break;
        case "session/set_mode":
          send({ id: msg.id, result: {} });
          break;
        case "session/set_config_option": {
          const option = configOptions().find((o) => o.id === msg.params.configId);
          if (!option?.options.some((o) => o.value === msg.params.value)) {
            send({ id: msg.id, error: { code: -32602, message: `"${msg.params.value}" is not offered` } });
            break;
          }
          if (msg.params.configId === "model") model = msg.params.value;
          else thought = msg.params.value;
          send({ id: msg.id, result: { configOptions: configOptions() } });
          break;
        }
        case "session/prompt":
          void turn(msg.id);
          break;
        case "session/cancel":
          break;
        case "logout":
          send({ id: msg.id, result: {} });
          break;
        default:
          send({ id: msg.id, error: { code: -32601, message: "nope" } });
      }
    }
  });
  process.stdin.on("end", () => {
    mcp?.close();
    process.exit(0);
  });
}
