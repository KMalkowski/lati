import type { FactLine, FactProgress, FactScore, RecallResult } from "@lati/contracts";
import { dueLabel } from "./format.ts";

/** Recall and recognition are never added up: picking from options is easier than producing the answer. */
export function scoreLabel(s: FactScore): string {
  const parts = [s.attempts > 0 ? `Recalled ${s.recalled} of ${s.attempts}` : "", s.choiceAttempts > 0 ? `Recognized ${s.recognized} of ${s.choiceAttempts}` : ""].filter(Boolean);
  return parts.join(" · ") || "Not tried yet";
}

export function shortScore(f: Pick<FactLine, "score" | "state">): string {
  const { recalled, attempts, recognized, choiceAttempts } = f.score;
  if (attempts > 0) return `${recalled}/${attempts}`;
  if (choiceAttempts > 0) return `${recognized}/${choiceAttempts} picked`;
  return f.state === "new" ? "New" : "Shown";
}

export function progressLabel(p: FactProgress): string {
  const recalled = p.held - p.recognizedOnly;
  if (p.recognizedOnly === 0) return `${recalled} of ${p.total} recalled`;
  if (recalled === 0) return `${p.recognizedOnly} of ${p.total} recognized`;
  return `${recalled} recalled and ${p.recognizedOnly} recognized, of ${p.total}`;
}

/** What's left before a set of facts is done, and when. */
export function restLabel(p: FactProgress): string {
  const untried = p.total - p.tried;
  const parts = [untried > 0 ? `${untried} not tried yet` : "", p.due > 0 ? `${p.due} due now` : p.held < p.total && p.nextDue ? `more ${dueLabel(p.nextDue)}` : ""].filter(Boolean);
  return parts.join(" · ");
}

export function outcomeLabel(r: Pick<RecallResult, "outcome" | "kind" | "form" | "disputed">): string {
  if (r.disputed === "open") return "Being checked";
  if (r.kind === "used") return "Slipped while using it";
  if (r.outcome === "shown") return "Shown";
  if (r.outcome === "aided") return "Right, with help";
  if (r.outcome === "missed") return "Not yet";
  return r.kind === "again" ? "Right, just after seeing it" : r.form === "choice" ? "Recognized" : "Recalled";
}

export const factMatches = (f: Pick<FactLine, "cue" | "answer">, query: string): boolean => {
  const q = query.trim().toLowerCase();
  return f.cue.toLowerCase().includes(q) || f.answer.toLowerCase().includes(q);
};
