import { execFile } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { Effect } from "effect";
import { findExecutable } from "../claude.ts";

/**
 * Finding Google's Antigravity CLI, after T3 Code's `AntigravityInstallation.resolve` without the managed download:
 * LATI_AGY_PATH, then `agy` on the login-shell PATH, then a copy T3 Code already installed. Each is checked with
 * `--version` and `acp --help`.
 */

const execFileAsync = promisify(execFile);

/** Before 1.5.8 MCP permission titles don't name the server, so the permission guards can't be trusted. */
export const MIN_VERSION = [1, 5, 8] as const;
export const UPDATE_MESSAGE = "Update Antigravity (`agy update`) to 1.5.8 or later.";
export const INSTALL_MESSAGE = "Install the Antigravity CLI from antigravity.google, then come back to sign in.";

export interface AgyInstall {
  path: string;
  version: string | null;
  compatible: boolean;
}

export function parseVersion(version: string | null | undefined): [number, number, number] | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** At least the floor; a version that doesn't parse is accepted (the handshake checks again). */
export function meetsFloor(version: string | null | undefined): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return true;
  for (let i = 0; i < 3; i++) if (parsed[i]! !== MIN_VERSION[i]) return parsed[i]! > MIN_VERSION[i]!;
  return true;
}

const cache = new Map<string, { mtimeMs: number; result: AgyInstall | null }>();

const probe = (bin: string, env: Record<string, string | undefined>) =>
  Effect.promise(async (): Promise<AgyInstall | null> => {
    const info = await stat(bin).catch(() => null);
    if (!info?.isFile()) return null;
    const cached = cache.get(bin);
    if (cached && cached.mtimeMs === info.mtimeMs) return cached.result;
    const runEnv = { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" } as NodeJS.ProcessEnv;
    const run = (args: string[]) => execFileAsync(bin, args, { env: runEnv, timeout: 15_000 }).then((r) => r.stdout, () => null);
    const [version, help] = await Promise.all([run(["--version"]), run(["acp", "--help"])]);
    const result = help === null ? null : { path: bin, version: version?.trim().split(/\s+/).find((w) => parseVersion(w)) ?? version?.trim() ?? null, compatible: meetsFloor(version) };
    cache.set(bin, { mtimeMs: info.mtimeMs, result });
    return result;
  });

/** T3 Code's own download of the same CLI, newest first. */
async function t3Copies(home: string | undefined): Promise<string[]> {
  if (!home) return [];
  const root = path.join(home, ".t3", "tools", "antigravity-acp");
  const platforms = await readdir(root).catch(() => [] as string[]);
  const found: { bin: string; mtimeMs: number }[] = [];
  for (const platform of platforms.filter((p) => p.startsWith(`${process.platform}-`))) {
    const versions = path.join(root, platform, "versions");
    for (const version of await readdir(versions).catch(() => [] as string[])) {
      for (const name of ["agy", "antigravity"]) {
        const bin = path.join(versions, version, name);
        const info = await stat(bin).catch(() => null);
        if (info?.isFile()) found.push({ bin, mtimeMs: info.mtimeMs });
      }
    }
  }
  return found.toSorted((a, b) => b.mtimeMs - a.mtimeMs).map((f) => f.bin);
}

/** The first compatible CLI; else an incompatible one (so the status can say "update"); else null. */
export const resolveAgy = Effect.fnUntraced(function* (env: Record<string, string | undefined>) {
  const candidates: string[] = [];
  if (env.LATI_AGY_PATH) candidates.push(env.LATI_AGY_PATH);
  const onPath = yield* findExecutable("agy", env.PATH);
  if (onPath) candidates.push(onPath);
  candidates.push(...(yield* Effect.promise(() => t3Copies(env.HOME))));
  let fallback: AgyInstall | null = null;
  for (const bin of candidates) {
    const found = yield* probe(bin, env);
    if (found?.compatible) return found;
    fallback ??= found;
  }
  return fallback;
});
