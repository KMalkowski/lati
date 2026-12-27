import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The empty page a tutor-written visual runs in (apps/web/public/visual-frame.html). It is the only page in Lati
 * that may run inline scripts, and it may load nothing at all: no network, no files, no other frames.
 */
export const VISUAL_FRAME_PATH = "/visual-frame.html";
export const VISUAL_FRAME_SCHEME = "lati-visual";

const RULES = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

/** `sandbox` keeps the page cut off from the app's storage and sign-in even when someone opens its address directly. */
export function visualFrameHeaders(served: boolean): Record<string, string> {
  return {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": served ? `${RULES}; frame-ancestors 'self'` : RULES,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}

export const readVisualFrame = (webDir: string) => readFile(path.join(webDir, VISUAL_FRAME_PATH.slice(1)));

/**
 * The built page may frame only the desktop's own scheme: over file://, 'self' would match every file on disk.
 * A served copy has no such scheme, so it frames its own origin instead.
 */
export function servedIndex(html: string): string {
  return html.replace(`frame-src ${VISUAL_FRAME_SCHEME}:`, "frame-src 'self'");
}
