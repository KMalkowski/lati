import { describe, expect, it } from "vitest";
import { asideJob, chatJob, formatAnswer, type OpenCardInfo } from "./jobs.ts";
import { DEFAULT_PROMPTS } from "./prompts.ts";

const card = (kind: OpenCardInfo["kind"], extra: Partial<OpenCardInfo> = {}): OpenCardInfo => ({ kind, question: "Which hash?", choices: ["MD5", "SHA-256"], target: false, ...extra });

describe("side questions with a card open", () => {
  it("clarifies only the question on cards that test without teaching", () => {
    for (const c of [card("probe"), card("measure"), card("check", { target: true })]) {
      const text = chatJob({ stage: "teach", message: "what's a salt?", openCard: c });
      expect(text).toContain("clarify only the question");
      expect(text).toContain('"I don\'t know" is a fine answer');
      expect(text).toContain("A) MD5  B) SHA-256");
    }
  });

  it("re-explains on a prediction or a plain check, and keeps the hint ladder for problems", () => {
    expect(chatJob({ stage: "teach", message: "huh?", openCard: card("check") })).toContain("clarify or re-explain only that part");
    expect(chatJob({ stage: "teach", message: "huh?", openCard: card("predict") })).toContain("clarify or re-explain only that part");
    const problem = chatJob({ stage: "practice", message: "stuck", openCard: card("problem", { choices: null }) });
    expect(problem).toContain("Answer their message, then point them back to it");
    expect(problem).not.toContain("hint at its answer");
    expect(chatJob({ stage: "free", message: "hi", openCard: null })).toContain("Answer their message.");
  });
});

describe("the quick helper", () => {
  const base = { lesson: "Hashes are one-way.", history: [], question: "What does it ask?" };

  it("never teaches on an open probe, measure card or target check, and never gives an open card away", () => {
    for (const c of [card("probe"), card("measure"), card("check", { target: true })]) {
      const text = asideJob({ ...base, card: c, answered: null });
      expect(text).toContain("Don't explain the idea it tests");
      expect(text).toContain("which choice is right");
    }
    expect(asideJob({ ...base, card: card("check"), answered: null })).toContain("Don't answer the card");
    expect(asideJob({ ...base, card: card("predict"), answered: null })).toContain("Don't give the answer away");
    expect(asideJob({ ...base, card: card("problem", { choices: null }), answered: null })).toContain("never the solution");
  });

  it("explains freely once the card is answered, and carries the lesson, the card and the chat so far", () => {
    const text = asideJob({
      ...base,
      card: card("check"),
      answered: { answer: "MD5", verdict: "wrong", feedback: "MD5 is broken.", solution: "SHA-256: collision resistant." },
      history: [
        { role: "user", text: "Why not MD5?" },
        { role: "helper", text: "Collisions." },
      ],
    });
    expect(text).toContain("Explain anything about it freely");
    expect(text).toContain("Hashes are one-way.");
    expect(text).toContain("Model solution: SHA-256");
    expect(text).toContain("Learner: Why not MD5?");
    expect(text).toContain("You: Collisions.");
    expect(text.trimEnd().endsWith("What does it ask?")).toBe(true);
  });
});

describe("the answer the tutor grades", () => {
  it("lists what the learner asked the helper, only when they asked", () => {
    const answered = { id: "c1", kind: "check" as const, question: "Q", choices: null, answer: { text: "A", choice: null, confidence: 4 as const, reasoning: "", dontKnow: false }, answerKey: null };
    expect(formatAnswer(answered)).not.toContain("quick helper");
    expect(formatAnswer({ ...answered, asked: ["What is a salt?"] })).toContain("- What is a salt?");
  });

  it("shows the card's material, only when it has some", () => {
    const answered = { id: "c1", kind: "check" as const, question: "Q", choices: null, answer: { text: "A", choice: null, confidence: 4 as const, reasoning: "", dontKnow: false }, answerKey: null };
    expect(formatAnswer(answered)).not.toContain("Material");
    expect(formatAnswer({ ...answered, material: "| a | b |\n|---|---|\n| 1 | 2 |" })).toContain("Material shown in the card:\n| a | b |");
  });
});

describe("an open card in a side question", () => {
  it("shows the card's material to the tutor", () => {
    const text = chatJob({ stage: "teach", message: "Where's the table?", openCard: { kind: "check", question: "Which guideline?", choices: null, material: "| a | b |", target: false } });
    expect(text).toContain("Material shown in the card:\n| a | b |");
  });

  it("shows the card's material to the quick helper too", () => {
    const text = asideJob({ card: card("check", { material: "| a | b |" }), lesson: "", answered: null, history: [], question: "What's column b?" });
    expect(text).toContain("Material shown in the card:\n| a | b |");
  });
});

describe("prompts", () => {
  it("ask for self-contained one-question cards, a lead-in before a prediction, and a short Teach turn", () => {
    const core = DEFAULT_PROMPTS.core.body;
    expect(core).toContain("A predict, check, probe or measure card asks one thing.");
    expect(core).toContain("Text after a card is never shown.");
    expect(core).toContain("Keep prose under ~200 words");
    expect(core).toContain("Tables, lists and code don't count");
    expect(core).toContain("not counting `material` or choices");
    expect(core).not.toContain("A card is the last thing you write");
    expect(DEFAULT_PROMPTS.teach.body).toContain("Set up the case in a sentence or two above the card.");
    expect(DEFAULT_PROMPTS.teach.body).toContain("A turn has at most three parts");
  });
});
