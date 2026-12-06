import type { Card, CardEvent } from "@lati/contracts";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "../lib/rpc.ts";

/** Cards drawn without a verdict this session: the first time one is drawn with a verdict, that's `verdict_rendered`. */
const awaitingVerdict = new Set<string>();
/** Cards already logged as answerable this session. */
const answerableLogged = new Set<string>();
/**
 * The latest `returned` per card. Focus and visibility often change together, and a remount (StrictMode, a quick
 * re-render) repeats the mount: within a second, one return, one reply. A second `returned` would also hide the cue,
 * since the server reads the latest event's age.
 */
const lastReturned = new Map<string, { at: number; reply: Promise<boolean> }>();

/**
 * The card's instruments (flow.md §4), logged fire-and-forget, and the resume cue (§5), asked only at a return: when
 * the open card mounts or opens, or the window becomes visible or focused again. Never on a periodic reload.
 *
 * Returns whether to show the cue (for this visit, until the card is answered), and `input` and `submitted`, which the
 * form calls on the first pick or keystroke and once the answer is sent.
 */
export function useCardEvents(opts: { chatId: string | undefined; card: Card; open: boolean; locked: boolean; scopeRef: RefObject<HTMLElement | null> }) {
  const { chatId, card, open, locked, scopeRef } = opts;
  const cardId = card.id;
  const [cue, setCue] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const log = useCallback(
    (event: CardEvent, duringFinishing?: boolean) => (chatId ? rpc("cards.event", { chatId, cardId, event, ...(duringFinishing ? { duringFinishing } : {}) }) : null),
    [chatId, cardId],
  );
  const fire = useCallback((event: CardEvent, duringFinishing?: boolean) => void log(event, duringFinishing)?.catch(() => {}), [log]);

  useEffect(() => {
    if (card.verdict === null) awaitingVerdict.add(cardId);
    else if (awaitingVerdict.delete(cardId)) fire("verdict_rendered");
  }, [card.verdict, cardId, fire]);

  useEffect(() => {
    if (!open || locked || answerableLogged.has(cardId)) return;
    answerableLogged.add(cardId);
    fire("answerable");
  }, [open, locked, cardId, fire]);

  // The cue is for this visit: answering the card ends it.
  useEffect(() => {
    if (!open) setCue(false);
  }, [open]);

  useEffect(() => {
    const el = scopeRef.current;
    if (!open || !chatId || !el) return;
    let inView = false;
    // In view, focused and visible right now (one stretch logs one `exposed`), and seen since the last `left`.
    let stretch = false;
    let seen = false;
    // `exposed` waits for the `returned` before it: the server reads the latest event to decide the cue.
    let gate: Promise<unknown> = Promise.resolve();
    let live = true;

    const shown = () => inView && document.visibilityState === "visible" && document.hasFocus();
    const update = () => {
      if (shown()) {
        if (stretch) return;
        stretch = true;
        seen = true;
        void gate.then(() => live && fire("exposed"));
      } else stretch = false;
    };
    const leave = () => {
      if (!seen) return;
      seen = false;
      fire("left");
    };
    const back = () => {
      const now = Date.now();
      let last = lastReturned.get(cardId);
      if (!last || now - last.at >= 1000) {
        const reply = log("returned");
        last = { at: now, reply: reply ? reply.then((r) => r.cue).catch(() => false) : Promise.resolve(false) };
        lastReturned.set(cardId, last);
      }
      gate = last.reply.then((show) => {
        if (show && live && openRef.current) setCue(true);
      });
    };

    const io = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        // Half the card, or half the window for a card taller than it.
        const viewport = entry?.rootBounds?.height ?? window.innerHeight;
        inView = !!entry && entry.isIntersecting && (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= viewport / 2);
        update();
      },
      { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1] },
    );
    const onBlur = () => {
      update();
      leave();
    };
    const onFocus = () => {
      back();
      update();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") back();
      else leave();
      update();
    };
    back();
    io.observe(el);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      io.disconnect();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      // Unmounted (another chat, the Plan tab) while still open: that's leaving. Answered isn't.
      if (openRef.current) leave();
    };
  }, [open, chatId, cardId, scopeRef, log, fire]);

  const inputSeen = useRef(false);
  const input = useCallback(() => {
    if (inputSeen.current) return;
    inputSeen.current = true;
    fire("first_input", lockedRef.current);
  }, [fire]);
  const submitted = useCallback(() => fire("submitted"), [fire]);

  return { cue, input, submitted };
}
