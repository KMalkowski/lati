import { expect, test } from "vitest";
import { revealReply, trackReply } from "./replyScroll.ts";

function transcript() {
  const content = { style: { minHeight: "" } };
  const viewport = {
    clientHeight: 600,
    scrollTop: 950,
    firstElementChild: content,
    getBoundingClientRect: () => ({ top: 50 }),
  } as unknown as HTMLElement;
  const at = (offset: number) => ({
    getBoundingClientRect: () => ({ top: 50 + offset - viewport.scrollTop }),
  }) as Element;
  return { viewport, content, at };
}

test("a short reply has room to grow below the question", () => {
  const { viewport, content, at } = transcript();
  revealReply(viewport, at(1500));
  expect(viewport.scrollTop).toBe(1350);
  expect(content.style.minHeight).toBe("1950px");
});

test("adding a title preserves the line the reader scrolled to", () => {
  const { viewport, at } = transcript();
  const restore = trackReply(viewport, at(1500));
  viewport.scrollTop = 1870;
  restore(at(1623));
  expect(viewport.scrollTop).toBe(1993);
  restore(at(1623));
  expect(viewport.scrollTop).toBe(1993);
});

test("adding a title below the viewport leaves earlier messages alone", () => {
  const { viewport, at } = transcript();
  const restore = trackReply(viewport, at(1500));
  viewport.scrollTop = 500;
  restore(at(1623));
  expect(viewport.scrollTop).toBe(500);
});
