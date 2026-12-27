import type { Fact, FactDirection, FactLine, FactProgress, FactScore, RecallForm, RecallKind, RecallOutcome } from "@lati/contracts";

/** New and due facts asked in one sitting. Misses come back once within it. */
export const ROUND_SIZE = 6;
export const MAX_FACTS_PER_CALL = 100;
export const MAX_FACTS_PER_MILESTONE = 300;
/** Sooner than this after the answer was on screen, a right answer says little about memory, so it isn't counted. */
export const RECALL_GAP_MS = 4 * 60 * 60 * 1000;

const tidy = (s: string): string =>
  s
    .normalize("NFKC")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const loosen = (s: string): string => {
  const base = tidy(s).toLowerCase();
  // Latin accents only: in other scripts such a mark makes a different letter.
  const plain = base
    .normalize("NFD")
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
    .normalize("NFC")
    .replace(/^["']+|["'.,;]+$/g, "")
    .trim();
  return plain || base;
};

export const answerKey = (s: string, exact: boolean): string => (exact ? tidy(s) : loosen(s));

export function accepts(response: string, accepted: readonly string[], exact: boolean): boolean {
  const given = answerKey(response, exact);
  return given !== "" && accepted.some((a) => answerKey(a, exact) === given);
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

export function isClose(response: string, accepted: readonly string[]): boolean {
  const given = loosen(response);
  return accepted.some((a) => {
    const want = loosen(a);
    if (want.length < 5 || /\d/.test(want)) return false;
    const d = distance(given, want);
    return d <= (want.length >= 9 ? 2 : 1);
  });
}

/** Two facts are the same one when they ask the same thing about the same cue and want the same answer. */
export const factNorm = (f: { ask: string; cue: string; answer: string }): string => JSON.stringify([loosen(f.ask), tidy(f.cue).toLowerCase(), tidy(f.answer)]);
export const pairNorm = (f: { cue: string; answer: string }): string => JSON.stringify([tidy(f.cue).toLowerCase(), tidy(f.answer)]);

export interface AttemptLike {
  kind: RecallKind;
  outcome: RecallOutcome;
  form: RecallForm;
  disputed: boolean;
}

/** Only an unaided first answer counts. Being shown a new fact isn't an attempt to recall it. */
export const counts = (a: AttemptLike): boolean => a.kind === "first" && a.outcome !== "shown" && !a.disputed;

export function scoreOf(attempts: readonly AttemptLike[]): FactScore {
  const score = { recalled: 0, attempts: 0, recognized: 0, choiceAttempts: 0 };
  for (const a of attempts) {
    if (!counts(a)) continue;
    if (a.form === "typed") {
      score.attempts++;
      if (a.outcome === "recalled") score.recalled++;
    } else {
      score.choiceAttempts++;
      if (a.outcome === "recalled") score.recognized++;
    }
  }
  return score;
}

/** Oldest first. Held: the latest answer that counts was right. */
export function itemState(attempts: readonly AttemptLike[]): { state: FactLine["state"]; form: RecallForm | null } {
  if (attempts.length === 0) return { state: "new", form: null };
  const latest = attempts.findLast(counts);
  return latest?.outcome === "recalled" ? { state: "held", form: latest.form } : { state: "learning", form: null };
}

export interface ItemStatus {
  state: FactLine["state"];
  form: RecallForm | null;
  dueAt: string | null;
}

export function factProgress(items: readonly ItemStatus[], now: string): FactProgress {
  const held = items.filter((i) => i.state === "held");
  const upcoming = items.flatMap((i) => (i.dueAt && i.dueAt > now ? [i.dueAt] : [])).toSorted();
  return {
    total: items.length,
    tried: items.filter((i) => i.state !== "new").length,
    held: held.length,
    recognizedOnly: held.filter((i) => i.form === "choice").length,
    due: items.filter((i) => i.dueAt !== null && i.dueAt <= now).length,
    nextDue: upcoming[0] ?? null,
  };
}

/** The right answer among up to three others. Null when there aren't two different wrong ones to offer. */
export function recallOptions(answer: string, accepted: readonly string[], others: readonly string[], exact: boolean, random: () => number = Math.random): string[] | null {
  const seen = new Set([answer, ...accepted].map((a) => answerKey(a, exact)));
  const wrong: string[] = [];
  for (const o of others) {
    const key = answerKey(o, exact);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    wrong.push(o);
    if (wrong.length === 3) break;
  }
  if (wrong.length < 2) return null;
  const options = [...wrong];
  options.splice(Math.floor(random() * (options.length + 1)), 0, answer);
  return options;
}

type Askable = Pick<Fact, "cue" | "answer" | "accept" | "cueAccept" | "lookalikes" | "cueLookalikes" | "exact">;

export const wanted = (f: Pick<Askable, "cue" | "answer" | "accept" | "cueAccept">, direction: FactDirection): { answer: string; accepted: string[] } =>
  direction === "forward" ? { answer: f.answer, accepted: [f.answer, ...f.accept] } : { answer: f.cue, accepted: [f.cue, ...f.cueAccept] };

/** The one way options are made: what a set is checked against when it's saved is what the learner gets. */
export function optionsFor(fact: Askable, direction: FactDirection, others: readonly Pick<Askable, "cue" | "answer">[], random?: () => number): string[] | null {
  const { answer, accepted } = wanted(fact, direction);
  const wrong = direction === "forward" ? [...fact.lookalikes, ...others.map((o) => o.answer)] : [...fact.cueLookalikes, ...others.map((o) => o.cue)];
  return recallOptions(answer, accepted, wrong, fact.exact, random);
}
