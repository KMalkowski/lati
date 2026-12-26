import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/format.ts";

/**
 * A small icon that explains a control: hover or focus shows the note, a click pins it open. The note is portalled
 * (so a card's overflow can't clip it) and never takes focus, so the card's keys keep working while it's open: a
 * click inside it leaves focus on the icon. Esc, an outside click, scrolling and resizing close it.
 */
export function HelpPopover(props: { label: string; icon: ReactNode; children: ReactNode; className?: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const open = hover || focus || pinned;

  const enter = () => {
    if (leave.current) clearTimeout(leave.current);
    setHover(true);
  };
  // A short delay, so the pointer can cross from the icon to the note without it closing.
  const exit = () => {
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setHover(false), 150);
  };
  const close = () => {
    setHover(false);
    setPinned(false);
  };
  useEffect(() => () => void (leave.current && clearTimeout(leave.current)), []);

  useLayoutEffect(() => {
    if (!open || !button.current) return setPos(null);
    const r = button.current.getBoundingClientRect();
    const w = note.current?.offsetWidth ?? 260;
    const h = note.current?.offsetHeight ?? 60;
    const left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    // Above the icon when there's room, else below.
    const top = r.top - h - 6 >= 8 ? r.top - h - 6 : r.bottom + 6;
    setPos({ left, top });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      setFocus(false);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (button.current?.contains(t) || note.current?.contains(t)) return;
      close();
    };
    const dismiss = () => {
      close();
      setFocus(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={props.label}
        aria-expanded={open}
        onClick={() => setPinned((p) => !p)}
        onMouseEnter={enter}
        onMouseLeave={exit}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        className={cx("tap-area grid size-6 place-items-center rounded-md text-ink-3 transition hover:bg-raised hover:text-ink-2", open && "text-ink-2", props.className)}
      >
        {props.icon}
      </button>
      {open &&
        createPortal(
          <div
            ref={note}
            role="note"
            onMouseEnter={enter}
            onMouseLeave={exit}
            // Never takes focus: the card keeps its keys.
            onMouseDown={(e) => e.preventDefault()}
            style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}
            className="no-drag fixed z-50 max-w-[280px] rounded-lg border border-line bg-surface px-3 py-2 text-[12px] leading-snug text-ink-2 shadow-lg"
          >
            {props.children}
          </div>,
          document.body,
        )}
    </>
  );
}
