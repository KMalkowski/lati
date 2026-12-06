import { Marked, Renderer, type Tokens } from "marked";
import markedKatex from "marked-katex-extension";

/** Markdown to HTML (not yet sanitized). DOM-free, so Node tests can use it; `markdown.tsx` sanitizes. */
const marked = new Marked({ gfm: true, breaks: false });
marked.use(markedKatex({ throwOnError: false, nonStandard: true }));
marked.use({
  renderer: {
    // A wide table scrolls inside its own box: a `display: table` element ignores its own overflow.
    table(this: Renderer, token: Tokens.Table) {
      return `<div class="table-wrap">${Renderer.prototype.table.call(this, token)}</div>`;
    },
  },
});

export function parseMarkdown(text: string): string {
  return marked.parse(text, { async: false });
}
