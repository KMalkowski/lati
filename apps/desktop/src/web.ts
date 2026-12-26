import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import type { RpcMethod } from "@lati/contracts";
import { ClaudeProvider } from "@lati/providers";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Lati, type LatiApp, RpcError } from "./server/app.ts";
import { fileSecrets } from "./server/file-secrets.ts";
import { loadShellEnv } from "./server/shell-env.ts";
import { WebAccess } from "./server/web-access.ts";
import { createWebServer } from "./server/web-server.ts";

const port = Number(process.env.LATI_WEB_PORT ?? 5740);
// A proxy in LATI_WEB_ORIGINS counts as this computer: it has to decide who gets in.
const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(process.env.LATI_WEB_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)];
const home = path.join(homedir(), ".local", "share", "lati", "data");
const dataDir = path.resolve(process.env.LATI_DATA_DIR ?? home);
// Signing in opens one data folder, never another one served from the same computer.
const sessionsFile = `web-sessions-${createHash("sha256").update(dataDir).digest("hex").slice(0, 12)}.json`;

const lan = process.env.LATI_WEB_LAN === "1";
const publicOrigin = process.env.LATI_WEB_PUBLIC_ORIGIN;
// The tunnel has to point here, never at LATI_WEB_PORT, which trusts this computer and asks for no code.
const publicPort = Number(process.env.LATI_WEB_PUBLIC_PORT ?? 5741);

const listen = (server: Server, onPort: number, host: string) =>
  new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(onPort, host, resolve);
  });

let lati: LatiApp | null = null;
const web = createWebServer({
  distDir: path.join(import.meta.dirname, "..", "..", "web", "dist"),
  origins,
  lan,
  ...(publicOrigin ? { publicOrigin } : {}),
  ...(lan || publicOrigin ? { access: new WebAccess(path.join(homedir(), ".config", "lati", sessionsFile)) } : {}),
  handle: async (method, input, caller) => {
    if (!lati) return { ok: false, error: "Lati is starting. Try again in a moment." };
    try {
      return { ok: true, value: await lati.handle(method as RpcMethod, input, caller) };
    } catch (error) {
      if (!(error instanceof RpcError)) console.error(`[lati] ${method} failed:`, error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
});

await listen(web.server, port, lan ? "0.0.0.0" : "127.0.0.1");
if (publicOrigin) await listen(web.publicServer, publicPort, "127.0.0.1");

const env = Effect.runPromise(loadShellEnv(process.env));
const runtime = ManagedRuntime.make(
  Lati.layer({
    dataDir,
    env,
    host: {
      homeDir: homedir(),
      secrets: fileSecrets(path.join(homedir(), ".config", "lati", "secret.key")),
      pickFolder: async () => {
        throw new Error("Choosing a folder only works in the desktop app.");
      },
      pickSaveFile: async (_title, defaultName) => path.join(dataDir, "exports", defaultName),
    },
    emit: web.emit,
  }).pipe(Layer.provide(ClaudeProvider.layer)),
);

let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  void runtime.dispose().finally(() => process.exit(0));
};
process.on("SIGTERM", close);
process.on("SIGINT", close);

lati = await runtime.runPromise(Lati.use((server) => Effect.succeed(server)));
console.log(`[lati] serving ${origins.join(", ")}${lan ? " and the local network" : ""}${publicOrigin ? `, and ${publicOrigin} from port ${publicPort}` : ""}; data in ${dataDir}`);
