import { describe, expect, it } from "vitest";
import { burndown, MAX_BURNDOWN_ROWS, type BurndownInput } from "./burndown.ts";

// Local-time helper: a given hour on a day, so time zones never move it across midnight.
const at = (day: string, hour = 12, minute = 0) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, hour, minute).toISOString();
};
const known = (claimId: string, when: string) => ({ claimId, type: "checked_correct" as const, confidence: 5 as const, createdAt: when });
const missed = (claimId: string, when: string) => ({ claimId, type: "missed" as const, confidence: null, createdAt: when });
const edge = (premiseId: string, claimId: string, when = at("2026-11-30")) => ({ premiseId, claimId, createdAt: when });

// Ten independent targets drafted the day before; teaching starts Dec 1 at 9:00, due by the end of Dec 10.
const base = (over: Partial<BurndownInput> = {}): BurndownInput => ({
  start: at("2026-12-01", 9),
  end: "2026-12-10",
  now: at("2026-12-05", 20),
  claims: Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, addedAt: at("2026-11-30"), target: true, found: false })),
  edges: [],
  evidence: [],
  parkLog: [],
  ...over,
});
const row = (b: ReturnType<typeof burndown>, day: string) => b.days.find((d) => d.day === day)!;

describe("burndown", () => {
  it("reads a finished goal's target as reached in writing until it closed, and plainly known after", () => {
    const claims = [{ id: "t", addedAt: at("2026-11-30"), target: true, found: false }];
    const picked = (when: string) => ({ ...known("t", when), written: false });
    // Picked right in Practice before teaching, then reached in writing: the learning still counts once it closes.
    const b = burndown(base({ claims, evidence: [picked(at("2026-11-30", 15)), known("t", at("2026-12-03"))], reachedAt: at("2026-12-03", 12, 1) }));
    expect([b.startCount, b.learnedTotal, b.left]).toEqual([1, 1, 0]);
    // Closed (under the old rules) by a choice check: reached from the moment it closed.
    const old = burndown(base({ claims, evidence: [picked(at("2026-12-03"))], reachedAt: at("2026-12-03", 12, 1) }));
    expect([old.startCount, old.left, old.learnedTotal]).toEqual([1, 0, 1]);
    expect(old.leftLine.find((p) => p.at === at("2026-12-03", 12, 1))?.value).toBe(0);
  });

  it("starts exactly on the line and reaches zero at the end of the end date", () => {
    const fresh = burndown(base({ now: at("2026-12-01", 9, 1) }));
    expect(fresh.startCount).toBe(10);
    expect(fresh.ahead).toBe(0); // pressing Start never shows "behind"
    const b = burndown(base());
    expect(row(b, "2026-12-10").target).toBe(0);
    expect(b.days.at(-1)!.day).toBe("2026-12-10");
  });

  it("reads 'on the line' any hour when you keep pace", () => {
    // About one idea a day: by 8am on Dec 5, four learned (Dec 1–4). The morning isn't "behind".
    const evidence = ["c0", "c1", "c2", "c3"].map((c, i) => known(c, at(`2026-12-0${i + 1}`, 18)));
    const morning = burndown(base({ evidence, now: at("2026-12-05", 8) }));
    expect(morning.ahead).toBeGreaterThan(-1);
  });

  it("moves your line only with verified understanding, and counts what you learned today", () => {
    const b = burndown(base({ evidence: [...["c0", "c1", "c2", "c3", "c4", "c5"].map((c) => known(c, at("2026-12-03"))), known("c6", at("2026-12-05", 15))] }));
    expect(b.left).toBe(3);
    expect(b.ahead).toBeGreaterThan(1);
    expect(b.today).toBe(1);
    expect(row(b, "2026-12-02").left).toBe(10);
    expect(row(b, "2026-12-06").left).toBeNull();
  });

  it("never puts you behind for finding a gap, even on the due date", () => {
    const now = at("2026-12-10", 15);
    const before = burndown(base({ now }));
    const found = { id: "f", addedAt: at("2026-12-10", 14), target: true, found: true };
    const after = burndown(base({ now, claims: [...base().claims, found] }));
    expect(after.left).toBe(before.left + 1);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-0.2); // at most a sliver of the day has passed since
    expect(row(after, "2026-12-10").found).toBe(1);
  });

  it("counts a found piece even when something is learned at the same instant", () => {
    const t = at("2026-12-04", 14);
    const found = { id: "f", addedAt: t, target: true, found: true };
    const b = burndown(base({ claims: [...base().claims, found], evidence: [known("c0", t)] }));
    expect(row(b, "2026-12-04").found).toBe(1);
    expect(b.ahead! - burndown(base({ evidence: [known("c0", t)] })).ahead!).toBeGreaterThan(-0.2);
  });

  it("treats a later link as scope: it can add work but never puts you behind", () => {
    // t ← p existed; on Dec 5 a link q → p brings q (in the plan, but not needed until now) into the pile.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "q", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const now = at("2026-12-05", 20);
    const before = burndown(base({ claims, edges: [edge("p", "t")], now }));
    const after = burndown(base({ claims, edges: [edge("p", "t"), edge("q", "p", at("2026-12-05", 19))], now }));
    expect(after.left).toBe(before.left + 1);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-0.2);
  });

  it("doesn't count an 'I know this' tap after the start as learning, or as getting ahead", () => {
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-05", 15) };
    const b = burndown(base({ evidence: [tap] }));
    expect(b.left).toBe(9);
    expect(b.today).toBe(0);
    expect(b.ahead! - burndown(base()).ahead!).toBeLessThan(0.2);
  });

  it("credits a found piece learned the same day it was found", () => {
    const found = { id: "f", addedAt: at("2026-12-05", 10), target: true, found: true };
    const b = burndown(base({ claims: [...base().claims, found], evidence: [known("f", at("2026-12-05", 16))] }));
    expect(b.today).toBe(1);
  });

  it("moves your line by one for a forgotten idea; premises it brings back are scope", () => {
    // t ← m ← {p1, p2}. m was known at the start, so p1 and p2 weren't needed. A Practice miss on m brings all three back.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p1", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p2", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p1", "m"), edge("p2", "m")];
    const now = at("2026-12-05", 20);
    const before = burndown(base({ claims, edges, now, evidence: [known("m", at("2026-11-29"))] }));
    const after = burndown(base({ claims, edges, now, evidence: [known("m", at("2026-11-29")), missed("m", at("2026-12-05", 19))] }));
    expect(after.left).toBe(before.left + 3);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-1.2); // one idea behind, not three
    expect(after.ahead! - before.ahead!).toBeLessThan(-0.8);
    // Relearning m drops the line by one, and the premises leave as scope: one learned, not three.
    const again = burndown(base({ claims, edges, now: at("2026-12-06", 20), evidence: [known("m", at("2026-11-29")), missed("m", at("2026-12-05", 19)), known("m", at("2026-12-06", 10))] }));
    expect(again.today).toBe(1);
    expect(again.left).toBe(before.left);
  });

  it("sizes simultaneous changes together", () => {
    // Two targets; q becomes a premise of both through two links made at the same instant.
    const claims = [
      { id: "t1", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "t2", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "q", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const when = at("2026-12-05", 19);
    const now = at("2026-12-05", 20);
    const before = burndown(base({ claims, now }));
    const after = burndown(base({ claims, now, edges: [edge("q", "t1", when), edge("q", "t2", when)] }));
    expect(after.left).toBe(before.left + 1);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-0.2);
  });

  it("doesn't count verifying an idea the goal doesn't need", () => {
    const extra = { id: "x", addedAt: at("2026-11-30"), target: false, found: false }; // in the plan, but nothing needs it
    const b = burndown(base({ claims: [...base().claims, extra], evidence: [known("x", at("2026-12-05", 15))] }));
    expect(b.today).toBe(0);
  });

  it("doesn't count a failed check that sets the idea aside at the same instant as progress", () => {
    const t = at("2026-12-05", 15);
    const wrong = { claimId: "c0", type: "checked_wrong" as const, confidence: 5 as const, createdAt: t };
    const plain = burndown(base());
    const b = burndown(base({ evidence: [wrong], parkLog: [{ claimId: "c0", change: "parked", at: t }] }));
    expect(b.left).toBe(9);
    expect(b.ahead! - plain.ahead!).toBeLessThan(0.2);
    expect(b.today).toBe(0);
  });

  it("keeps the past intact when a Plan-stage 'I know this' is undone during teaching", () => {
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-11-30", 15) };
    const kept = burndown(base({ evidence: [tap] }));
    const undone = burndown(base({ evidence: [{ ...tap, revokedAt: at("2026-12-05", 15) }] }));
    expect(undone.startCount).toBe(kept.startCount);
    expect(row(undone, "2026-12-03").left).toBe(row(kept, "2026-12-03").left);
    expect(undone.left).toBe(kept.left + 1);
    expect(undone.ahead! - kept.ahead!).toBeGreaterThan(-0.2);
  });

  it("counts an idea brought back from 'still to crack' and learned the same day", () => {
    const b = burndown(
      base({
        parkLog: [
          { claimId: "c0", change: "parked", at: at("2026-11-30") },
          { claimId: "c0", change: "unparked", at: at("2026-12-05", 8) },
        ],
        evidence: [known("c0", at("2026-12-05", 9))],
      }),
    );
    expect(b.today).toBe(1);
  });

  it("keeps a found gap neutral even after setting most of the plan aside", () => {
    const now = at("2026-12-09", 20);
    const parkLog = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"].map((c) => ({ claimId: c, change: "parked" as const, at: at("2026-12-09", 10) }));
    const before = burndown(base({ now, parkLog }));
    const after = burndown(base({ now, parkLog, claims: [...base().claims, { id: "f", addedAt: at("2026-12-09", 19), target: true, found: true }] }));
    expect(after.left).toBe(before.left + 1);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-0.2);
    expect(before.targetLine!.every((p) => p.value >= 0)).toBe(true);
  });

  it("draws the target as exact steps at each change", () => {
    const found = { id: "f", addedAt: at("2026-12-04", 18), target: true, found: true };
    const b = burndown(base({ claims: [...base().claims, found] }));
    const line = b.targetLine!;
    expect(line[0]).toEqual({ at: at("2026-12-01", 9), value: 10 });
    const i = line.findIndex((p) => p.at === at("2026-12-04", 18));
    expect(line[i]!.value - line[i - 1]!.value).toBeCloseTo(1, 2);
    expect(line.at(-1)!.value).toBe(0);
  });

  it("counts relearning toward the pace, and a check after an undone 'I know this'", () => {
    // c0 known at the start, forgotten during teaching, then relearned: the line dropped by one, so it's learned.
    const relearn = burndown(base({ evidence: [known("c0", at("2026-11-29")), missed("c0", at("2026-12-02")), known("c0", at("2026-12-04"))] }));
    expect(relearn.learnedTotal).toBe(1);
    expect(relearn.forgottenTotal).toBe(1); // net progress zero: no pace to project from
    // A Plan-stage tap, undone during teaching, then checked: learned.
    const tap = { claimId: "c1", type: "self_reported" as const, confidence: null, createdAt: at("2026-11-30"), revokedAt: at("2026-12-05", 9) };
    const undone = burndown(base({ evidence: [tap, known("c1", at("2026-12-05", 15))] }));
    expect(undone.today).toBe(1);
    expect(undone.learnedTotal).toBe(1);
  });

  it("doesn't credit a check made while the idea was set aside, even if it was once on the pile", () => {
    const wrong = { claimId: "c0", type: "checked_wrong" as const, confidence: 5 as const, createdAt: at("2026-12-02") };
    const b = burndown(base({ evidence: [wrong, known("c0", at("2026-12-04"))], parkLog: [{ claimId: "c0", change: "parked", at: at("2026-12-03") }] }));
    expect(b.learnedTotal).toBe(0);
  });

  it("stays fast on a long goal with lots of practice", () => {
    const claims = Array.from({ length: 80 }, (_, i) => ({ id: `k${i}`, addedAt: at("2026-11-30"), target: i % 10 === 0, found: false }));
    const edges = claims.slice(1).map((c, i) => edge(`k${i}`, c.id));
    // Each idea learned once, then recalled again and again in Practice (which changes nothing).
    const evidence = claims.flatMap((c, i) => [
      known(c.id, new Date(2026, 11, 2 + (i % 100), 10).toISOString()),
      ...Array.from({ length: 40 }, (_, j) => ({ claimId: c.id, type: "recalled" as const, confidence: 5 as const, createdAt: new Date(2026, 11, 3 + (i % 100) + j * 7, 11, i % 60).toISOString() })),
    ]);
    const t = performance.now();
    burndown(base({ claims, edges, evidence, end: "2027-11-30", now: at("2027-11-01") }));
    expect(performance.now() - t).toBeLessThan(1500); // ~40 ms alone; generous so a busy machine doesn't flake
  });

  it("counts a check at exactly local midnight on the new day", () => {
    const b = burndown(base({ now: at("2026-12-05", 8), evidence: [known("c0", at("2026-12-05", 0))] }));
    expect(b.today).toBe(1);
    expect(row(b, "2026-12-04").learned).toBe(0);
    // A park at exactly midnight changes the new day's target, not yesterday's.
    const parked = burndown(base({ now: at("2026-12-05", 8), parkLog: [{ claimId: "c0", change: "parked", at: at("2026-12-05", 0) }] }));
    expect(row(parked, "2026-12-04").target).toBe(row(burndown(base({ now: at("2026-12-05", 8) })), "2026-12-04").target);
  });

  it("makes park-then-unpark a round trip, even when the floor swallowed most of the park", () => {
    const now = at("2026-12-06", 13);
    const plain = burndown(base({ now }));
    const ids = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"];
    const parkLog = [
      ...ids.map((c, i) => ({ claimId: c, change: "parked" as const, at: at("2026-12-06", 12, i) })),
      ...ids.map((c, i) => ({ claimId: c, change: "unparked" as const, at: at("2026-12-06", 12, 20 + i) })),
    ];
    const round = burndown(base({ now, parkLog }));
    expect(round.left).toBe(plain.left);
    expect(round.ahead! - plain.ahead!).toBeLessThan(0.2);
  });

  it("gives back exactly what a park took when it's undone days later", () => {
    const now = at("2026-12-06", 12);
    const plain = burndown(base({ now }));
    const ids = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"];
    const parkLog = [...ids.map((c) => ({ claimId: c, change: "parked" as const, at: at("2026-12-02", 12) })), ...ids.map((c) => ({ claimId: c, change: "unparked" as const, at: at("2026-12-06", 11) }))];
    const round = burndown(base({ now, parkLog }));
    expect(round.left).toBe(plain.left);
    expect(Math.abs(round.ahead! - plain.ahead!)).toBeLessThan(0.2);
    // The same for an "I know this" tap undone days later.
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-02", 12), revokedAt: at("2026-12-06", 11) };
    expect(Math.abs(burndown(base({ now, evidence: [tap] })).ahead! - plain.ahead!)).toBeLessThan(0.2);
  });

  it("brings back work set aside before the start as a fresh line, never as lost ground", () => {
    const now = at("2026-12-06", 12);
    const parkLog = [
      { claimId: "c0", change: "parked" as const, at: at("2026-11-30") },
      ...["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9"].map((c) => ({ claimId: c, change: "parked" as const, at: at("2026-12-05") })),
    ];
    const before = burndown(base({ now, parkLog }));
    const after = burndown(base({ now, parkLog: [...parkLog, { claimId: "c0", change: "unparked" as const, at: at("2026-12-06", 11) }] }));
    expect(after.left).toBe(before.left + 1);
    expect(after.ahead! - before.ahead!).toBeGreaterThan(-0.2);
  });

  it("doesn't count a slipped 'I know this' as forgetting in the pace", () => {
    const tap = { claimId: "c1", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-02") };
    const b = burndown(base({ evidence: [known("c0", at("2026-12-02")), tap, missed("c1", at("2026-12-04"))] }));
    expect(b.learnedTotal - b.forgottenTotal).toBe(1);
  });

  it("restores a shared premise fairly in either order", () => {
    // t1 <- a <- p, t2 <- b <- p: p stays needed while either branch is open.
    const claims = [
      { id: "t1", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "t2", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "a", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "b", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("a", "t1"), edge("b", "t2"), edge("p", "a"), edge("p", "b")];
    const now = at("2026-12-06", 12);
    const plain = burndown(base({ claims, edges, now }));
    const park = (c: string, h: number) => ({ claimId: c, change: "parked" as const, at: at("2026-12-02", h) });
    const back = (c: string, h: number) => ({ claimId: c, change: "unparked" as const, at: at("2026-12-05", h) });
    for (const order of [["a", "b"], ["b", "a"]]) {
      const parkLog = [park("a", 10), park("b", 11), back(order[0]!, 10), back(order[1]!, 11)];
      const round = burndown(base({ claims, edges, now, parkLog }));
      expect(round.left).toBe(plain.left);
      expect(Math.abs(round.ahead! - plain.ahead!)).toBeLessThan(0.2);
    }
  });

  it("treats a Practice miss on an 'I know this' tap as the idea coming back, not as lost ground", () => {
    const now = at("2026-12-06", 12);
    const plain = burndown(base({ now }));
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-02", 12) };
    const slipped = burndown(base({ now, evidence: [tap, missed("c0", at("2026-12-05", 12))] }));
    expect(slipped.left).toBe(plain.left);
    expect(Math.abs(slipped.ahead! - plain.ahead!)).toBeLessThan(0.2);
    expect(slipped.forgottenTotal).toBe(0); // never learned, so not forgotten
  });

  it("paces from net checked progress: ideas known by checking now that weren't at the start", () => {
    // A Plan-stage tap that slips isn't forgetting; learning two and forgetting one nets one.
    const planTap = { claimId: "c2", type: "self_reported" as const, confidence: null, createdAt: at("2026-11-30") };
    const b = burndown(base({ evidence: [planTap, known("c0", at("2026-12-02")), known("c1", at("2026-12-03")), missed("c0", at("2026-12-04")), missed("c2", at("2026-12-04"))] }));
    expect(b.netLearned).toBe(1);
    expect(b.forgottenTotal).toBe(1);
    // Known by checking at the start, forgotten and relearned: no net progress.
    const r = burndown(base({ evidence: [known("c0", at("2026-11-29")), missed("c0", at("2026-12-03")), known("c0", at("2026-12-04"))] }));
    expect(r.netLearned).toBe(0);
  });

  it("keeps a found piece's credit when it commits in the same job as a check", () => {
    // t <- m <- {p1, p2}. A check makes m known on Dec 3 (p1, p2 leave); a miss on Dec 6 brings them back.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p1", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p2", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p1", "m"), edge("p2", "m")];
    const now = at("2026-12-07", 12);
    const evidence = [known("m", at("2026-12-03", 10)), missed("m", at("2026-12-06", 10))];
    const run = (foundAt: string) =>
      burndown(base({ now, claims: [...claims, { id: "f", addedAt: foundAt, target: true, found: true }], edges, evidence }));
    const apart = run(at("2026-12-03", 15));
    const together = run(at("2026-12-03", 10));
    expect(together.left).toBe(apart.left);
    expect(Math.abs(together.ahead! - apart.ahead!)).toBeLessThan(0.15);
  });

  it("sizes a recall and a miss in one commit the same as apart", () => {
    // Targets a <- pa and b <- pb. b known (pb hidden), a open. One commit: recall a (pa leaves), miss b (pb returns).
    const claims = ["a", "b", "pa", "pb"].map((id) => ({ id, addedAt: at("2026-11-30"), target: id === "a" || id === "b", found: false }));
    const edges = [edge("pa", "a"), edge("pb", "b")];
    const now = at("2026-12-07", 12);
    const run = (missAt: string) =>
      burndown(base({ now, claims, edges, evidence: [known("b", at("2026-11-29")), known("a", at("2026-12-03", 10)), missed("b", missAt), missed("a", at("2026-12-05", 10))] }));
    const together = run(at("2026-12-03", 10));
    const apart = run(at("2026-12-03", 11));
    expect(together.left).toBe(apart.left);
    expect(Math.abs(together.ahead! - apart.ahead!)).toBeLessThan(0.15);
  });

  it("draws the target with strictly increasing times, even when several ideas return at once", () => {
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p1", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p2", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p1", "m"), edge("p2", "m")];
    const b = burndown(base({ claims, edges, parkLog: [{ claimId: "m", change: "parked", at: at("2026-12-02") }, { claimId: "m", change: "unparked", at: at("2026-12-04") }] }));
    const times = b.targetLine!.map((p) => Date.parse(p.at));
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThan(times[i - 1]!);
  });

  it("nets out ideas that slipped since the start, and a same-day miss and relearn", () => {
    // c0 known by checking at the start slips; c1 is learned: no net progress.
    const b = burndown(base({ evidence: [known("c0", at("2026-11-29")), missed("c0", at("2026-12-03")), known("c1", at("2026-12-04"))] }));
    expect(b.netLearned).toBe(0);
    // Missed and relearned the same day: nothing learned today.
    const d = burndown(base({ now: at("2026-12-05", 20), evidence: [known("c0", at("2026-12-02")), missed("c0", at("2026-12-05", 9)), known("c0", at("2026-12-05", 15))] }));
    expect(d.today).toBe(0);
  });

  it("never lowers the target for good when an idea is parked, learned elsewhere, unparked, then missed", () => {
    const now = at("2026-12-07", 12);
    const plain = burndown(base({ now, evidence: [known("c0", at("2026-12-03")), missed("c0", at("2026-12-06"))] }));
    const parkLog = [
      { claimId: "c0", change: "parked" as const, at: at("2026-12-02") },
      { claimId: "c0", change: "unparked" as const, at: at("2026-12-04") },
    ];
    const history = burndown(base({ now, parkLog, evidence: [known("c0", at("2026-12-03")), missed("c0", at("2026-12-06"))] }));
    expect(history.left).toBe(plain.left);
    expect(Math.abs(history.ahead! - plain.ahead!)).toBeLessThan(0.35);
  });

  it("doesn't let work set aside at the same instant eat a found piece's credit", () => {
    const now = at("2026-12-10", 18);
    const t = at("2026-12-10", 17);
    const parkLog = [
      { claimId: "c1", change: "parked" as const, at: t },
      { claimId: "c2", change: "parked" as const, at: t },
    ];
    const removalsOnly = burndown(base({ now, parkLog }));
    const withFound = burndown(base({ now, parkLog, claims: [...base().claims, { id: "f", addedAt: t, target: true, found: true }] }));
    expect(withFound.left).toBe(removalsOnly.left + 1);
    expect(withFound.ahead! - removalsOnly.ahead!).toBeGreaterThan(-0.2);
  });

  it("gives a forgotten premise back its line when it rejoins the plan", () => {
    // t <- p. t known (p leaves by scope), p learned elsewhere, then Practice misses t, then p: both back.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("p", "t")];
    const now = at("2026-12-07", 12);
    const plain = burndown(base({ claims, edges, now }));
    const evidence = [known("t", at("2026-12-02")), known("p", at("2026-12-03")), missed("t", at("2026-12-04")), missed("p", at("2026-12-05"))];
    const history = burndown(base({ claims, edges, now, evidence }));
    expect(history.left).toBe(plain.left);
    expect(Math.abs(history.ahead! - plain.ahead!)).toBeLessThan(0.3);
  });

  it("doesn't raise the target when an idea that isn't needed or known is unparked", () => {
    // t <- m <- p. Park p, then learn m (p no longer needed), then bring p back: nothing to give back yet.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p", "m")];
    const now = at("2026-12-06", 12);
    const parked = [{ claimId: "p", change: "parked" as const, at: at("2026-12-02") }];
    const evidence = [known("m", at("2026-12-03"))];
    const before = burndown(base({ claims, edges, now, evidence, parkLog: parked }));
    const after = burndown(base({ claims, edges, now, evidence, parkLog: [...parked, { claimId: "p", change: "unparked" as const, at: at("2026-12-05") }] }));
    expect(after.left).toBe(before.left);
    expect(Math.abs(after.ahead! - before.ahead!)).toBeLessThan(0.05);
  });

  it("doesn't raise the target when a premise learned elsewhere is unparked under an idea already known", () => {
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p", "m")];
    const now = at("2026-12-06", 12);
    const parked = [{ claimId: "p", change: "parked" as const, at: at("2026-12-02") }];
    const evidence = [known("m", at("2026-12-03")), known("p", at("2026-12-04"))];
    const before = burndown(base({ claims, edges, now, evidence, parkLog: parked }));
    const after = burndown(base({ claims, edges, now, evidence, parkLog: [...parked, { claimId: "p", change: "unparked" as const, at: at("2026-12-05") }] }));
    expect(Math.abs(after.ahead! - before.ahead!)).toBeLessThan(0.05);
  });

  it("gives back a premise's line when it's needed again after being learned elsewhere", () => {
    // t <- m <- p. Park m (p leaves with it), learn p elsewhere, bring m back: p is needed again and known.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p", "m")];
    const now = at("2026-12-07", 12);
    const evidence = [known("p", at("2026-12-04"))];
    const plain = burndown(base({ claims, edges, now, evidence }));
    const parkLog = [
      { claimId: "m", change: "parked" as const, at: at("2026-12-02") },
      { claimId: "m", change: "unparked" as const, at: at("2026-12-06") },
    ];
    const history = burndown(base({ claims, edges, now, evidence, parkLog }));
    expect(history.left).toBe(plain.left);
    expect(Math.abs(history.ahead! - plain.ahead!)).toBeLessThan(0.35);
  });

  it("credits a check that confirms an 'I know this' tap, and gives back the tap's line", () => {
    const now = at("2026-12-05", 20);
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-02") };
    const confirmed = burndown(base({ now, evidence: [tap, known("c0", at("2026-12-05", 15))] }));
    const learnedThen = burndown(base({ now, evidence: [known("c0", at("2026-12-05", 15))] }));
    expect(confirmed.today).toBe(1);
    expect(confirmed.netLearned).toBe(1);
    expect(Math.abs(confirmed.ahead! - learnedThen.ahead!)).toBeLessThan(0.35);
  });

  it("treats confirming a Plan-stage 'I know this' as upkeep, not learning", () => {
    const now = at("2026-12-05", 20);
    const planTap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-11-30") };
    const b = burndown(base({ now, evidence: [planTap, known("c0", at("2026-12-05", 15))] }));
    expect(b.today).toBe(0);
    expect(b.netLearned).toBe(0);
  });

  it("sizes a mixed Practice answer (one miss, one recall) without improving the status", () => {
    // Targets a <- {pa1, pa2}, b <- {pb1, pb2}. a known at the start, b open. Near the end: one answer misses a and
    // recalls b, swapping which premises are needed. Work left is unchanged, so the status mustn't improve.
    const ids = ["a", "b", "pa1", "pa2", "pb1", "pb2"];
    const claims = ids.map((id) => ({ id, addedAt: at("2026-11-30"), target: id === "a" || id === "b", found: false }));
    const edges = [edge("pa1", "a"), edge("pa2", "a"), edge("pb1", "b"), edge("pb2", "b")];
    const now = at("2026-12-10", 20);
    const before = burndown(base({ claims, edges, now, evidence: [known("a", at("2026-11-29"))] }));
    const t = at("2026-12-10", 19);
    const after = burndown(base({ claims, edges, now, evidence: [known("a", at("2026-11-29")), missed("a", t), known("b", t)] }));
    expect(after.left).toBe(before.left);
    expect(after.ahead! - before.ahead!).toBeLessThan(0.2);
  });

  it("doesn't credit confirming a tap on an idea that's set aside here", () => {
    const now = at("2026-12-06", 20);
    const tap = { claimId: "c0", type: "self_reported" as const, confidence: null, createdAt: at("2026-12-03") };
    const b = burndown(base({ now, parkLog: [{ claimId: "c0", change: "parked", at: at("2026-12-02") }], evidence: [tap, known("c0", at("2026-12-06", 15))] }));
    expect(b.today).toBe(0);
    expect(b.netLearned).toBe(0);
  });

  it("counts relearning a found premise that slipped before it joined the goal", () => {
    const evidence = [known("f", at("2026-11-20")), missed("f", at("2026-12-02")), known("f", at("2026-12-05", 15))];
    const b = burndown(base({ now: at("2026-12-05", 20), evidence, claims: [...base().claims, { id: "f", addedAt: at("2026-12-03"), target: true, found: true }] }));
    expect(b.today).toBe(1);
    expect(b.netLearned).toBe(1);
  });

  it("doesn't count a found piece's earlier slip against the pace", () => {
    // f was known by checking before the start, missed, then found and added to this goal.
    const evidence = [known("f", at("2026-11-20")), missed("f", at("2026-12-03"))];
    const b = burndown(base({ evidence, claims: [...base().claims, { id: "f", addedAt: at("2026-12-04"), target: true, found: true }] }));
    expect(b.netLearned).toBe(0);
  });

  it("steps your line exactly at the moment what's left changes", () => {
    const b = burndown(base({ evidence: [known("c0", at("2026-12-03", 15))] }));
    const i = b.leftLine.findIndex((p) => p.at === at("2026-12-03", 15));
    expect(b.leftLine[0]).toEqual({ at: at("2026-12-01", 9), value: 10 });
    expect(b.leftLine[i]!.value).toBe(9);
    expect(b.leftLine.at(-1)!.value).toBe(b.left);
  });

  it("ignores what happens after 'now' (a finished goal's chart stops where it was reached)", () => {
    const now = at("2026-12-05", 20);
    const plain = burndown(base({ now }));
    const later = burndown(base({ now, evidence: [missed("c0", at("2026-12-07")), known("c1", at("2026-12-08"))] }));
    expect(later.targetLine).toEqual(plain.targetLine);
    expect(later.forgottenTotal).toBe(0);
    expect(later.learnedTotal).toBe(0);
  });

  it("counts learning and forgetting on the same basis", () => {
    // Learn c0 and c1, forget c0: one idea of net progress.
    const b = burndown(base({ evidence: [known("c0", at("2026-12-02")), known("c1", at("2026-12-03")), missed("c0", at("2026-12-04"))] }));
    expect(b.learnedTotal - b.forgottenTotal).toBe(1);
    // Learn, forget, relearn c0: one.
    const r = burndown(base({ evidence: [known("c0", at("2026-12-02")), missed("c0", at("2026-12-03")), known("c0", at("2026-12-04"))] }));
    expect(r.learnedTotal - r.forgottenTotal).toBe(1);
  });

  it("gives no credit for 'finding' or 'learning' a piece that was already known", () => {
    const found = { id: "f", addedAt: at("2026-12-05", 10), target: true, found: true };
    const b = burndown(base({ claims: [...base().claims, found], evidence: [known("f", at("2026-11-20"))] }));
    expect(row(b, "2026-12-05").found).toBe(0);
    expect(b.today).toBe(0);
    expect(b.ahead).toBe(burndown(base()).ahead);
  });

  it("keeps parking neutral by its real size, even mid-chain", () => {
    // t ← m ← {p1, p2}: parking m also sets aside p1 and p2.
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "m", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p1", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "p2", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("m", "t"), edge("p1", "m"), edge("p2", "m")];
    // Neutral while the target is above zero (later, "behind" is capped at what's left; see the overdue test).
    const now = at("2026-12-02", 20);
    const before = burndown(base({ claims, edges, now }));
    const after = burndown(base({ claims, edges, now, parkLog: [{ claimId: "m", change: "parked", at: at("2026-12-02", 19) }] }));
    expect(before.left).toBe(4);
    expect(after.left).toBe(1);
    expect(after.parked).toBe(3); // the parked claim and what's only reachable through it
    expect(after.ahead! - before.ahead!).toBeLessThan(0.2); // no jump ahead
  });

  it("brings a forgotten idea back onto the pile", () => {
    const b = burndown(base({ evidence: [known("c0", at("2026-12-02")), missed("c0", at("2026-12-04"))] }));
    expect(row(b, "2026-12-02").left).toBe(9);
    expect(b.left).toBe(10);
  });

  it("never rewrites the past: today's knowledge and later links leave earlier days alone", () => {
    const claims = [
      { id: "t", addedAt: at("2026-11-30"), target: true, found: false },
      { id: "p", addedAt: at("2026-11-30"), target: false, found: false },
      { id: "q", addedAt: at("2026-11-30"), target: false, found: false },
    ];
    const edges = [edge("p", "t"), edge("q", "p", at("2026-12-05", 10))]; // q became a premise only on Dec 5
    const plain = burndown(base({ claims, edges: [edges[0]!] }));
    const later = burndown(base({ claims, edges, evidence: [known("t", at("2026-12-05", 18))] }));
    expect(later.startCount).toBe(plain.startCount);
    expect(row(later, "2026-12-04").left).toBe(row(plain, "2026-12-04").left);
  });

  it("says when the date has passed with work left", () => {
    const b = burndown(base({ now: at("2026-12-14", 12) }));
    expect(b.overdue).toBe(true);
    expect(b.daysLeft).toBe(0);
    expect(row(b, "2026-12-14").target).toBe(0);
    expect(b.ahead).toBe(-10); // never more behind than what's left
    // A gap found after the date doesn't lift the expired target.
    const late = burndown(base({ now: at("2026-12-14", 12), claims: [...base().claims, { id: "f", addedAt: at("2026-12-12"), target: true, found: true }] }));
    expect(row(late, "2026-12-14").target).toBe(0);
  });

  it("works without an end date: your line only", () => {
    const b = burndown(base({ end: null }));
    expect(b.ahead).toBeNull();
    expect(b.days.every((d) => d.target === null)).toBe(true);
  });

  it("keeps today current and the chart small for very long spans", () => {
    const b = burndown(base({ end: "2029-11-30", now: at("2027-06-01", 12), evidence: [known("c0", at("2027-06-01", 9))] }));
    expect(b.days.length).toBeLessThanOrEqual(MAX_BURNDOWN_ROWS + 3);
    expect(b.days.some((d) => d.day === "2027-06-01")).toBe(true);
    expect(b.days.at(-1)!.day).toBe("2029-11-30");
    expect(b.left).toBe(9);
    // Today counts only today, even though the rows are sampled (yesterday's learning isn't included).
    const two = burndown(base({ end: "2029-11-30", now: at("2027-06-01", 12), evidence: [known("c0", at("2027-05-31", 9)), known("c1", at("2027-06-01", 9))] }));
    expect(two.today).toBe(1);
    expect(two.learnedTotal).toBe(2); // the pace uses all learning, not just plotted rows
  });

  it("stops at what a click placed, and treats a ladder miss under it as a found gap, never as falling behind", () => {
    // T rests on P (placed by a click before the start), P on Q.
    const claims = ["T", "P", "Q"].map((id) => ({ id, addedAt: at("2026-11-30"), target: id === "T", found: false }));
    const edges = [edge("P", "T"), edge("Q", "P")];
    const click = { claimId: "P", type: "checked_correct" as const, confidence: 4 as const, createdAt: at("2026-11-30", 13), cardKind: "measure", written: false, goalId: "g" };
    const input = (evidence: BurndownInput["evidence"], now: string) => base({ claims, edges, evidence: [click, ...evidence], now, goalId: "g", measureFrom: null });
    const start = burndown(input([], at("2026-12-01", 10)));
    // Only T is left: P is placed (not taught), Q is under it.
    expect(start.startCount).toBe(1);
    // The target's probe missed earlier (before the start): no change. Then the ladder probes P and it misses.
    const probeMiss = { claimId: "P", type: "checked_wrong" as const, confidence: 4 as const, createdAt: at("2026-12-03", 10), cardKind: "probe", written: true, goalId: "g" };
    const after = burndown(input([probeMiss], at("2026-12-03", 11)));
    expect(after.left).toBe(3);
    // P and Q come back as found work: the target line steps up with them, so you're not behind.
    expect(after.ahead!).toBeGreaterThan(-0.5);
    // A pass on P instead makes it known: it was never on the pile, so no "ahead" credit either.
    const probePass = { ...probeMiss, type: "checked_correct" as const };
    const passed = burndown(input([probePass], at("2026-12-03", 11)));
    expect(passed.left).toBe(1);
    expect(passed.ahead!).toBeLessThan(0.5);
  });

  it("reaches a goal's target only through a written answer", () => {
    const claims = [{ id: "T", addedAt: at("2026-11-30"), target: true, found: false }];
    const picked = { claimId: "T", type: "checked_correct" as const, confidence: 5 as const, createdAt: at("2026-12-02"), cardKind: "check", written: false };
    expect(burndown(base({ claims, evidence: [picked] })).left).toBe(1);
    expect(burndown(base({ claims, evidence: [{ ...picked, written: true }] })).left).toBe(0);
  });
});
