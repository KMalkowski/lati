// Lati without Electron: the same server, with the UI served over HTTP so a browser (a tablet, say) can use it.
// Serves this computer only, unless opened to other devices, where each browser signs in with a one-time code
// (`pnpm web:code`): LATI_WEB_LAN=1 opens it to the local network, and LATI_WEB_PUBLIC_ORIGIN names the https address of
// a tunnel to LATI_WEB_PUBLIC_PORT (never to LATI_WEB_PORT, which would skip the code). Any other proxy on this
// computer, such as `tailscale serve`, counts as this computer: it has to decide who gets in, and its address goes in LATI_WEB_ORIGINS.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { RpcMethod } from "@lati/contracts";
import { ClaudeProvider } from "@lati/providers";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Lati, type LatiApp, RpcError } from "./server/app.ts";
import { fileSecrets } from "./server/file-secrets.ts";
import { loadShellEnv, STRIPPED } from "./server/shell-env.ts";
import { WebAccess } from "./server/web-access.ts";
import { createWebServer } from "./server/web-server.ts";

const port = Number(process.env.LATI_WEB_PORT ?? 5740);
const origins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...(process.env.LATI_WEB_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean)];
const dataDir = path.resolve(process.env.LATI_DATA_DIR ?? path.join(homedir(), ".local", "share", "lati", "data"));

const lan = process.env.LATI_WEB_LAN === "1";
const publicOrigin = process.env.LATI_WEB_PUBLIC_ORIGIN;
const publicPort = Number(process.env.LATI_WEB_PUBLIC_PORT ?? 5741);

let lati: LatiApp | null = null;
const web = createWebServer({
  distDir: path.join(import.meta.dirname, "..", "..", "web", "dist"),
  origins,
  lan,
  ...(publicOrigin ? { publicOrigin } : {}),
  ...(lan || publicOrigin ? { access: new WebAccess(path.join(homedir(), ".config", "lati", "web-sessions.json")) } : {}),
  handle: async (method, input) => {
    if (!lati) return { ok: false, error: "Lati is starting. Try again in a moment." };
    try {
      return { ok: true, value: await lati.handle(method as RpcMethod, input) };
    } catch (error) {
      if (!(error instanceof RpcError)) console.error(`[lati] ${method} failed:`, error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
});

// The port is the single-instance lock: a second process fails here, before it opens the database and treats the
// first one's running jobs as crashed.
await new Promise<void>((resolve, reject) => {
  web.server.once("error", reject);
  web.server.listen(port, lan ? "0.0.0.0" : "127.0.0.1", resolve);
});
if (publicOrigin) {
  await new Promise<void>((resolve, reject) => {
    web.publicServer.once("error", reject);
    web.publicServer.listen(publicPort, "127.0.0.1", resolve);
  });
}

const env = Effect.runPromise(loadShellEnv(process.env)).then((loaded) => {
  for (const key of STRIPPED) delete loaded[key];
  return loaded;
});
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
      // No save dialog in a browser: exports go next to the database, on this computer.
      pickSaveFile: async (_title, defaultName) => {
        const dir = path.join(dataDir, "exports");
        mkdirSync(dir, { recursive: true });
        return path.join(dir, defaultName);
      },
    },
    emit: web.emit,
  }).pipe(Layer.provide(ClaudeProvider.layer)),
);

// Stops running turns (they record themselves as stopped) and closes the database.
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
