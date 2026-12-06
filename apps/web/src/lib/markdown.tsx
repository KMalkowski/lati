import DOMPurify from "dompurify";
import { memo, useMemo } from "react";
import { parseMarkdown } from "./markdown-parse.ts";

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  // Never load remote images from tutor text (the CSP blocks them too).
  if (node.tagName === "IMG" && !/^(data|blob):/i.test(node.getAttribute("src") ?? "")) node.removeAttribute("src");
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noreferrer noopener");
  }
});

export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(parseMarkdown(text), { USE_PROFILES: { html: true, mathMl: true, svg: true } });
}

export const Markdown = memo(function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className={`prose ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
});
