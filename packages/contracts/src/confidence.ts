export const CONFIDENT = 3;

export const CONFIDENCE_LEVELS = [
  { id: 1, label: "Unsure" },
  { id: 2, label: "Hunch" },
  { id: 3, label: "Think so" },
  { id: 4, label: "Pretty sure" },
  { id: 5, label: "Sure" },
] as const;

export function isGuess(c: number | null): boolean {
  return c !== null && c < CONFIDENT;
}

export function confidenceLabel(c: number): string {
  return CONFIDENCE_LEVELS.find((x) => x.id === c)?.label ?? `${c}/5`;
}
