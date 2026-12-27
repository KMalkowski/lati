import { describe, expect, it } from "vitest";
import { MAX_HEIGHT, frameDocument, frameMessage, inlineHeight } from "./visual-frame.ts";

describe("messages from a visual's frame", () => {
  it("lets only known shapes through", () => {
    expect(frameMessage({ lati: "ready", html: "<p>" })).toEqual({ lati: "ready" });
    expect(frameMessage({ lati: "height", height: 120.2 })).toEqual({ lati: "height", height: 121 });
    for (const bad of [null, "ready", 3, {}, { lati: "navigate" }, { lati: "height" }, { lati: "height", height: "9" }, { lati: "height", height: -1 }, { lati: "height", height: Infinity }, { lati: "height", height: NaN }]) {
      expect(frameMessage(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("keeps the figure between a small and a tall limit", () => {
    expect(inlineHeight(0)).toBe(48);
    expect(inlineHeight(300)).toBe(300);
    expect(inlineHeight(1e9)).toBe(MAX_HEIGHT);
  });

  it("puts the theme and the bridge ahead of the tutor's markup", () => {
    const page = frameDocument("<p id=mine>Hi</p>", { "--color-ink": "#111" });
    expect(page).toContain(":root{--color-ink:#111}");
    expect(page.indexOf("ResizeObserver")).toBeLessThan(page.indexOf("<p id=mine>"));
    expect(page.endsWith("<p id=mine>Hi</p>")).toBe(true);
  });
});
