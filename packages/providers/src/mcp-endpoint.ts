import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Effect, type Scope } from "effect";
import { z } from "zod";
import type { TurnTool } from "./types.ts";

/**
 * The turn's tools as a small MCP server on loopback, for agents that run their own tool loop (Antigravity). It speaks
 * JSON-RPC over plain POSTs: one message in, its answer out. Agents reach it through the stdio bridge below, so the
 * token never sits in the agent's own environment or session records. Lives for one turn.
 */

const MAX_BODY = 2 * 1024 * 1024;
const PROTOCOL = "2025-06-18";

export interface McpEndpoint {
  url: string;
  token: string;
}

export interface McpEndpointOptions {
  tools: TurnTool[];
  /** Waits until the call may run (the delivery barrier); a message rejects it as a tool error. */
  beforeCall: (toolName: string) => Promise<string | null>;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: unknown };

/** Serves the tools for the caller's scope; closing it drops open connections and stops listening. */
export const serveMcpEndpoint = Effect.fnUntraced(function* (options: McpEndpointOptions): Effect.fn.Return<McpEndpoint, never, Scope.Scope> {
  const token = randomBytes(32).toString("base64url");
  const expected = digest(`Bearer ${token}`);
  const byName = new Map(options.tools.map((t) => [t.name, t]));
  const listed = options.tools.map((t) => {
    const schema = z.toJSONSchema(z.object(t.shape), { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: t.description, inputSchema: schema };
  });
  const sockets = new Set<Socket>();
  let port = 0;

  const answer = async (message: RpcMessage): Promise<unknown> => {
    switch (message.method) {
      case "initialize": {
        const asked = (message.params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
        return { protocolVersion: typeof asked === "string" ? asked : PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: "lati", version: "0.1.0" } };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: listed };
      case "tools/call": {
        const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown };
        const tool = typeof params.name === "string" ? byName.get(params.name) : undefined;
        if (!tool) return { content: [{ type: "text", text: `Unknown tool ${String(params.name)}.` }], isError: true };
        const refused = await options.beforeCall(tool.name);
        if (refused) return { content: [{ type: "text", text: refused }], isError: true };
        const parsed = z.object(tool.shape).safeParse(params.arguments ?? {});
        if (!parsed.success) {
          return { content: [{ type: "text", text: `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` }], isError: true };
        }
        try {
          const result = await tool.handler(parsed.data);
          return { content: [{ type: "text", text: result.text }], isError: result.isError === true };
        } catch (error) {
          return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
        }
      }
      default:
        throw Object.assign(new Error(`Method not found: ${String(message.method)}`), { code: -32601 });
    }
  };

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const reject = (status: number) => {
      res.writeHead(status).end();
      req.resume();
    };
    const auth = req.headers.authorization ?? "";
    if (req.method !== "POST" || req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}`) return reject(403);
    if (!timingSafeEqual(digest(auth), expected)) return reject(401);
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      let message: RpcMessage;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as RpcMessage;
      } catch {
        res.writeHead(400).end();
        return;
      }
      // A notification gets no answer.
      if (message.id === undefined || message.id === null) {
        res.writeHead(202).end();
        return;
      }
      void answer(message).then(
        (result) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
        (error: unknown) => {
          const code = typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : -32603;
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code, message: error instanceof Error ? error.message : String(error) } }));
        },
      );
    });
  };

  const server = yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<ReturnType<typeof createServer>>((resolve) => {
          const s = createServer(handle);
          s.on("connection", (socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
          });
          s.listen(0, "127.0.0.1", () => resolve(s));
        }),
    ),
    (s) =>
      Effect.sync(() => {
        for (const socket of sockets) socket.destroy();
        s.close();
      }),
  );
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}/`, token };
});

/**
 * The stdio side, run by the agent as an MCP server: `node -e BRIDGE_SOURCE` with LATI_MCP_URL and LATI_MCP_TOKEN in its
 * environment. Each stdin line goes out as one POST; each answer comes back as one stdout line.
 */
export const BRIDGE_SOURCE = `
const url = process.env.LATI_MCP_URL, auth = "Bearer " + process.env.LATI_MCP_TOKEN;
let buffer = "";
const send = async (line) => {
  let id = null;
  try { id = JSON.parse(line).id ?? null; } catch { return; }
  try {
    const res = await fetch(url, { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: line });
    const text = await res.text();
    if (text.trim()) process.stdout.write(text.trim() + "\\n");
    else if (res.status >= 400 && id !== null) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "Lati refused the call (" + res.status + ")." } }) + "\\n");
  } catch (error) {
    if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "Lati isn't reachable: " + error.message } }) + "\\n");
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) !== -1) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (line) void send(line);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

/** The ACP entry for the bridge: the agent starts it as a stdio MCP server named `name`. */
export function bridgeServer(name: string, endpoint: McpEndpoint, nodePath: string = process.execPath) {
  return {
    name,
    command: nodePath,
    args: ["-e", BRIDGE_SOURCE],
    env: [
      { name: "ELECTRON_RUN_AS_NODE", value: "1" },
      { name: "LATI_MCP_URL", value: endpoint.url },
      { name: "LATI_MCP_TOKEN", value: endpoint.token },
    ],
  };
}
