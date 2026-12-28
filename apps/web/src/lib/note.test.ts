import { describe, expect, it } from "vitest";
import { giveBackDraft, takeDraft, editDraft } from "./drafts.ts";
import { addQuote, addWords, noteKey, quoteLine, wordCount } from "./note.ts";

describe("the Think aloud note", () => {
  it("quotes selected lesson text on one line and leaves the next line ready", () => {
    expect(quoteLine("  the limit\n  as h goes to zero ")).toBe("“the limit as h goes to zero”");
    expect(quoteLine("   ")).toBe("");
    expect(quoteLine("x".repeat(400))).toBe(`“${"x".repeat(280)}…”`);
    expect(addQuote("", "a slope")).toBe("“a slope”\n");
    expect(addQuote("Why zero?\n", "a slope")).toBe("Why zero?\n\n“a slope”\n");
    expect(addQuote("Why zero?", " ")).toBe("Why zero?");
  });

  it("adds dictated words after what is already there", () => {
    expect(addWords("", " hello ")).toBe("hello");
    expect(addWords("“a slope”\n", "what is that")).toBe("“a slope”\nwhat is that");
    expect(addWords("So far", "and more")).toBe("So far and more");
    expect(addWords("So far", "  ")).toBe("So far");
    expect(wordCount(" one  two\nthree ")).toBe(3);
  });

  it("goes with an answer, and comes back before anything said since if the answer fails", () => {
    const key = noteKey("chat");
    editDraft(key, () => "I don't know what h is. ");
    expect(takeDraft(key)).toBe("I don't know what h is.");
    expect(takeDraft(key)).toBe("");
    editDraft(key, () => "More");
    giveBackDraft(key, "I don't know what h is.");
    expect(takeDraft(key)).toBe("I don't know what h is.\n\nMore");
  });
});
