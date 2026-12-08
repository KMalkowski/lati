import { lstatSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FailureClass } from "@lati/contracts";
import { APP_DATA_DIR, SESSION_ID } from "./profile.ts";

/**
 * agy reports an upstream API failure as an ordinary assistant message, then `end_turn`. Its session log ends that
 * turn with an error step, so the outcome is read from there: only the last step this prompt added, read-only.
 * Ported from T3 Code's `AntigravityTurnOutcome`.
 */

// CORTEX_STEP_TYPE_ERROR_MESSAGE.
const ERROR_STEP_TYPE = 17;
// CORTEX_STEP_TYPE_PLANNER_RESPONSE: the model answered within this turn.
const PLANNER_RESPONSE_STEP_TYPE = 15;
const MAX_ERROR_PAYLOAD_BYTES = 16_384;
const API_ERROR = /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
const STATUS_ERROR = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u;
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const INVALID_THINKING_SIGNATURE = /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/;
const VALIDATION_REQUIRED = /\bVALIDATION_REQUIRED\b/;
const VALIDATION_URL = /"?validation_url"?\s*:\s*"(https:\/\/[^"\s]+)"/;
const RESET_TIMESTAMP = /\bquotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)/;
const RESET_DELAY = /\b(?:quotaResetDelay|retryDelay)"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}])/;
const RESETS_IN = /\bResets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?!\w|\.\d)/;
const GO_DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;
const UNIT_MS: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, μs: 1e-3, ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };

export const FALLBACK_MESSAGE = "Antigravity stopped this turn because of an error.";

export interface TurnOutcomeFailure {
  failure: FailureClass;
  message: string;
  sessionLost?: boolean;
}

interface LastStep {
  type: number;
  payload: Uint8Array | null;
  reachedModel: boolean;
}

/** The session's log file, if it's a regular file inside the profile with no link on the way. */
function logFile(profile: string, sessionId: string): string | null {
  if (!SESSION_ID.test(sessionId)) return null;
  const segments = [APP_DATA_DIR, "conversations", `${sessionId}.db`];
  let current = profile;
  for (const [i, segment] of segments.entries()) {
    current = path.join(current, segment);
    let info;
    try {
      info = lstatSync(current);
    } catch {
      return i === segments.length - 1 ? current : null;
    }
    if (info.isSymbolicLink()) return null;
    if (i < segments.length - 1 ? !info.isDirectory() : !info.isFile()) return null;
  }
  return current;
}

function readSteps<A>(file: string, read: (db: DatabaseSync) => A): A | undefined {
  try {
    lstatSync(file);
  } catch {
    return undefined;
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 100");
    const hasSteps = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get() !== undefined;
    return hasSteps ? read(db) : undefined;
  } finally {
    db.close();
  }
}

/** The index of the session's last step before the prompt (−1 when there's none yet); null when it can't be read. */
export function baseline(profile: string, sessionId: string): number | null {
  const file = logFile(profile, sessionId);
  if (!file) return null;
  try {
    const index = readSteps(file, (db) => db.prepare("SELECT max(idx) AS idx FROM steps").get()?.idx);
    return typeof index === "number" ? index : -1;
  } catch {
    return null;
  }
}

function lastStepAfter(profile: string, sessionId: string, index: number): LastStep | undefined {
  const file = logFile(profile, sessionId);
  if (!file) return undefined;
  try {
    return readSteps(file, (db) => {
      const row = db.prepare("SELECT step_type AS type, substr(step_payload, 1, ?) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1").get(MAX_ERROR_PAYLOAD_BYTES, index);
      if (typeof row?.type !== "number") return undefined;
      const reachedModel = db.prepare("SELECT 1 FROM steps WHERE idx > ? AND step_type = ? LIMIT 1").get(index, PLANNER_RESPONSE_STEP_TYPE) !== undefined;
      return { type: row.type, payload: row.payload instanceof Uint8Array ? row.payload : null, reachedModel };
    });
  } catch {
    return undefined;
  }
}

function resetText(text: string, now: Date): string {
  const stamp = RESET_TIMESTAMP.exec(text)?.[1];
  let at: Date | null = stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp) : null;
  if (!at) {
    const delay = RESET_DELAY.exec(text)?.[1] ?? RESETS_IN.exec(text)?.[1];
    if (delay) {
      let ms = 0;
      for (const [, amount, unit] of delay.matchAll(GO_DURATION_PART)) ms += Number(amount) * (UNIT_MS[unit!] ?? 0);
      if (ms > 0) at = new Date(now.getTime() + ms);
    }
  }
  return at ? ` It resets at ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "";
}

/** The failure an error step (or a `refusal`) means, or null for a clean turn. */
export function classify(stopReason: string, step: LastStep | undefined, now = new Date()): TurnOutcomeFailure | null {
  const errorText = step?.type === ERROR_STEP_TYPE ? new TextDecoder().decode(step.payload ?? new Uint8Array()) : undefined;
  if (errorText === undefined && stopReason !== "refusal") return null;
  const text = errorText ?? "";
  const status = STATUS_ERROR.exec(text);
  const apiError = API_ERROR.exec(text) ?? (status ? ([status[0], status[2], status[3], status[1]] as const) : null);
  if (stopReason === "refusal" || QUOTA_EXHAUSTED.test(text)) {
    return { failure: "usage_limit", message: `You've reached your Antigravity quota for this period.${resetText(text, now)}` };
  }
  if (INVALID_THINKING_SIGNATURE.test(text)) {
    return { failure: "provider_error", message: "Antigravity's saved conversation can't be sent to the model any more, so this step starts afresh.", sessionLost: true };
  }
  if (VALIDATION_REQUIRED.test(text)) {
    const url = VALIDATION_URL.exec(text)?.[1];
    return { failure: "permission_error", message: `Google needs you to verify this account${url ? `: ${url}` : ""}. Then retry.` };
  }
  if (!apiError) return { failure: "provider_error", message: FALLBACK_MESSAGE };
  const [, httpStatus, message, statusName] = apiError;
  if (httpStatus === "429" || statusName === "RESOURCE_EXHAUSTED") {
    return { failure: "usage_limit", message: `${message!.trim()}${resetText(text, now)}` };
  }
  if (httpStatus === "404" && !step?.reachedModel) {
    return { failure: "validation_error", message: "That Gemini model isn't available to your plan. Pick another in Settings." };
  }
  return { failure: "provider_error", message: message!.trim() || FALLBACK_MESSAGE };
}

/** After the prompt: the failure its last step means, or null. A log that can't be read reports nothing. */
export function outcome(profile: string, sessionId: string, base: number | null, stopReason: string): TurnOutcomeFailure | null {
  const step = base === null ? undefined : lastStepAfter(profile, sessionId, base);
  return classify(stopReason, step);
}
