import type { MilestoneView, OutlineMilestone, TreeIdea, TreeView } from "@lati/contracts";

/**
 * A tree goal's plan, worked out for drawing. One readiness rule drives the Ready now chips, the node states and the
 * idea sheet, so they can't disagree: an idea is ready when it isn't held (known or placed) or set aside, and
 * everything it rests on is held.
 */

export type IdeaState = TreeIdea["state"];

/** Held: known, or placed by "Where you are". `assume` counts one more idea as known (for "what this unblocks"). */
function held(idea: TreeIdea | undefined, assume?: string): boolean {
  if (!idea) return true; // A premise outside the branch can't be drawn or learned here: it never blocks.
  return idea.id === assume || idea.state === "known" || idea.state === "placed";
}

function index(ideas: readonly TreeIdea[]): Map<string, TreeIdea> {
  return new Map(ideas.map((i) => [i.id, i]));
}

/** The ready set: every idea that isn't held or set aside and rests only on held ideas. */
export function readySet(ideas: readonly TreeIdea[], assume?: string): Set<string> {
  const byId = index(ideas);
  const out = new Set<string>();
  for (const i of ideas) {
    if (held(i, assume) || i.state === "aside") continue;
    if (i.premiseIds.every((p) => held(byId.get(p), assume))) out.add(i.id);
  }
  return out;
}

/** Each idea's state as drawn: held, aside and "learning now" as the server says; the rest ready or locked by the rule. */
export function deriveStates(ideas: readonly TreeIdea[]): Map<string, IdeaState> {
  const ready = readySet(ideas);
  return new Map(
    ideas.map((i): [string, IdeaState] => {
      if (i.state === "known" || i.state === "placed" || i.state === "aside" || i.state === "now") return [i.id, i.state];
      return [i.id, ready.has(i.id) ? "ready" : "locked"];
    }),
  );
}

/** The Ready now strip: ready ideas (not the milestone itself, not the one being learned), in the branch's order. */
export function readyNow(ideas: readonly TreeIdea[]): TreeIdea[] {
  const states = deriveStates(ideas);
  return ideas.filter((i) => !i.milestone && states.get(i.id) === "ready");
}

/** What it rests on, in the branch's order. */
export function restsOn(ideas: readonly TreeIdea[], id: string): TreeIdea[] {
  const idea = ideas.find((i) => i.id === id);
  if (!idea) return [];
  const byId = index(ideas);
  return idea.premiseIds.map((p) => byId.get(p)).filter((i): i is TreeIdea => i !== undefined);
}

/** Ideas that become ready the moment this one is known: the ready set after, less the ready set before. */
export function unlocks(ideas: readonly TreeIdea[], id: string): TreeIdea[] {
  const before = readySet(ideas);
  const after = readySet(ideas, id);
  return ideas.filter((i) => i.id !== id && after.has(i.id) && !before.has(i.id));
}

/**
 * Later dependents within the branch (not the immediate unlocks, not the milestone), each with what else it still
 * needs besides this idea. The walk stops at held ideas: what rests on them doesn't wait on this one.
 */
export function furtherOn(ideas: readonly TreeIdea[], id: string): { idea: TreeIdea; alsoNeeds: TreeIdea[] }[] {
  const byId = index(ideas);
  const dependents = new Map<string, string[]>();
  for (const i of ideas) for (const p of i.premiseIds) dependents.set(p, [...(dependents.get(p) ?? []), i.id]);
  const seen = new Set<string>();
  const walk = (from: string) => {
    for (const d of dependents.get(from) ?? []) {
      if (seen.has(d) || held(byId.get(d))) continue;
      seen.add(d);
      walk(d);
    }
  };
  walk(id);
  const now = new Set(unlocks(ideas, id).map((i) => i.id));
  return ideas
    .filter((i) => seen.has(i.id) && !now.has(i.id) && !i.milestone && i.id !== id)
    .map((idea) => ({ idea, alsoNeeds: idea.premiseIds.filter((p) => p !== id && !held(byId.get(p))).map((p) => byId.get(p)!).filter(Boolean) }));
}

/** Direct dependents (for a held idea: what it supports). */
export function supports(ideas: readonly TreeIdea[], id: string): TreeIdea[] {
  return ideas.filter((i) => i.premiseIds.includes(id));
}

/** Ideas still to learn before the milestone's check: not held, not set aside, not the milestone. */
export function moreToGo(ideas: readonly TreeIdea[]): number {
  return ideas.filter((i) => !i.milestone && !held(i) && i.state !== "aside").length;
}

/** The edges the selection lights: what it rests on, and up from it (stopping at held ideas) what it leads to. */
export function litEdges(ideas: readonly TreeIdea[], id: string | null): Set<string> {
  const out = new Set<string>();
  if (!id) return out;
  const byId = index(ideas);
  const idea = byId.get(id);
  if (!idea) return out;
  for (const p of idea.premiseIds) out.add(edgeKey(p, id));
  const up = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const i of ideas) {
      if (up.has(i.id) || held(i)) continue;
      const from = i.premiseIds.find((p) => up.has(p));
      if (from === undefined) continue;
      up.add(i.id);
      grew = true;
    }
  }
  for (const i of ideas) for (const p of i.premiseIds) if (up.has(p) && up.has(i.id)) out.add(edgeKey(p, i.id));
  return out;
}

export const edgeKey = (premise: string, dependent: string) => `${premise}>${dependent}`;

// ─── Milestones ──────────────────────────────────────────────────────────────

/** Kept milestones, in the outline's order. */
export function keptMilestones(tree: TreeView): MilestoneView[] {
  return tree.milestones.filter((m) => m.state !== "dropped").toSorted((a, b) => a.order - b.order);
}

export function droppedMilestones(tree: TreeView): MilestoneView[] {
  return tree.milestones.filter((m) => m.state === "dropped").toSorted((a, b) => a.order - b.order);
}

/** A milestone's name from its key (an idea's `from` is always a key, a dropped milestone's too). */
export function milestoneName(tree: TreeView, key: string): string {
  return tree.milestones.find((m) => m.key === key)?.name ?? key;
}

export type NextUp = { kind: "milestone"; milestone: MilestoneView } | { kind: "capstone" } | null;

/** What Start offers while paused: the final task once it's open, else the first ready milestone in order. */
export function nextUp(tree: TreeView): NextUp {
  if (tree.capstone?.state === "open") return { kind: "capstone" };
  const m = keptMilestones(tree).find((x) => x.state === "ready");
  return m ? { kind: "milestone", milestone: m } : null;
}

/** Milestones this one's reaching let start: kept ones that come after it and wait on nothing now. */
export function unlockedBy(tree: TreeView, key: string): MilestoneView[] {
  return keptMilestones(tree).filter((m) => m.after.includes(key) && m.waitsOn.length === 0 && m.state === "ready");
}

/** Which milestone the plan opens on: the current one, a stuck one, the next to start, else the last reached. */
export function defaultMilestone(tree: TreeView): string | null {
  const kept = keptMilestones(tree);
  return (
    kept.find((m) => m.state === "current")?.key ??
    kept.find((m) => m.state === "stuck")?.key ??
    kept.find((m) => m.state === "ready")?.key ??
    kept.findLast((m) => m.state === "reached")?.key ??
    kept[0]?.key ??
    null
  );
}

/** The milestone the plan shows: the one picked, while it's still kept (not dropped), else the default. */
export function selectedMilestone(tree: TreeView, key: string | null): MilestoneView | null {
  const kept = keptMilestones(tree);
  const picked = key ? kept.find((m) => m.key === key) : undefined;
  if (picked) return picked;
  const fallback = defaultMilestone(tree);
  return kept.find((m) => m.key === fallback) ?? null;
}

/** Every milestone dropped: one calm line where the plan would be (the Plan tab and the goal panel). */
export function allDropped(finished: boolean): string {
  return finished ? "Every milestone was dropped." : "Every milestone was dropped. Add one, or wrap up.";
}

// ─── The outline, before Start ───────────────────────────────────────────────

/** Ticked milestones that come after `key`, directly or further down (what unticking it would leave waiting). */
export function outlineDependents(milestones: readonly OutlineMilestone[], key: string, ticked: ReadonlySet<string>): OutlineMilestone[] {
  const out = new Set<string>();
  const walk = (k: string) => {
    for (const m of milestones) if (ticked.has(m.key) && m.after.includes(k) && !out.has(m.key)) {
      out.add(m.key);
      walk(m.key);
    }
  };
  walk(key);
  return milestones.filter((m) => out.has(m.key));
}

/** The first ticked milestone that waits on nothing ticked: where learning starts. */
export function outlineStart(milestones: readonly OutlineMilestone[], ticked: ReadonlySet<string>): string | null {
  return milestones.find((m) => ticked.has(m.key) && m.after.every((a) => !ticked.has(a)))?.key ?? null;
}

// ─── Words ───────────────────────────────────────────────────────────────────

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** "set a screen's text…" from "Set a screen's text…", for "You can now …" and "In the end you'll …". */
export function lowerFirst(s: string): string {
  if (!s) return s;
  // Keep acronyms and names as written ("CSS grids", "I").
  if (/^[A-Z]{2}/.test(s) || /^I\b/.test(s)) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** "4 days", "3 weeks", "2 months": how long between two times. */
export function spanLabel(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  const days = Math.max(1, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000));
  if (days < 14) return days === 1 ? "a day" : `${days} days`;
  if (days < 61) return `${Math.round(days / 7)} weeks`;
  const months = Math.round(days / 30);
  return months < 24 ? `${months} months` : `${Math.round(days / 365)} years`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
