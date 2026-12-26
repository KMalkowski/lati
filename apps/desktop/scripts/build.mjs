import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { build, context } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const watch = process.argv.includes("--watch");

const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  sourcemap: true,
  logLevel: "info",
  outdir: path.join(root, "dist"),
  outExtension: { ".js": ".cjs" },
  external: ["electron", "@anthropic-ai/claude-agent-sdk"],
};

if (process.platform === "darwin") {
  mkdirSync(common.outdir, { recursive: true });
  for (const helper of ["read-material", "keychain-status"]) {
    execFileSync("swiftc", [path.join(root, "scripts", `${helper}.swift`), "-o", path.join(common.outdir, helper)], { stdio: "inherit" });
  }
}

const entries = [
  {
    ...common,
    format: "esm",
    outExtension: { ".js": ".mjs" },
    entryPoints: { main: path.join(root, "src/main.ts"), web: path.join(root, "src/web.ts") },
    banner: { js: "import { createRequire as __latiCreateRequire } from 'node:module'; const require = __latiCreateRequire(import.meta.url);" },
  },
  { ...common, entryPoints: { preload: path.join(root, "src/preload.ts") } },
];

if (watch) {
  for (const options of entries) await (await context(options)).watch();
} else {
  for (const options of entries) await build(options);
}
