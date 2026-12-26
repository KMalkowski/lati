import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sendDraft, useDraft } from "./drafts.ts";

function box(key: string): { text: string; type: (text: string) => void } {
  let current: ReturnType<typeof useDraft> = ["", () => {}];
  const Box = () => {
    current = useDraft(key);
    return null;
  };
  renderToStaticMarkup(createElement(Box));
  return { text: current[0], type: current[1] };
}

describe("drafts", () => {
  it("empties the box while sending, and gives the text back if that fails, before anything typed since", async () => {
    box("a").type("First ");
    let fail: (sent: boolean) => void = () => {};
    const sent: string[] = [];
    const sending = sendDraft("a", (text) => {
      sent.push(text);
      return new Promise((r) => (fail = r));
    });
    expect(box("a").text).toBe("");
    box("a").type("Second");
    fail(false);
    await sending;
    expect(sent).toEqual(["First"]);
    expect(box("a").text).toBe("First\n\nSecond");
    expect(box("b").text).toBe("");
  });

  it("stays empty once sent, and sends nothing when blank", async () => {
    box("c").type("Hello");
    await sendDraft("c", async () => true);
    expect(box("c").text).toBe("");
    box("c").type("  ");
    await sendDraft("c", async () => expect.fail("blank"));
  });

  it("sends one at a time, so nothing comes back out of order", async () => {
    box("d").type("One");
    let settle: (sent: boolean) => void = () => {};
    const first = sendDraft("d", () => new Promise((r) => (settle = r)));
    box("d").type("Two");
    await sendDraft("d", async () => expect.fail("too soon"));
    settle(false);
    await first;
    expect(box("d").text).toBe("One\n\nTwo");
  });
});
