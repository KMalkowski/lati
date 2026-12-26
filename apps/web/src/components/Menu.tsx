import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/format.ts";

/**
 * An item. `checked` (true or false) makes it a radio item (`menuitemradio`); `description` adds a line under it;
 * `disabled` items show but can't be picked, and arrow keys skip them. `onSelect` is told whether the keyboard picked it.
 * A `note` is a quiet row that takes no focus.
 */
export type MenuItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect: (how: { keyboard: boolean }) => void;
      danger?: boolean;
      description?: string;
      disabled?: boolean;
      checked?: boolean;
    }
  | { note: string }
  | "separator";

/**
 * Where a menu opens: under the button that opened it (`trigger`, so clicking it again closes the menu and a menu
 * near the bottom flips above it), or under a sidebar row for a right-click on it.
 */
export type MenuAnchor = {
  x: number;
  y: number;
  align: "left" | "right";
  /** Where to flip to when there's no room below: the menu ends just above this. */
  above: number;
  trigger?: HTMLElement;
  width?: number;
};

/**
 * Under a button. Given `span` (a sidebar row), the menu takes the row's left edge and width, so it covers the rows
 * below it whole instead of leaving slivers of their titles showing.
 */
export function anchorBelow(el: HTMLElement, span?: HTMLElement | null): MenuAnchor {
  const r = el.getBoundingClientRect();
  if (span) {
    const s = span.getBoundingClientRect();
    return { x: s.left, y: s.bottom + 4, align: "left", above: s.top - 4, trigger: el, width: s.width };
  }
  return { x: r.right, y: r.bottom + 4, align: "right", above: r.top - 4, trigger: el };
}

/** For a right-click on a sidebar row: the same place as its "···" menu, under the row and as wide, never over it. */
export function anchorUnder(row: HTMLElement): MenuAnchor {
  const s = row.getBoundingClientRect();
  return { x: s.left, y: s.bottom + 4, align: "left", above: s.top - 4, width: s.width };
}

/** The menu's own place under its trigger, read again (`repositionOnScroll`); null once the trigger is off screen. */
function follow(anchor: MenuAnchor): MenuAnchor | null {
  const t = anchor.trigger;
  if (!t?.isConnected) return null;
  const r = t.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight) return null;
  return { ...anchor, x: anchor.align === "right" ? r.right : r.left, y: r.bottom + 4, above: r.top - 4 };
}

/** Keys that scroll the page: the learner's own scroll, which closes a menu that otherwise follows its trigger. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown"]);

/**
 * A small popup menu, drawn above everything (the sidebar scrolls and would clip it). Arrow keys move between items;
 * Escape, a click elsewhere or a scroll closes it. Closed from the keyboard or by choosing an item, focus goes back
 * where it was first, and then the item runs, so whatever it opens (a rename box, a dialog) takes focus from there.
 *
 * With `repositionOnScroll` (a menu opened from a trigger), Lati's own scrolling (stick-to-bottom streaming, a card
 * scrolled into view) moves the menu with its trigger instead of closing it; it closes when the trigger leaves the
 * screen, or on the learner's own wheel, touch or key scroll. `marker` sets a `data-<marker>` attribute on the menu.
 */
export function Menu({
  anchor: initial,
  items,
  onClose,
  label,
  repositionOnScroll = false,
  marker,
}: {
  anchor: MenuAnchor;
  items: MenuItem[];
  onClose: () => void;
  label: string;
  repositionOnScroll?: boolean;
  marker?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState(initial);
  useEffect(() => setAnchor(initial), [initial]);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // A pointer dismissal leaves focus where the pointer put it.
  const restore = useRef(true);
  const opener = useRef<HTMLElement | null>(null);

  // Kept on screen: flipped above its trigger or row, or nudged left when it would spill over an edge.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let left = anchor.align === "right" ? anchor.x - width : anchor.x;
    let top = anchor.y;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    if (top + height > window.innerHeight - 8) top = Math.max(8, anchor.above - height);
    setPos({ left, top });
    // Items can change while it's open (one becomes available), and so can its height.
  }, [anchor, items]);

  const follows = useRef(repositionOnScroll);
  follows.current = repositionOnScroll;
  useEffect(() => {
    opener.current = anchor.trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    // The first item that can be picked; with none, the menu itself, so its keys still work.
    const first = ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
    (first ?? ref.current)?.focus();
    const dismiss = () => {
      restore.current = false;
      close.current();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // The trigger's own click toggles the menu shut.
      if (ref.current?.contains(target) || anchor.trigger?.contains(target)) return;
      dismiss();
    };
    const onScroll = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      if (!follows.current) return dismiss();
      const next = follow(anchor);
      if (next) setAnchor(next);
      else dismiss();
    };
    // The learner's own scroll (not Lati's) closes a menu that follows its trigger.
    const onUserScroll = (e: Event) => {
      if (follows.current && !ref.current?.contains(e.target as Node)) dismiss();
    };
    // Keys work wherever focus went (a click on the menu's padding leaves it on the page).
    const onKey = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("scroll", onScroll, true);
    document.addEventListener("wheel", onUserScroll, { capture: true, passive: true });
    document.addEventListener("touchmove", onUserScroll, { capture: true, passive: true });
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("wheel", onUserScroll, true);
      document.removeEventListener("touchmove", onUserScroll, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      const back = opener.current;
      if (restore.current && back?.isConnected) back.focus();
    };
  }, [anchor.trigger]);

  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e: KeyboardEvent) => {
    // Disabled items are skipped.
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (follows.current && SCROLL_KEYS.has(e.key)) {
      onClose();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab") {
      // Tab carries on from where the menu was opened, as if it had never been: focus goes back first, then the
      // browser moves it on.
      restore.current = false;
      if (opener.current?.isConnected) opener.current.focus();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (buttons.length === 0) return;
      const next = e.key === "ArrowDown" ? (i + 1) % buttons.length : i <= 0 ? buttons.length - 1 : i - 1;
      buttons[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      buttons[e.key === "Home" ? 0 : buttons.length - 1]?.focus();
    }
  };

  const described = items.some((item) => typeof item === "object" && ("note" in item || item.description));
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      {...(marker ? { [`data-${marker}`]: "" } : {})}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, minWidth: anchor.width }}
      className={cx("no-drag fixed z-50 min-w-44 rounded-lg outline-none border border-line bg-surface p-1 shadow-lg", described && "w-max max-w-[min(300px,calc(100vw-16px))]")}
    >
      {items.map((item, i) =>
        item === "separator" ? (
          <div key={i} role="separator" className="mx-1 my-1 h-px bg-line" />
        ) : "note" in item ? (
          <div key={i} role="none" className="px-2 py-1 text-[11.5px] leading-snug text-ink-3">
            {item.note}
          </div>
        ) : (
          <button
            key={i}
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={item.checked}
            disabled={item.disabled}
            onClick={(e) => {
              const keyboard = e.detail === 0;
              onClose();
              // After the menu is gone and focus is back where it was.
              requestAnimationFrame(() => item.onSelect({ keyboard }));
            }}
            className={cx(
              "flex w-full gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] outline-none max-md:py-2.5 max-md:text-[15px] enabled:hover:bg-raised focus-visible:bg-raised disabled:cursor-default",
              item.description ? "items-start" : "items-center whitespace-nowrap",
              item.disabled ? "text-ink-3" : item.danger ? "text-danger" : "text-ink-2 hover:text-ink focus-visible:text-ink",
            )}
          >
            {item.checked !== undefined ? (
              <span className="mt-[3px] grid size-3.5 shrink-0 place-items-center" aria-hidden>
                <span className={cx("size-2 rounded-full", item.checked ? "bg-accent" : "border border-line-strong")} />
              </span>
            ) : (
              item.icon && <span className={cx("grid w-3.5 shrink-0 place-items-center", item.description && "mt-[3px]")}>{item.icon}</span>
            )}
            {item.description ? (
              <span className="min-w-0">
                <span className={cx("block font-medium", item.checked && "text-ink")}>{item.label}</span>
                <span className="mt-0.5 block text-[11.5px] leading-snug text-ink-3">{item.description}</span>
              </span>
            ) : (
              item.label
            )}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
