import type { VisualProblem } from "@lati/contracts";
import { frameDocument, frameUrl, readTheme } from "./visual-frame.ts";

/** A phone and the lesson column on the Mac. */
const WIDTHS = [340, 672];
const MAX_PROBLEMS = 12;

/** A frame's report is untrusted, like everything else it posts. */
export function reportedProblems(data: unknown): VisualProblem[] | null {
  if (!data || typeof data !== "object" || !("lati" in data) || data.lati !== "report" || !("problems" in data) || !Array.isArray(data.problems)) return null;
  return data.problems.slice(0, MAX_PROBLEMS).flatMap((p: unknown) =>
    p && typeof p === "object" && "text" in p && typeof p.text === "string" && p.text.trim() ? [{ text: p.text.slice(0, 300), fatal: "fatal" in p && p.fatal === true }] : [],
  );
}

function checkAt(html: string, width: number, timeoutMs: number): Promise<VisualProblem[]> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.setAttribute("allow", "");
    frame.referrerPolicy = "no-referrer";
    // Off screen but laid out: a hidden frame has no sizes to measure.
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:600px;border:0`;
    let sent = false;
    let doing = "";
    const finish = (problems: VisualProblem[], frozen = false) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      // A frozen frame stays in the page: whoever owns the window can still find its process and end it.
      if (!frozen) frame.remove();
      resolve(problems);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const data: unknown = event.data;
      const kind = data && typeof data === "object" && "lati" in data ? data.lati : null;
      if (kind === "ready") {
        if (sent) return finish([{ text: "The visual reloads its own page, which loses its state.", fatal: true }]);
        sent = true;
        frame.contentWindow?.postMessage({ lati: "document", html: frameDocument(html, readTheme(), true) }, "*");
      } else if (kind === "doing" && data && typeof data === "object" && "doing" in data && typeof data.doing === "string") doing = data.doing.slice(0, 120);
      else if (kind === "report") finish(reportedProblems(data) ?? []);
    };
    const timer = setTimeout(() => finish([{ text: `The visual froze ${doing || "while loading"}: look for a loop that never ends.`, fatal: true }], true), timeoutMs);
    window.addEventListener("message", onMessage);
    frame.src = frameUrl();
    document.body.append(frame);
  });
}

/** Runs a visual in the locked frame at each width, uses every control, and lists what went wrong. Empty means it is fine to show. */
export async function checkVisual(html: string, timeoutMs = 8000): Promise<VisualProblem[]> {
  const found = (await Promise.all(WIDTHS.map((width) => checkAt(html, width, timeoutMs)))).flat();
  // A layout problem seen at both widths is reported once, at the narrower one.
  const kinds = new Set<string>();
  return found.filter((p) => ((kind) => !kinds.has(kind) && kinds.add(kind))(p.text.replace(/\bat \d+px wide\b/, ""))).slice(0, MAX_PROBLEMS);
}
