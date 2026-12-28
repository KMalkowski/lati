export type LessonVisual =
  | { type: "trace"; title: string; labels: string[]; steps: [string, string][]; frames: string[][] }
  | { type: "trials"; title: string; event: string; chance: number }
  | { type: "bars"; title: string; unit: string; items: [string, number][] }
  | { type: "pairs"; title: string }
  /** Not a figure yet: the tutor's offer to draw one for this idea if the learner asks (components/VisualOffer.tsx). */
  | { type: "show"; title: string; idea: string }
  | { type: "steps" | "compare"; title: string; steps: [string, string][] }
  | { type: "series"; title: string; x: string; y: string; points: [number, number][]; compare?: { name: string; values: number[] } }
  | HtmlVisual;

/** A page the tutor wrote itself. It only ever runs inside the locked frame (components/HtmlFigure.tsx). */
export type HtmlVisual = { type: "html"; title: string; html: string };

export const HTML_LIMIT = 60_000;
export const HTML_REJECTED = "*This visual couldn't be shown.*";

export function parseHtmlVisual(raw: string): HtmlVisual | null {
  if (raw.length > HTML_LIMIT || !raw.trim()) return null;
  // A visual written with the kit names itself in its caption, which the app shows in place of the frame's own.
  const named = (/<title[^>]*>([^<]{1,120})<\/title>/i.exec(raw) ?? /<figcaption[^>]*\bk-title\b[^>]*>([^<]{1,120})<\/figcaption>/i.exec(raw))?.[1]?.replace(/\s+/g, " ").trim();
  return { type: "html", title: named || "Interactive visual", html: raw };
}

const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e15;
const label = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 500;

// The model provides only labels and values. No HTML, code, formula evaluation or network requests.
export function parseVisual(raw: string): LessonVisual | null {
  if (raw.length > 12000) return null;
  try {
    const data = JSON.parse(raw);
    if (!label(data?.title)) return null;
    if (data.type === "trials" && label(data.event) && Number.isInteger(data.chance) && data.chance >= 0 && data.chance <= 100) return data;
    if (data.type === "bars" && label(data.unit) && Array.isArray(data.items) && data.items.length >= 2 && data.items.length <= 12 &&
        data.items.every((item: unknown) => Array.isArray(item) && item.length === 2 && label(item[0]) && numeric(item[1]))) return data;
    if (data.type === "pairs") return { type: "pairs", title: data.title };
    if (data.type === "show") return label(data.idea) && data.idea.length <= 600 ? { type: "show", title: data.title, idea: data.idea } : null;
    if (data.type === "steps" || data.type === "compare" || data.type === "trace") {
      if (data.type === "trace") {
        const { frames, labels } = data;
        if (!Array.isArray(labels) || !labels.length || labels.length > 8 || !labels.every(label) ||
            !Array.isArray(frames) || frames.length !== data.steps?.length ||
            !frames.every((row) => Array.isArray(row) && row.length === labels.length && row.every(label))) return null;
      }
      const steps = data.steps;
      if (Array.isArray(steps) && steps.length >= 2 && steps.length <= 10 &&
          steps.every((s) => Array.isArray(s) && s.length === 2 && s.every(label))) return data;
    }
    if (data.type === "series" && label(data.x) && label(data.y)) {
      const { points, compare } = data;
      if (compare !== undefined && (!label(compare?.name) || !Array.isArray(compare.values) ||
          compare.values.length !== points?.length || !compare.values.every(numeric))) return null;
      if (Array.isArray(points) && points.length >= 2 && points.length <= 30 &&
          points.every((p, i) => Array.isArray(p) && p.length === 2 && p.every(numeric) && (!i || p[0] > points[i-1][0]))) return data;
    }
  } catch { /* An incomplete streamed fence remains plain Markdown. */ }
  return null;
}

export function lessonParts(text: string, streaming = false): (string | LessonVisual)[] {
  const result: (string | LessonVisual)[] = [];
  let from = 0;
  for (const match of text.matchAll(/^`{3}lati(-html)?[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gm)) {
    const visual = match[1] ? parseHtmlVisual(match[2]!) : parseVisual(match[2]!);
    // Bad JSON stays readable as a code block. A page that is too large would only be a wall of markup.
    if (!visual && !match[1]) continue;
    if (match.index > from) result.push(text.slice(from, match.index));
    result.push(visual ?? HTML_REJECTED);
    from = match.index + match[0].length;
  }
  const tail = text.slice(from);
  // Don't flash raw JSON or HTML while a demonstration is still streaming.
  const pending = /^`{3}lati(-html)?[ \t]*\r?\n(?![\s\S]*^`{3}[ \t]*\r?$)/m.exec(tail);
  if (pending && streaming) result.push(tail.slice(0, pending.index) + (pending[1] ? "Preparing a visual…" : "Preparing an example…"));
  else if (pending?.[1]) result.push(tail.slice(0, pending.index) + HTML_REJECTED);
  else if (tail || !result.length) result.push(tail);
  return result;
}

// Older lessons predate structured examples. Offer a figure only in an explanation that already
// teaches the birthday comparison, never by inspecting the learner's question or answer.
export function hasBirthdayExample(text: string): boolean {
  return !text.includes("```") && /\bbirthdays?\b/i.test(text) && /\bpairs\b/i.test(text) &&
    /\b(?:people|persons|friends)\b/i.test(text) && /\b(?:match(?:ing|es)?|share|collisions?)\b/i.test(text);
}

export function pairDiagram(count: number) {
  const people = Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * (i + 1) / count;
    return { x: 100 + 78 * Math.sin(angle), y: 100 - 78 * Math.cos(angle) };
  });
  const links = people.flatMap((person, i) => people.slice(0, i).map((other) => ({
    person, other, added: i === count - 1,
  })));
  return { people, links };
}

// Distances use the real x scale, including unevenly spaced observations.
export function nearestPoint(points: [number, number][], fraction: number) {
  const start = points[0]![0];
  const target = start + fraction * (points.at(-1)![0] - start);
  return points.reduce((best, [x], i) => Math.abs(x - target) < Math.abs(points[best]![0] - target) ? i : best, 0);
}

export function barScale(items: [string, number][]) {
  const values = items.map(([, value]) => value);
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  return { zero: 100 * (-low / span), widths: values.map((value) => 100 * (Math.abs(value) / span)) };
}

export function lessonVisuals(text: string): LessonVisual[] {
  if (hasBirthdayExample(text)) return [{ type: "pairs", title: "Counting birthday pairs" }];
  return lessonParts(text).filter((part): part is LessonVisual => typeof part !== "string" && part.type !== "show");
}
