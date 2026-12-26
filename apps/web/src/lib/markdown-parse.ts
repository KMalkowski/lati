import { Marked, Renderer, type Tokens } from "marked";
import markedKatex from "marked-katex-extension";

// DOM-free so Node tests can use it; markdown.tsx sanitizes the result.
const marked = new Marked({ gfm: true, breaks: false });
marked.use(markedKatex({ throwOnError: false, nonStandard: true }));
marked.use({
  renderer: {
    // A `display: table` element ignores its own overflow, so a wide table scrolls inside a box.
    table(this: Renderer, token: Tokens.Table) {
      return `<div class="table-wrap">${Renderer.prototype.table.call(this, token)}</div>`;
    },
  },
});

export function parseMarkdown(text: string): string {
  return marked.parse(text, { async: false });
}
