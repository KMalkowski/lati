/**
 * Card text where the tutor wrote a newline as the two characters `\n` (it happens in tool calls): those become real
 * line breaks, so stored cards read as paragraphs too. Math and code are left alone, so `$a \neq b$` stays math.
 *
 * Math spans follow the renderer's rule (marked-katex-extension, nonStandard): `$$…$$` and `$…$`, any spacing.
 * One extra rule: a `$…$` holding a literal `\n\n` isn't math, so prices like "$10 … $20" don't hide a break.
 */
export function unescapeNewlines(text: string): string {
  if (!text.includes("\\n")) return text;
  let out = "";
  let i = 0;
  const plain = (s: string) => s.replace(/(?<!\\)\\n/g, "\n");
  while (i < text.length) {
    // Fenced code, inline code, display math, inline math: copied as they are.
    const rest = text.slice(i);
    const span =
      /^```[\s\S]*?```/.exec(rest) ??
      /^`[^`\n]*`/.exec(rest) ??
      /^\$\$[\s\S]+?\$\$/.exec(rest) ??
      (() => {
        const m = /^\$(?!\$)((?:\\.|[^\\\n$])+?)\$/.exec(rest);
        return m && !m[1]!.includes("\\n\\n") ? m : null;
      })();
    if (span) {
      out += span[0];
      i += span[0].length;
      continue;
    }
    // Plain text up to the next place a span could start.
    const next = rest.slice(1).search(/[`$]/);
    const chunk = next === -1 ? rest : rest.slice(0, next + 1);
    out += plain(chunk);
    i += chunk.length;
  }
  return out;
}
