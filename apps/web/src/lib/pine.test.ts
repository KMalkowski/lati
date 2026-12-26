import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Verify the shipped tokens, including the combinations used by lesson diagrams and buttons.
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const guide = readFileSync(new URL("../../../../docs/design-system.md", import.meta.url), "utf8");
const modes = css.split("/* Graph topics")[0]!.split("@media (prefers-color-scheme: dark)");

function luminance(hex: string) {
  const values = hex.match(/../g)!.map((pair) => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!;
}

describe.each(["light", "dark"])("Pine in %s mode", (mode) => {
  const index = mode === "light" ? 0 : 1;
  const tokens = new Map(Array.from(modes[index]!.matchAll(/--color-([\w-]+): #([\da-f]{6});/gi), (m) => [m[1], m[2]!.toUpperCase()]));
  const contrast = (fg: string, bg: string) => {
    const a = luminance(tokens.get(fg)!);
    const b = luminance(tokens.get(bg)!);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };

  it("matches the seven documented roles", () => {
    const rows = [...guide.matchAll(/\| --color-([\w-]+) \| #([\dA-F]{6}) \| #([\dA-F]{6}) \|/g)];
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(tokens.get(row[1])).toBe(row[index + 2]);
  });

  it("keeps labels, actions and outcomes legible", () => {
    for (const bg of ["canvas", "raised", "surface", "sunken"]) {
      for (const fg of ["ink", "ink-2", "ink-3", "accent", "accent-hover"]) {
        expect(contrast(fg, bg), fg + " on " + bg).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const bg of ["accent", "accent-hover"]) expect(contrast("accent-ink", bg)).toBeGreaterThanOrEqual(4.5);
    for (const role of ["accent", "known", "parked", "warn"]) {
      expect(contrast(role, role + "-soft"), role).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast("danger-ink", "danger-solid")).toBeGreaterThanOrEqual(4.5);
  });
});
