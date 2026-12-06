import { describe, expect, it } from "vitest";
import { carryMark, feltOnSubmit, paceModel, takeCarriedMark } from "./pace.ts";

describe("paceModel", () => {
  it("offers both marks and I know this on a non-target teach card", () => {
    for (const kind of ["predict", "check", "probe"] as const) {
      expect(paceModel({ kind }, false)).toEqual({ trigger: "Pace", marks: ["easy", "hard"], know: true, note: null });
    }
  });

  it("offers both marks but no I know this on a target's prediction", () => {
    expect(paceModel({ kind: "predict", isTarget: true }, false)).toEqual({ trigger: "Pace", marks: ["easy", "hard"], know: false, note: null });
  });

  it("offers only too hard and a note on a target's check", () => {
    expect(paceModel({ kind: "check", isTarget: true }, false)).toEqual({ trigger: "Pace", marks: ["hard"], know: false, note: "A milestone is reached by answering its check." });
    expect(paceModel({ kind: "check", isTarget: true }, true)?.note).toBe("This one is reached by answering it.");
  });

  it("offers only too hard on the final task", () => {
    expect(paceModel({ kind: "check", isTarget: true, isFinalTask: true }, false)).toEqual({
      trigger: "Pace",
      marks: ["hard"],
      know: false,
      note: "Complete the task to finish the goal.",
    });
  });

  it("offers only I know this on a Measure click card, as Already know?", () => {
    expect(paceModel({ kind: "measure" }, false)).toEqual({ trigger: "Already know?", marks: [], know: true, note: null });
  });

  it("is hidden on problems and on Measure's written target probe", () => {
    expect(paceModel({ kind: "problem" }, false)).toBeNull();
    expect(paceModel({ kind: "probe", isTarget: true }, false)).toBeNull();
  });
});

describe("feltOnSubmit", () => {
  it("sends the mark with an answer", () => {
    expect(feltOnSubmit("check", "answer", "easy")).toBe("easy");
    expect(feltOnSubmit("probe", "answer", "hard")).toBe("hard");
    expect(feltOnSubmit("check", "answer", null)).toBeUndefined();
  });

  it("drops too easy but keeps too hard on I don't know", () => {
    expect(feltOnSubmit("check", "skip", "easy")).toBeUndefined();
    expect(feltOnSubmit("probe", "skip", "easy")).toBeUndefined();
    expect(feltOnSubmit("check", "skip", "hard")).toBe("hard");
  });

  it("keeps both on Just explain it", () => {
    expect(feltOnSubmit("predict", "skip", "easy")).toBe("easy");
    expect(feltOnSubmit("predict", "skip", "hard")).toBe("hard");
  });

  it("never sends one from cards without marks", () => {
    expect(feltOnSubmit("problem", "hint", "hard")).toBeUndefined();
    expect(feltOnSubmit("measure", "answer", "easy")).toBeUndefined();
  });
});

describe("carried marks", () => {
  it("carries a prediction's mark to its claim's check, once", () => {
    carryMark("C1", "easy");
    expect(takeCarriedMark({ kind: "predict", claimIds: ["C1"] })).toBeNull();
    expect(takeCarriedMark({ kind: "check", claimIds: ["C2"] })).toBeNull();
    expect(takeCarriedMark({ kind: "check", claimIds: ["C1"] })).toBe("easy");
    expect(takeCarriedMark({ kind: "check", claimIds: ["C1"] })).toBeNull();
  });

  it("carries nothing without a mark", () => {
    carryMark("C3", undefined);
    expect(takeCarriedMark({ kind: "check", claimIds: ["C3"] })).toBeNull();
  });
});
