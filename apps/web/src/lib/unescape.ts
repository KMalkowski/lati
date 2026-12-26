// The tutor sometimes writes a newline as `\n`; math spans must match marked-katex-extension's nonStandard rule.
export function unescapeNewlines(text: string): string {
  if (!text.includes("\\n")) return text;
  let out = "";
  let i = 0;
  const plain = (s: string) => s.replace(/(?<!\\)\\n/g, "\n");
  while (i < text.length) {
    // A `$…$` holding a literal `\n\n` isn't math, so prices like "$10 … $20" don't hide a break.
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
    const next = rest.slice(1).search(/[`$]/);
    const chunk = next === -1 ? rest : rest.slice(0, next + 1);
    out += plain(chunk);
    i += chunk.length;
  }
  return out;
}
