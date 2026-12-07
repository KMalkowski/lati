import { unescapeNewlines } from "./unescape.ts";

const FENCE = /^(`{3,}|~{3,})/;
const SEPARATOR = /^\|?[\s:|-]+\|?$/;

/** The card's one-line summary of its material once closed: a table's header, or its first line, without Markdown. */
export function materialSummary(text: string): string {
  const first = unescapeNewlines(text)
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "" && !FENCE.test(l) && !SEPARATOR.test(l));
  if (!first) return "Material";
  // Only a table row splits on its pipes; code like `a || b` keeps them.
  const cells = first.startsWith("|") ? first.split("|") : [first.replace(/^(#+|>+|[-*+]|\d+[.)])\s+/, "")];
  const plain = cells
    .map((cell) => cell.replace(/[*_`]/g, "").trim())
    .filter(Boolean)
    .join(" · ");
  if (!plain) return "Material";
  return `Material: ${plain.length > 60 ? `${plain.slice(0, 59)}…` : plain}`;
}
