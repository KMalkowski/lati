import { describe, expect, it } from "vitest";
import { Islands, OTHER_ISLAND, type TopicDef } from "./topics.ts";

const t = (key: string, kind: TopicDef["kind"], createdAt: string): TopicDef => ({ key, name: key, kind, createdAt });

describe("islands", () => {
  it("gives each claim the first topic that brought it in", () => {
    const map = new Islands(
      [t("s:Security", "session", "2026-01-01"), t("g:new", "goal", "2026-02-01")],
      [
        { claimId: "c1", topicKey: "s:Security", at: "2026-01-01" },
        { claimId: "c1", topicKey: "g:new", at: "2026-02-01" },
        { claimId: "c2", topicKey: "g:new", at: "2026-02-01" },
      ],
      [],
    );
    expect(map.homeOf("c1")).toBe("s:Security");
    expect(map.homeOf("c2")).toBe("g:new");
  });

  it("folds a goal into the earlier topic it builds on", () => {
    const map = new Islands(
      [t("s:Caching", "session", "2026-01-01"), t("g:isr", "goal", "2026-03-01")],
      [
        { claimId: "http", topicKey: "s:Caching", at: "2026-01-01" },
        { claimId: "etag", topicKey: "s:Caching", at: "2026-01-01" },
        { claimId: "isr", topicKey: "g:isr", at: "2026-03-01" },
        { claimId: "reval", topicKey: "g:isr", at: "2026-03-01" },
        { claimId: "http", topicKey: "g:isr", at: "2026-03-01" },
      ],
      [
        { premiseId: "http", claimId: "isr" },
        { premiseId: "etag", claimId: "reval" },
      ],
    );
    expect([...map.topicsOn("s:Caching")]).toEqual(["s:Caching", "g:isr"]);
    expect(map.all).toEqual([
      { id: "s:Caching", name: "s:Caching", kind: "session", subtopics: ["g:isr"] },
      { id: OTHER_ISLAND, name: "Other ideas", kind: "other", subtopics: [] },
    ]);
    expect(map.homeOf("stray")).toBe(OTHER_ISLAND);
    expect(map.homeOf("isr")).toBe("s:Caching");
    expect(map.homeOf("reval")).toBe("s:Caching");
  });

  it("keeps an unrelated goal as its own topic", () => {
    const map = new Islands(
      [t("s:Caching", "session", "2026-01-01"), t("g:french", "goal", "2026-03-01")],
      [
        { claimId: "http", topicKey: "s:Caching", at: "2026-01-01" },
        { claimId: "verbs", topicKey: "g:french", at: "2026-03-01" },
        { claimId: "tenses", topicKey: "g:french", at: "2026-03-01" },
      ],
      [{ premiseId: "verbs", claimId: "tenses" }],
    );
    expect(map.all.map((i) => i.id)).toEqual(["s:Caching", "g:french", OTHER_ISLAND]);
    expect(map.homeOf("verbs")).toBe("g:french");
  });

  it("needs more than one tie to fold a goal in", () => {
    const map = new Islands(
      [t("s:A", "session", "2026-01-01"), t("g:b", "goal", "2026-02-01")],
      [
        { claimId: "a1", topicKey: "s:A", at: "2026-01-01" },
        { claimId: "b1", topicKey: "g:b", at: "2026-02-01" },
      ],
      [{ premiseId: "a1", claimId: "b1" }],
    );
    expect(map.all.map((i) => i.id)).toEqual(["s:A", "g:b", OTHER_ISLAND]);
  });

  it("counts a claim with several links into a topic once", () => {
    const map = new Islands(
      [t("s:A", "session", "2026-01-01"), t("g:b", "goal", "2026-02-01")],
      [
        { claimId: "a1", topicKey: "s:A", at: "2026-01-01" },
        { claimId: "a2", topicKey: "s:A", at: "2026-01-01" },
        { claimId: "b1", topicKey: "g:b", at: "2026-02-01" },
        { claimId: "b2", topicKey: "g:b", at: "2026-02-01" },
      ],
      [
        { premiseId: "a1", claimId: "b1" },
        { premiseId: "a2", claimId: "b1" },
      ],
    );
    expect(map.all.map((i) => i.id)).toEqual(["s:A", "g:b", OTHER_ISLAND]);
  });

  it("keeps a reused claim in its imported session when timestamps tie", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const map = new Islands(
      [t("s:Caching", "session", at), t("g:goal", "goal", at)],
      [
        { claimId: "c1", topicKey: "g:goal", at },
        { claimId: "c1", topicKey: "s:Caching", at },
      ],
      [],
    );
    expect(map.homeOf("c1")).toBe("s:Caching");
  });

  it("counts links from reused claims too", () => {
    const map = new Islands(
      [t("s:A", "session", "2026-01-01"), t("s:B", "session", "2026-01-02"), t("g:g", "goal", "2026-03-01")],
      [
        { claimId: "a1", topicKey: "s:A", at: "2026-01-01" },
        { claimId: "a2", topicKey: "s:A", at: "2026-01-01" },
        { claimId: "b1", topicKey: "s:B", at: "2026-01-02" },
        { claimId: "b1", topicKey: "g:g", at: "2026-03-01" },
        { claimId: "g1", topicKey: "g:g", at: "2026-03-01" },
      ],
      [
        { premiseId: "a1", claimId: "b1" },
        { premiseId: "a2", claimId: "g1" },
      ],
    );
    expect(map.topicsOn("s:A").has("g:g")).toBe(true);
    expect(map.membersOf("s:A").filter((m) => m.usedElsewhere)).toEqual([{ claimId: "b1", topicKey: "g:g", usedElsewhere: true }]);
  });
});
