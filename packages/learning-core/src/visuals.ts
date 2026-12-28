import type { VisualProblem } from "@lati/contracts";

/** The rules for writing a visual with the kit (apps/web/src/visual-kit). The reasons are in prototypes/visuals/GUIDELINES.md. */
export const VISUAL_BRIEF = `To add an interactive visual to a lesson, write one <figure class="k-fig"> and one <script>. The kit is already loaded: use only its classes and Lati helpers. No style attributes, colours, fonts, libraries, images or network.

One idea per visual, and only when changing something shows it better than a sentence.

Inside the figure, in order:
1. <figcaption class="k-title">: names the idea.
2. <p class="k-note">: one sentence on what to notice.
3. <p class="k-ask">: a question the learner predicts, then checks with the controls. The kit prints "Predict first." before it.
4. The drawing: <svg class="k-stage" id="plot" role="img" aria-label="what it shows">, or <div class="k-cells"> of <span class="k-cell"> for a row of values.
5. <div class="k-readout">: <span>Label <b data-out="key"></b></span>.
6. <div class="k-controls">: at most three controls.

Controls. An input's name becomes s.name.
- <label class="k-slider">Label <input type="range" name min max step value data-unit="%"></label>
- <div class="k-seg" data-label="Label"> of <label><input type="radio" name value>Text</label>
- <div class="k-stepper" data-count="4"> sets s.step from 0 to count − 1. Step 0 is the starting picture and the last step shows the result. Instead of a number, data-count may name a list in state; changing another control goes back to step 0.
- <button class="k-play">Label</button>, <button class="k-reset">Reset</button>

Script: Lati.run({ state, draw(s, why), tick(s, seconds), drag(s, {id, x, y}) }).
- draw returns { key: text } for every data-out. tick returns false when done.
- In draw: const p = Lati.plot("#plot", { x: [min, max], y: [min, max], xTicks: [values], yTicks: [values], square }), then p.draw(svgText). Use [] for no ticks.
- Build svgText from SVG elements placed with p.x(v) and p.y(v). Helpers that return a whole element: p.path(points, "k-line k-on"), p.area(over, under, "k-band"), p.arrow(from, to, cls, name), p.handle(x, y, label, valueText, id).
- Dragging: data-drag on the svg, or data-drag="xy" for two directions.
- Also Lati.fmt(n, digits), Lati.range, Lati.clamp, Lati.rng(seed).

Drawing classes: k-line for strokes, k-shape for filled boxes and bars, k-dot, k-band, k-label, changed by k-soft, k-dash, k-off and k-on. Draw the whole object, not only the moving part.

Rules:
- k-on is green. Put it only on the thing that changes.
- Anything green also differs by thickness, fill, dashes or a label.
- Keep the axes fixed while values change.
- Compute every number from the real formula. Label invented numbers "Illustrative" in <p class="k-foot">.
- The starting picture teaches with no interaction, and must not answer the question.
- Start simulations from Lati.rng.
- Fit a 340px phone: short labels, no fixed widths, no scrolling. Inside the drawing, labels of one or two words only.
- Never decoration or a board of numbers.`;

export const VISUAL_PROMPT = `You are the tutor in Lati, a learning app. You teach one idea at a time in short lessons. The learner has just read your explanation of an idea and pressed "Show me" to see it. Write the interactive visual for that idea.

${VISUAL_BRIEF}

Reply with one fenced code block and nothing else. Its language is lati-html, and it holds the figure and then the script.`;

export interface VisualOffer {
  title: string;
  idea: string;
}

const EXAMPLE = /^`{3}lati(?:-html)?[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gm;
const short = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;

/** The visuals a tutor's text offers to draw: its lati blocks of type "show". */
export function visualOffers(text: string): VisualOffer[] {
  return [...text.matchAll(EXAMPLE)].flatMap(([, body]) => {
    try {
      const data: unknown = JSON.parse(body!);
      if (data && typeof data === "object" && "type" in data && data.type === "show" && "title" in data && short(data.title, 500) && "idea" in data && short(data.idea, 600)) return [{ title: data.title, idea: data.idea }];
    } catch {
      /* Not JSON: some other block. */
    }
    return [];
  });
}

/** A lesson's words alone, for the model that draws its visual. */
export const withoutExamples = (text: string): string => text.replace(EXAMPLE, "").replace(/\n{3,}/g, "\n\n").trim();

const MAX_LENGTH = 60_000;
const FENCE = /^`{3}[\w-]*[ \t]*\r?\n([\s\S]*?)^`{3}[ \t]*\r?$/gm;

const ask = (idea: string, lesson?: string) => `Idea: ${idea.trim()}` + (lesson?.trim() ? `\n\nWhat the learner just read:\n${lesson.trim()}` : "");

export const visualJob = (input: { idea: string; lesson?: string }): string => ask(input.idea, input.lesson);

/** The second and last try: the first one back, with what the check found wrong in it. */
export function visualRepairJob(input: { idea: string; lesson?: string; reply: string; problems: readonly VisualProblem[] }): string {
  return [
    ask(input.idea, input.lesson),
    `Your first version:\n\n${input.reply.trim().slice(0, MAX_LENGTH)}`,
    `Lati ran it at phone and Mac width and tried every control. It found:\n${input.problems.map((p) => `- ${p.text}`).join("\n")}`,
    "Write the whole visual again with every one of these fixed. Keep what already works.",
  ].join("\n\n");
}

/** The visual in a reply: the fenced block that holds the figure, or the figure itself when the fence was left off. */
export function visualFrom(reply: string): string | null {
  for (const [, body] of reply.matchAll(FENCE)) if (/<figure[\s>]/i.test(body!)) return body!.trim();
  const start = reply.search(/<figure[\s>]/i), end = reply.toLowerCase().lastIndexOf("</script>");
  return !reply.includes("```") && start >= 0 && end > start ? reply.slice(start, end + "</script>".length) : null;
}

const fatal = (text: string): VisualProblem => ({ text, fatal: true });
const untidy = (text: string): VisualProblem => ({ text, fatal: false });

/**
 * What the text alone gives away, before the visual is run. A fatal one here means there is nothing to run.
 * The rest are things the locked frame would let pass but the kit's look or the page's rules forbid.
 */
export function visualFaults(html: string): VisualProblem[] {
  if (html.length > MAX_LENGTH) return [fatal(`The visual is ${html.length} characters long; the limit is ${MAX_LENGTH}.`)];
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!).join("\n");
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  if (!/<figure\b[^>]*\bk-fig\b/i.test(markup)) return [fatal('There is no <figure class="k-fig">.')];
  if (!scripts.trim()) return [fatal("There is no <script>, so nothing is drawn and no control works.")];
  if (!/\bLati\.run\s*\(/.test(scripts)) return [fatal("The script never calls Lati.run, so nothing is drawn and no control works.")];

  const found: VisualProblem[] = [];
  const banned = /<(style|link|img|iframe|object|embed|audio|video|canvas|form)\b/i.exec(html);
  if (banned) found.push(untidy(`Remove the <${banned[1]!.toLowerCase()}> element: a visual is one figure and one script, drawn with the kit.`));
  if (/<[a-z][^<>]*\sstyle\s*=/i.test(markup) || /\sstyle\s*=\s*\\?["']/.test(scripts) || /\.style\b/.test(scripts)) found.push(untidy("Remove every style attribute and every .style in the script: the kit's classes set the look."));
  if (/(?:fill|stroke|color|background)[^;"'\n]{0,24}(?:#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\()/i.test(html) || /\s(?:fill|stroke)\s*=\s*\\?["'](?!none|currentColor)/.test(html)) {
    found.push(untidy("Remove the colours, fills and strokes you set yourself: use k-line, k-shape, k-dot, k-band, k-label with k-soft, k-dash, k-off and k-on."));
  }
  if (/(?:src|href)\s*=|\b(?:https?:)?\/\/(?!www\.w3\.org\/)[\w-]+\.[\w.-]+/i.test(html)) found.push(untidy("Remove every src, href and web address: nothing outside the visual can load."));
  const blocked = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|importScripts)\b/.exec(scripts) ?? /\b(import)\s*\(/.exec(scripts);
  if (blocked) found.push(untidy(`Remove ${blocked[1]}: a visual has no network and no storage.`));
  return found;
}
