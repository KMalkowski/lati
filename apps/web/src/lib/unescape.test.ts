import { describe, expect, it } from "vitest";
import { unescapeNewlines } from "./unescape.ts";

describe("unescapeNewlines", () => {
  it("turns a written \\n into a line break, wherever it sits", () => {
    expect(unescapeNewlines("wrote.\\n\\nWhat")).toBe("wrote.\n\nWhat");
    expect(unescapeNewlines("a\\n\\nb")).toBe("a\n\nb");
    expect(unescapeNewlines("Alice pays $10.\\n\\nBob pays $20.")).toBe("Alice pays $10.\n\nBob pays $20.");
  });

  it("leaves math, code and an escaped backslash alone", () => {
    for (const s of ["$a \\neq b$", "$ \\nabla f $", "$$\\nabla f$$", "`\\n`", "```\nx = '\\n'\n```", "\\\\n", "no escapes"]) {
      expect(unescapeNewlines(s)).toBe(s);
    }
    expect(unescapeNewlines("Use $\\nu$ here.\\nNext")).toBe("Use $\\nu$ here.\nNext");
  });
});
