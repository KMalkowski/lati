import { describe, expect, it } from "vitest";
import { parseMarkdown } from "./markdown-parse.ts";

describe("parseMarkdown", () => {
  it("wraps a table in a box that scrolls, keeping marked's own table", () => {
    const html = parseMarkdown("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(html).toMatch(/^<div class="table-wrap"><table>/);
    expect(html).toContain("<th>a</th>");
    expect(html).toContain("<td>2</td>");
    expect(html.trim().endsWith("</table>\n</div>") || html.trim().endsWith("</table></div>")).toBe(true);
  });

  it("still renders math", () => {
    expect(parseMarkdown("$x^2$")).toContain("katex");
  });
});
