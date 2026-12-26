import { mkdir, readFile, rename, rm, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import type { AcpRpcError } from "../acp/rpc.ts";

/** Lati owns the whole profile: nothing of the learner's own ~/.gemini is linked in. */

export const APP_DATA_DIR = "antigravity-acp";

export function profileDir(dataDir: string): string {
  return path.join(dataDir, "providers", "antigravity", "profile");
}

function stateFile(dataDir: string): string {
  return path.join(dataDir, "providers", "antigravity", "state.json");
}

export function acpArgs(profile: string): string[] {
  // agy joins --app-data-dir beneath --gemini-dir.
  return ["acp", "--gemini-dir", profile, "--app-data-dir", APP_DATA_DIR];
}

/** Keys and projects that would bypass the profile's Google sign-in. */
const REMOVED = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
  "DISPLAY",
  "WAYLAND_DISPLAY",
]);

/** SSH_CONNECTION keeps agy 1.5.14's sign-in in this profile; 1.5.17 ignores it and uses the shared Keychain entry. */
export function agyEnv(base: Record<string, string | undefined>, profile: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    const upper = key.toUpperCase();
    if (value === undefined || REMOVED.has(upper) || upper.startsWith("ANTHROPIC_")) continue;
    env[key] = value;
  }
  return {
    ...env,
    SSH_CONNECTION: base.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
    GEMINI_HOME: profile,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    BROWSER: "/usr/bin/true",
    PYTHONUNBUFFERED: "1",
  };
}

const SETTINGS = `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`;

export async function prepareProfile(profile: string): Promise<void> {
  const acp = path.join(profile, APP_DATA_DIR);
  await mkdir(acp, { recursive: true, mode: 0o700 });
  await chmod(profile, 0o700).catch(() => {});
  const file = path.join(acp, "settings.json");
  const current = await readFile(file, "utf8").catch(() => null);
  if (current === SETTINGS) return;
  // Another turn's agy may be reading it: replaced whole.
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, SETTINGS, { mode: 0o600 });
  await rename(temp, file);
}

export function isSignInRequired(error: AcpRpcError): boolean {
  return error.code === -32000 || (error.code === -32603 && error.message.startsWith("No browser is available here"));
}

/** Printed on stdout instead of an answer. */
const SIGN_IN_PREFIX = "Open the following link to authenticate the ACP server: ";

export const isSignInLine = (line: string) => line.startsWith(SIGN_IN_PREFIX);

/** Safe as a file name. */
export const SESSION_ID = /^[\w-]+$/;

export async function removeSessionFiles(profile: string, sessionId: string | null): Promise<void> {
  if (!sessionId || !SESSION_ID.test(sessionId)) return;
  const acp = path.join(profile, APP_DATA_DIR);
  const db = path.join(acp, "conversations", `${sessionId}.db`);
  await Promise.all(
    [db, `${db}-wal`, `${db}-shm`, `${db}-journal`, `${db}.meta`, path.join(acp, "brain", sessionId), path.join(acp, "annotations", `${sessionId}.pbtxt`)].map((p) =>
      rm(p, { recursive: true, force: true }).catch(() => {}),
    ),
  );
}

interface AgyState {
  authenticated: boolean | null;
  models: { value: string; name: string }[];
  checkedAt: string | null;
  sessions?: Record<string, string>;
}

export async function readState(dataDir: string): Promise<AgyState> {
  try {
    const raw = JSON.parse(await readFile(stateFile(dataDir), "utf8")) as Partial<AgyState>;
    return {
      authenticated: typeof raw.authenticated === "boolean" ? raw.authenticated : null,
      models: Array.isArray(raw.models) ? raw.models.filter((m) => typeof m?.value === "string").map((m) => ({ value: m.value, name: typeof m.name === "string" ? m.name : m.value })) : [],
      checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : null,
      sessions: raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {},
    };
  } catch {
    return { authenticated: null, models: [], checkedAt: null, sessions: {} };
  }
}

let writing: Promise<void> = Promise.resolve();

export function updateState(dataDir: string, patch: (state: AgyState) => AgyState): Promise<void> {
  writing = writing.then(async () => {
    const next = patch(await readState(dataDir));
    const sessions = Object.entries(next.sessions ?? {});
    if (sessions.length > 400) next.sessions = Object.fromEntries(sessions.slice(-300));
    const file = stateFile(dataDir);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await rename(temp, file);
  }).catch((error: unknown) => console.warn("[lati] couldn't write the Antigravity state:", error));
  return writing;
}
