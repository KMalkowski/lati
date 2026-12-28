import path from "node:path";
import type { VisualProblem } from "@lati/contracts";
import { BrowserWindow, session } from "electron";
import { VISUAL_FRAME_SCHEME, readVisualFrame, visualFrameHeaders } from "./server/visual-frame.ts";

const TIMEOUT_MS = 20_000;
const CRASHED: VisualProblem[] = [{ text: "The visual crashed or froze the page it runs in.", fatal: true }];

/**
 * Tries a tutor-written visual before the learner sees it: a window nobody sees loads the web app's check page,
 * which runs the visual in the same locked frame the lesson uses, at phone and Mac width, and works every control.
 * Checks have a session of their own and run one at a time, so a visual that hangs or crashes reaches neither
 * the lesson's visuals nor the next check.
 */
export function visualChecker(webDir: string, preload: string): (html: string) => Promise<VisualProblem[]> {
  let own: Electron.Session | null = null;
  const checks = () => {
    if (own) return own;
    own = session.fromPartition("lati-visual-check");
    own.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    own.setPermissionCheckHandler(() => false);
    own.protocol.handle(VISUAL_FRAME_SCHEME, async () => new Response(new Uint8Array(await readVisualFrame(webDir)), { headers: visualFrameHeaders(false) }));
    return own;
  };

  const check = async (html: string): Promise<VisualProblem[]> => {
    const win = new BrowserWindow({
      show: false,
      width: 900,
      height: 900,
      webPreferences: { session: checks(), preload, contextIsolation: true, nodeIntegration: false, sandbox: true, nodeIntegrationInSubFrames: true, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    let timer: NodeJS.Timeout | undefined;
    try {
      await win.loadFile(path.join(webDir, "visual-check.html"));
      const stuck = new Promise<VisualProblem[]>((resolve) => {
        timer = setTimeout(() => resolve(CRASHED), TIMEOUT_MS);
        win.webContents.once("render-process-gone", () => resolve(CRASHED));
      });
      const found: unknown = await Promise.race([win.webContents.executeJavaScript(`latiCheckVisual(${JSON.stringify(html)})`), stuck]);
      if (!Array.isArray(found)) throw new Error("The visual check returned nothing.");
      return found.map((p: VisualProblem) => ({ text: String(p.text), fatal: p.fatal === true }));
    } finally {
      clearTimeout(timer);
      if (!win.isDestroyed()) {
        // A frame stuck in a loop outlives its window, and the next check's frame would land in the same process.
        const { mainFrame } = win.webContents;
        for (const frame of mainFrame.framesInSubtree) {
          if (frame !== mainFrame && frame.osProcessId !== mainFrame.osProcessId) {
            try {
              process.kill(frame.osProcessId, "SIGKILL");
            } catch {
              /* Already gone. */
            }
          }
        }
        win.destroy();
      }
    }
  };

  let last: Promise<unknown> = Promise.resolve();
  return (html) => {
    const next = last.then(() => check(html));
    last = next.catch(() => {});
    return next;
  };
}
