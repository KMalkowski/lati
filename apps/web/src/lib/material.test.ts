import { describe, expect, it } from "vitest";
import { materialSummary } from "./material.ts";

describe("the closed card's material line", () => {
  it("names a table by its header, without Markdown", () => {
    expect(materialSummary("| **Principle** | Guideline | Number |\n|---|:--:|---|\n| Perceivable | Text alternatives | 1.1 |")).toBe(
      "Material: Principle · Guideline · Number",
    );
  });

  it("skips a code fence and a heading's marks, fixes escaped newlines, and cuts a long line", () => {
    expect(materialSummary("```html\n<img src=a.png>\n```")).toBe("Material: <img src=a.png>");
    expect(materialSummary("# Notes\\n- one")).toBe("Material: Notes");
    expect(materialSummary(`- ${"x".repeat(80)}`)).toBe(`Material: ${"x".repeat(59)}…`);
  });

  it("keeps the pipes in code, and drops tildes and quote marks", () => {
    expect(materialSummary("if (a || b) return;")).toBe("Material: if (a || b) return;");
    expect(materialSummary("~~~sh\nps | grep node\n~~~")).toBe("Material: ps | grep node");
    expect(materialSummary("> Error: name is required")).toBe("Material: Error: name is required");
  });

  it("falls back to a plain label", () => {
    expect(materialSummary("```\n```")).toBe("Material");
    expect(materialSummary("|---|---|")).toBe("Material");
  });
});
