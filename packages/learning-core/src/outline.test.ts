import { describe, expect, it } from "vitest";
import { capstoneCriteria, orderLoop, outlineProblem, startable } from "./outline.ts";

const m = (key: string, after: string[] = []) => ({ key, name: key.toUpperCase(), after });

describe("outline rules", () => {
  it("finds a loop in the order, through others too, and names the pair that closes it", () => {
    expect(orderLoop([m("a", ["c"]), m("b", ["a"]), m("c", ["b"])])).toEqual(["a", "c"]);
    expect(orderLoop([m("a"), m("b", ["a"]), m("c", ["a", "b"])])).toBeNull();
    expect(outlineProblem({ capstone: { name: "C" }, milestones: [m("a", ["b"]), m("b", ["a"])] })).toBe('"A" can\'t come after "B": "B" already comes after "A".');
  });

  it("after Start, keeps every milestone already in the goal and lifts the first-outline limit", () => {
    const many = Array.from({ length: 12 }, (_, i) => m(`m${i}`));
    expect(outlineProblem({ capstone: { name: "C" }, milestones: many })).toMatch(/at most 10/);
    expect(outlineProblem({ capstone: { name: "C" }, milestones: many }, ["m0"])).toBeNull();
    expect(outlineProblem({ capstone: { name: "C" }, milestones: [m("a"), m("b")] }, ["a", "z"])).toMatch(/Keep every milestone .*z/);
  });

  it("starts what everything it comes after allows: reached or dropped", () => {
    const ms = [m("a"), { ...m("b", ["a"]), dropped: true }, m("c", ["b"]), m("d", ["a"])];
    expect(startable(ms, new Set()).map((x) => x.key)).toEqual(["a", "c"]);
    expect(startable(ms, new Set(["a"])).map((x) => x.key)).toEqual(["c", "d"]);
  });

  it("groups the final task's skills in order past six, keeping ids that name their members", () => {
    const reached = Array.from({ length: 8 }, (_, i) => ({ key: `k${i}`, canDo: `Do ${i}` }));
    const c = capstoneCriteria(reached);
    expect(c).toHaveLength(6);
    expect(c[0]).toEqual({ id: "m:k0+k1", criterion: "Do 0; and Do 1" });
    expect(c[2]).toEqual({ id: "m:k4", criterion: "Do 4" });
    expect(capstoneCriteria(reached.slice(0, 2)).map((x) => x.id)).toEqual(["m:k0", "m:k1"]);
  });
});
