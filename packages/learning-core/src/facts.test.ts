import { describe, expect, it } from "vitest";
import { accepts, factProgress, isClose, itemState, recallOptions, scoreOf, type AttemptLike } from "./facts.ts";
import { outlineProblem } from "./outline.ts";

const attempt = (outcome: AttemptLike["outcome"], over: Partial<AttemptLike> = {}): AttemptLike => ({ kind: "first", outcome, form: "typed", disputed: false, ...over });

describe("accepts", () => {
  it("forgives case, Latin accents and closing punctuation, unless the set is exact", () => {
    expect(accepts(" reykjavik. ", ["Reykjavík"], false)).toBe(true);
    expect(accepts("CO", ["Co"], false)).toBe(true);
    expect(accepts("CO", ["Co"], true)).toBe(false);
    expect(accepts("resume", ["résumé"], true)).toBe(false);
  });

  it("reads typed charges and dashes as the printed ones", () => {
    expect(accepts("O2-", ["O²⁻"], true)).toBe(true);
    expect(accepts("1914-1918", ["1914–1918"], true)).toBe(true);
  });

  it("keeps marks that make another letter in other scripts", () => {
    expect(accepts("か", ["が"], false)).toBe(false);
  });

  it("takes agreed variants, never an empty answer or a near miss", () => {
    expect(accepts("Holland", ["The Netherlands", "Holland"], false)).toBe(true);
    expect(accepts("  ", ["x"], false)).toBe(false);
    expect(accepts("Vilnus", ["Vilnius"], false)).toBe(false);
    expect(isClose("Vilnus", ["Vilnius"])).toBe(true);
    expect(isClose("1915", ["1914"])).toBe(false);
  });
});

describe("what counts", () => {
  it("counts only unaided first answers, and recognition apart from recall", () => {
    const history = [
      attempt("shown"),
      attempt("recalled", { kind: "again" }),
      attempt("missed"),
      attempt("aided"),
      attempt("recalled"),
      attempt("missed", { disputed: true }),
      attempt("recalled", { form: "choice" }),
      attempt("missed", { kind: "used" }),
    ];
    expect(scoreOf(history)).toEqual({ recalled: 1, attempts: 3, recognized: 1, choiceAttempts: 1 });
  });

  it("holds a fact by its latest answer that counts", () => {
    expect(itemState([]).state).toBe("new");
    expect(itemState([attempt("shown"), attempt("recalled", { kind: "again" })]).state).toBe("learning");
    expect(itemState([attempt("missed"), attempt("recalled")]).state).toBe("held");
    expect(itemState([attempt("recalled"), attempt("aided")]).state).toBe("learning");
    expect(itemState([attempt("recalled"), attempt("missed", { kind: "used" })]).state).toBe("held");
  });

  it("reports untried facts and recognition openly", () => {
    const p = factProgress(
      [
        { state: "new", form: null, dueAt: null },
        { state: "learning", form: null, dueAt: "2026-01-02" },
        { state: "held", form: "choice", dueAt: "2026-01-09" },
        { state: "held", form: "typed", dueAt: "2026-01-08" },
      ],
      "2026-01-03",
    );
    expect(p).toEqual({ total: 4, tried: 3, held: 2, recognizedOnly: 1, due: 1, nextDue: "2026-01-08" });
  });
});

describe("recallOptions", () => {
  it("offers different wrong answers, none of them another right one", () => {
    const options = recallOptions("Fe", ["Fe"], ["fe", "Cu", "Cu", "Au", "Ag", "Pb"], false, () => 0)!;
    expect(options).toEqual(["Fe", "Cu", "Au", "Ag"]);
    expect(recallOptions("Fe", [], ["Cu"], true)).toBeNull();
  });
});

describe("outlines with facts", () => {
  const m = (key: string, only?: boolean) => ({ key, name: key, after: [], ...(only === undefined ? {} : { facts: { only } }) });

  it("asks a facts-only goal for no final task, and still asks one of a goal with ideas", () => {
    expect(outlineProblem({ capstone: null, milestones: [m("capitals", true), m("currencies", true)] })).toBeNull();
    expect(outlineProblem({ capstone: { name: "All" }, milestones: [m("capitals", true), m("currencies", true)] })).toMatch(/only of facts/);
    expect(outlineProblem({ capstone: null, milestones: [m("formulas", false), m("naming")] })).toMatch(/add a capstone/);
    expect(outlineProblem({ capstone: null, milestones: [m("symbols", true), m("naming")] })).toBeNull();
  });
});
