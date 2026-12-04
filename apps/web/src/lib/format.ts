import type { ClaimStatus, Stage } from "@lati/contracts";

export const STAGES: { id: Stage; label: string }[] = [
  { id: "draft", label: "Draft" },
  { id: "measure", label: "Measure" },
  { id: "plan", label: "Plan" },
  { id: "teach", label: "Teach" },
  { id: "done", label: "Done" },
];

export const STAGE_HINT: Record<Stage, string> = {
  draft: "Sizing your goal: breaking it into the ideas it rests on.",
  measure: "Sizing your goal: finding what you already know, so only what's left counts.",
  plan: "Your path. Mark what you already know, set aside what you don't need, then start from the plan in the chat.",
  teach: "Each idea you really understand pushes your line down.",
  paused: "Paused between milestones: nothing runs until you start the next one.",
  done: "Goal reached. What you learned now feeds Practice.",
};

export const STATUS_LABEL: Record<ClaimStatus, string> = {
  known: "Known",
  unknown: "To learn",
  parked: "Still to crack",
  pending: "Drafting",
};

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function dueLabel(iso: string | null): string {
  if (!iso) return "—";
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return "due now";
  const days = Math.ceil(diff / 86_400_000);
  return days === 1 ? "tomorrow" : `in ${days} days`;
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}
