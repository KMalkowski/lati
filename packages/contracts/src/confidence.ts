/**
 * The confidence scale, kept free of zod so the renderer can import it without the schema library.
 * 1 (unsure) to 5 (sure). A right answer below CONFIDENT is a guess: it doesn't count as known.
 */
export const CONFIDENT = 3;

export const CONFIDENCE_LEVELS = [
  { id: 1, label: "Unsure" },
  { id: 2, label: "Hunch" },
  { id: 3, label: "Think so" },
  { id: 4, label: "Pretty sure" },
  { id: 5, label: "Sure" },
] as const;

/** A right answer at this confidence is a guess. No confidence (a self-report, an old note) isn't a guess. */
export function isGuess(c: number | null): boolean {
  return c !== null && c < CONFIDENT;
}

export function confidenceLabel(c: number): string {
  return CONFIDENCE_LEVELS.find((x) => x.id === c)?.label ?? `${c}/5`;
}
