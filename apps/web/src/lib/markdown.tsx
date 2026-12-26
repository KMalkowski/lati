import { LessonFigure } from "../components/LessonFigure.tsx";
import { lessonParts } from "./visual.ts";
import DOMPurify from "dompurify";
import { memo, useEffect, useMemo, useRef } from "react";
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

/** Wide tables, code and formulas scroll in their own box. Only then can the keyboard stop on them (Safari never does by itself). */
function Prose({ html, className }: { html: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const boxes = el.querySelectorAll<HTMLElement>(".table-wrap, pre, .katex-display");
    if (!boxes.length) return;
    const observer = new ResizeObserver(() => {
      for (const box of boxes) {
        if (box.scrollWidth > box.clientWidth) box.tabIndex = 0;
        else box.removeAttribute("tabindex");
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [html]);
  return <div ref={ref} className={`prose ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

export const Markdown = memo(function Markdown({ text, className = "" }: { text: string; className?: string }) {
  const parts = useMemo(() => lessonParts(text, className === "caret").map((part) => typeof part === "string" ? renderMarkdown(part) : part), [text, className]);
  return <>{parts.map((part, i) => typeof part === "string"
    ? <Prose key={i} className={className} html={part} />
    : <LessonFigure key={i} data={part} />)}</>;
});
