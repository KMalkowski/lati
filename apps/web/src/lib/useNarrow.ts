import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

/** True while the window is at most `width` px wide. */
export function useNarrow(width: number): boolean {
  const query = `(max-width: ${width}px)`;
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return narrow;
}

/** The width of an element, measured before paint and kept current. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Phone-width layout: the sidebar becomes a drawer. Matches `max-md` and mobile.css (767px). */
export const PHONE_WIDTH = 767;
export function usePhone(): boolean {
  return useNarrow(PHONE_WIDTH);
}

/** A phone, or a window as short as a phone on its side: the plan keeps its height for the diagram. */
export function useSmallScreen(): boolean {
  const query = `(max-width: ${PHONE_WIDTH}px), (max-height: 500px)`;
  const [small, setSmall] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setSmall(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return small;
}

/** A touch screen with no hover (a phone or tablet): no keyboard shortcuts to show, Enter adds a new line. */
export function useTouch(): boolean {
  const query = "(hover: none) and (pointer: coarse)";
  const [touch, setTouch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setTouch(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return touch;
}

/** Read once, outside React: a touch screen with no hover. */
export function isTouch(): boolean {
  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}
