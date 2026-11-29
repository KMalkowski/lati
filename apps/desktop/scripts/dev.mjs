// Dev loop: Vite for the renderer, esbuild watch for main/preload, Electron pointed at Vite.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const webRoot = path.join(root, "..", "web");
const port = process.env.LATI_DEV_PORT ?? "5733";
const url = `http://localhost:${port}`;
const children = [];

function run(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { stdio: "inherit", ...opts });
  children.push(child);
  return child;
}

run("node", [path.join(root, "scripts/build.mjs"), "--watch"]);
const vite = run("pnpm", ["exec", "vite", "--port", port, "--strictPort"], { cwd: webRoot });
let viteExited = false;
vite.on("exit", () => {
  viteExited = true;
});

// Electron gives this URL the app bridge, so make sure it's our Vite and not another local server.
async function waitFor(target) {
  for (let i = 0; i < 100; i++) {
    if (viteExited) break;
    try {
      const res = await fetch(target);
      if (res.ok && (await res.text()).includes("<title>Lati</title>")) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const c of children) c.kill();
  throw new Error(`Lati's Vite server didn't start at ${target} (is port ${port} taken?)`);
}

await waitFor(url);
const electron = run(path.join(root, "node_modules/.bin/electron"), [root], {
  env: { ...process.env, LATI_DEV_URL: url },
});
electron.on("exit", () => {
  for (const c of children) c.kill();
  process.exit(0);
});
process.on("SIGINT", () => {
  for (const c of children) c.kill();
  process.exit(0);
});
