import { Menu as MenuIcon } from "lucide-react";
import { createContext, useContext, useEffect } from "react";
import { cx } from "../lib/format.ts";

/** The phone drawer that holds the sidebar. `phone` is false on wider windows, where the sidebar is always there. */
export const MobileNavContext = createContext<{ phone: boolean; open: boolean; setOpen: (open: boolean) => void }>({
  phone: false,
  open: false,
  setOpen: () => {},
});

export function useMobileNav() {
  return useContext(MobileNavContext);
}

/** The ☰ button that opens the drawer. Renders nothing on wider windows. */
export function NavButton({ className }: { className?: string }) {
  const nav = useMobileNav();
  if (!nav.phone) return null;
  return (
    <button
      type="button"
      data-nav-button
      aria-label="Open navigation"
      aria-expanded={nav.open}
      onClick={() => nav.setOpen(true)}
      className={cx("no-drag grid size-10 shrink-0 place-items-center rounded-lg text-ink-2 transition hover:bg-raised active:bg-raised", className)}
    >
      <MenuIcon size={20} />
    </button>
  );
}

/**
 * Keeps `--app-h` and `--app-top` on <html> in step with the visual viewport, so on a phone the app shrinks above the
 * on-screen keyboard (the composer and sheets stay in view) instead of being pushed under it.
 */
export function useVisualViewport(enabled: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement.style;
    if (!enabled || !vv) {
      root.removeProperty("--app-h");
      root.removeProperty("--app-top");
      return;
    }
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        root.setProperty("--app-h", `${Math.round(vv.height)}px`);
        root.setProperty("--app-top", `${Math.max(0, Math.round(vv.offsetTop))}px`);
        // iOS scrolls the page to show a focused field; the app is pinned, so undo that scroll.
        if (window.scrollY !== 0 && vv.offsetTop === 0) window.scrollTo(0, 0);
      });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      root.removeProperty("--app-h");
      root.removeProperty("--app-top");
    };
  }, [enabled]);
}
