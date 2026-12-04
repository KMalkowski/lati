/**
 * A tree goal's outline: milestones in order (order only, never links in the knowledge graph) and the final task's
 * criteria. Pure rules, shared by the engine and its tests.
 */

/** Most milestones in a first outline (more can be added after Start). */
export const MAX_FIRST_MILESTONES = 10;
/** Most milestones a goal can ever hold. */
export const MAX_MILESTONES = 30;
/** Most criteria on the final task before related skills are grouped. */
export const MAX_CAPSTONE_CRITERIA = 6;

export interface OutlineDraft {
  capstone: { name: string } | null;
  milestones: readonly { key: string; name: string; after: readonly string[] }[];
}

/**
 * Why an outline can't be used, or null. `existing`: after Start, the keys already in the goal (started ones can't be
 * renamed away, and the size limit is the goal's, not a first outline's).
 */
export function outlineProblem(outline: OutlineDraft, existing: readonly string[] | null = null): string | null {
  const ms = outline.milestones;
  if (ms.length === 0) return "Give the outline at least one milestone.";
  if (!existing && ms.length > MAX_FIRST_MILESTONES) return `A first outline has at most ${MAX_FIRST_MILESTONES} milestones: merge the smaller ones (more can be added later).`;
  if (ms.length > MAX_MILESTONES) return `A goal holds at most ${MAX_MILESTONES} milestones.`;
  const keys = new Set<string>();
  const names = new Set<string>();
  for (const m of ms) {
    if (keys.has(m.key)) return `Two milestones share the key "${m.key}". Give each its own.`;
    keys.add(m.key);
    const n = m.name.trim().toLowerCase();
    if (names.has(n)) return `Two milestones are both called "${m.name}". Merge them or rename one.`;
    names.add(n);
  }
  const missing = (existing ?? []).filter((k) => !keys.has(k));
  if (missing.length > 0) return `Keep every milestone already in the goal (same keys): ${missing.join(", ")}.`;
  const byKey = new Map(ms.map((m) => [m.key, m]));
  for (const m of ms) {
    for (const a of m.after) {
      if (a === m.key) return `"${m.name}" can't come after itself.`;
      if (!byKey.has(a)) return `"${m.name}" comes after "${a}", which isn't a milestone key.`;
    }
  }
  const loop = orderLoop(ms);
  if (loop) {
    const [a, b] = loop;
    return `"${byKey.get(a)!.name}" can't come after "${byKey.get(b)!.name}": "${byKey.get(b)!.name}" already comes after "${byKey.get(a)!.name}".`;
  }
  if (ms.length >= 2 && !outline.capstone) return "With two or more milestones, add a capstone: what holds the subject together.";
  if (ms.length === 1 && outline.capstone && !existing) return "A goal with one milestone has no capstone: drop it, or add milestones.";
  return null;
}

/**
 * A loop in the order, as one "comes after" pair that closes it: [a, b] means a is listed as coming after b while b
 * already (directly or through others) comes after a. Null when there's none.
 */
export function orderLoop(ms: readonly { key: string; after: readonly string[] }[]): [string, string] | null {
  const after = new Map(ms.map((m) => [m.key, m.after]));
  // Does `from` come after `to`, directly or through others?
  const comesAfter = (from: string, to: string, seen = new Set<string>()): boolean => {
    for (const a of after.get(from) ?? []) {
      if (a === to) return true;
      if (seen.has(a)) continue;
      seen.add(a);
      if (comesAfter(a, to, seen)) return true;
    }
    return false;
  };
  for (const m of ms) for (const a of m.after) if (comesAfter(a, m.key)) return [m.key, a];
  return null;
}

/** Kept milestones (not dropped) that can start: everything they come after is reached or dropped. */
export function startable<M extends { key: string; after: readonly string[]; dropped?: boolean }>(ms: readonly M[], reached: ReadonlySet<string>): M[] {
  const kept = new Set(ms.filter((m) => !m.dropped).map((m) => m.key));
  return ms.filter((m) => !m.dropped && !reached.has(m.key) && m.after.every((a) => !kept.has(a) || reached.has(a)));
}

/**
 * The final task's skill criteria: one per reached milestone, in order; past MAX_CAPSTONE_CRITERIA, neighbours are
 * grouped (in order) so there are at most that many. Ids name their members, so a criterion met earlier stays met while
 * its members are the same.
 */
export function capstoneCriteria(reached: readonly { key: string; canDo: string }[]): { id: string; criterion: string }[] {
  const n = reached.length;
  if (n === 0) return [];
  const groups = Math.min(n, MAX_CAPSTONE_CRITERIA);
  const out: { id: string; criterion: string }[] = [];
  let i = 0;
  for (let g = 0; g < groups; g++) {
    // Spread the remainder over the first groups.
    const size = Math.floor(n / groups) + (g < n % groups ? 1 : 0);
    const members = reached.slice(i, i + size);
    i += size;
    out.push({ id: `m:${members.map((m) => m.key).join("+")}`, criterion: members.map((m) => m.canDo).join("; and ") });
  }
  return out;
}

/** The id of the final task's tradeoff criterion (named by the tutor on the first task; always tested again). */
export const TRADEOFF_ID = "tradeoff";
