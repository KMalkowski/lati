
const MAX_FIRST_MILESTONES = 10;
export const MAX_MILESTONES = 30;
const MAX_CAPSTONE_CRITERIA = 6;

interface OutlineDraft {
  capstone: { name: string } | null;
  milestones: readonly { key: string; name: string; after: readonly string[]; facts?: { only: boolean } }[];
}

/** Facts-only milestones are finished by recalling them, so they put nothing in the final task. */
export const isFactsOnly = (m: { facts?: { only: boolean } }): boolean => m.facts?.only === true;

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
  const ideas = ms.filter((m) => !isFactsOnly(m)).length;
  if (ideas === 0 && outline.capstone) return "A goal made only of facts has no capstone: recalling them is the finish. Set it to null.";
  if (ideas >= 2 && !outline.capstone) return "With two or more milestones, add a capstone: what holds the subject together.";
  if (ms.length === 1 && outline.capstone && !existing) return "A goal with one milestone has no capstone: drop it, or add milestones.";
  return null;
}

export function orderLoop(ms: readonly { key: string; after: readonly string[] }[]): [string, string] | null {
  const after = new Map(ms.map((m) => [m.key, m.after]));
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

export function capstoneCriteria(reached: readonly { key: string; canDo: string }[]): { id: string; criterion: string }[] {
  const n = reached.length;
  if (n === 0) return [];
  const groups = Math.min(n, MAX_CAPSTONE_CRITERIA);
  const out: { id: string; criterion: string }[] = [];
  let i = 0;
  for (let g = 0; g < groups; g++) {
    const size = Math.floor(n / groups) + (g < n % groups ? 1 : 0);
    const members = reached.slice(i, i + size);
    i += size;
    out.push({ id: `m:${members.map((m) => m.key).join("+")}`, criterion: members.map((m) => m.canDo).join("; and ") });
  }
  return out;
}

export const TRADEOFF_ID = "tradeoff";
