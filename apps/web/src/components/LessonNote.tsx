import { ChevronDown, Info, Speech, TextQuote } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { editDraft, sendDraft, useDraft } from "../lib/drafts.ts";
import { cx } from "../lib/format.ts";
import { addQuote, addWords, noteKey, setNoteOpen, useNoteFocus, useNoteOpen, wordCount } from "../lib/note.ts";
import { isTouch, useTouch } from "../lib/useNarrow.ts";
import { HelpPopover } from "./HelpPopover.tsx";

const COLUMN = 720;
const GAP = 28;
const MIN_WIDTH = 288;
const MAX_WIDTH = 352;

/** With room in the margin the note sits beside the lesson; otherwise it docks under it. Neither covers the text. */
export function noteFits(areaWidth: number): boolean {
  return (areaWidth - COLUMN) / 2 >= MIN_WIDTH + GAP;
}

const overlayOpen = () => document.querySelector('[role="dialog"], [role="menu"]') !== null;

function typingElsewhere(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return false;
  return !el.closest("[data-lesson-note]") && el.value.trim().length > 0;
}

/**
 * The Think aloud note. It floats by the lesson from its first line, so what is said while reading has somewhere to
 * land. It goes to the tutor with the next answer, or at once, which reworks the lesson.
 */
export function LessonNote(props: {
  chatId: string;
  /** The open question: Esc and hiding the note hand it the keys. */
  cardId: string | null;
  /** Sending now pauses the lesson's question so the lesson can change. Otherwise it's a message to the tutor. */
  reworks: boolean;
  busy: boolean;
  sending: boolean;
  areaWidth: number;
  onSend: (text: string) => Promise<boolean>;
}) {
  const { cardId } = props;
  const key = noteKey(props.chatId);
  const [text, setText] = useDraft(key);
  const open = useNoteOpen();
  const focusAsked = useNoteFocus();
  const touch = useTouch();
  const box = useRef<HTMLTextAreaElement>(null);
  const beside = noteFits(props.areaWidth);
  const words = wordCount(text);

  const toCard = () => {
    const card = cardId ? document.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(cardId)}"]`) : null;
    if (card) card.focus({ preventScroll: true });
    else box.current?.blur();
  };
  const hide = () => {
    setNoteOpen(false);
    toCard();
  };

  const toEnd = () => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTop = el.scrollHeight;
  };
  const seenFocus = useRef(focusAsked);
  useEffect(() => {
    if (!open || seenFocus.current === focusAsked) return;
    seenFocus.current = focusAsked;
    toEnd();
  }, [open, focusAsked]);

  // An open note is where dictation lands, so it holds the cursor whenever a new step starts.
  useEffect(() => {
    if (!open || isTouch() || overlayOpen() || typingElsewhere() || document.activeElement === box.current) return;
    toEnd();
  }, [open, props.busy]);

  const [pick, setPick] = useState<{ text: string; left: number; top: number } | null>(null);
  useEffect(() => {
    let down = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      if (down) return;
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return setPick(null);
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const host = node instanceof Element ? node : node.parentElement;
      const quoted = selection.toString();
      if (!host?.closest("[data-transcript]") || host.closest("textarea, input") || quoted.trim().length < 2) return setPick(null);
      const rects = range.getClientRects();
      const first = rects[0] ?? range.getBoundingClientRect();
      const last = rects[rects.length - 1] ?? first;
      // A phone shows its own menu above the selection.
      const below = isTouch() || first.top < 110;
      const anchor = below ? last : first;
      setPick({
        text: quoted,
        left: Math.max(100, Math.min(anchor.left + anchor.width / 2, window.innerWidth - 100)),
        top: below ? last.bottom + 8 : first.top - 40,
      });
    };
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(read, ms);
    };
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-note-quote]")) return;
      down = true;
      setPick(null);
    };
    const onUp = () => {
      down = false;
      later(0);
    };
    const onChange = () => later(220);
    const clear = () => setPick(null);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("selectionchange", onChange);
    document.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("selectionchange", onChange);
      document.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, []);

  const quote = (selected: string) => {
    editDraft(key, (note) => addQuote(note, selected));
    document.getSelection()?.removeAllRanges();
    setPick(null);
    setNoteOpen(true);
  };

  const live = useRef({ open, pick, quote, hide });
  live.current = { open, pick, quote, hide };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "j" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || overlayOpen()) return;
      e.preventDefault();
      const now = live.current;
      if (now.pick) now.quote(now.pick.text);
      else if (now.open && document.activeElement === box.current) now.hide();
      else setNoteOpen(true);
    };
    // Dictation apps paste what was said. With the note open and no field holding the cursor, it lands in the note.
    const onPaste = (e: ClipboardEvent) => {
      if (!live.current.open || overlayOpen()) return;
      if (e.target instanceof Element && e.target.closest("textarea, input, [contenteditable]")) return;
      const said = e.clipboardData?.getData("text/plain") ?? "";
      if (!said.trim()) return;
      e.preventDefault();
      editDraft(key, (note) => addWords(note, said));
      setNoteOpen(true);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("paste", onPaste);
    };
  }, [key]);

  const quoteButton =
    pick &&
    createPortal(
      <button
        type="button"
        data-note-quote
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => quote(pick.text)}
        style={{ left: pick.left, top: pick.top }}
        className="no-drag note-quote fixed z-40 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 text-[12.5px] font-medium whitespace-nowrap text-ink shadow-lg transition hover:border-line-strong pointer-coarse:h-10 pointer-coarse:text-[14px]"
      >
        <TextQuote size={14} className="text-ink-2" /> Think aloud about this
      </button>,
      document.body,
    );

  if (!open) {
    return (
      <>
        <button
          type="button"
          onClick={() => setNoteOpen(true)}
          aria-expanded={false}
          aria-keyshortcuts="Meta+J"
          className="note-in absolute right-5 bottom-5 z-10 inline-flex h-9 items-center gap-2 rounded-full border border-line bg-surface px-3.5 text-[13px] font-medium text-ink shadow-lg transition hover:border-line-strong max-md:right-4 max-md:bottom-4 pointer-coarse:h-11 pointer-coarse:px-4 pointer-coarse:text-[14.5px]"
        >
          <Speech size={14} className="text-ink-2" />
          {words > 0 ? (
            <span>
              Think aloud <span className="font-normal text-ink-2 tabular-nums">· {words} {words === 1 ? "word" : "words"}</span>
            </span>
          ) : (
            "Think aloud"
          )}
          {!touch && <Kbd>⌘J</Kbd>}
        </button>
        {quoteButton}
      </>
    );
  }

  const canSend = text.trim().length > 0 && !props.busy && !props.sending;
  const panel = (
    <section
      data-lesson-note
      aria-label="Think aloud"
      className={cx(
        "note-in flex flex-col rounded-2xl border border-line bg-surface transition-[border-color,box-shadow] focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15",
        beside ? "max-h-[min(34rem,calc(100vh-11rem))] shadow-lg" : "shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.12)]",
      )}
    >
      <div className="flex shrink-0 items-center gap-0.5 pt-2 pr-2 pl-3.5">
        <Speech size={14} className="mr-1.5 shrink-0 text-ink-2" />
        <h2 className="text-[13px] font-medium text-ink">Think aloud</h2>
        <HelpPopover label="About thinking aloud" icon={<Info size={13} />} className="size-5">
          <div className="space-y-1.5">
            <p>
              <span className="font-medium text-ink">Say everything you’re thinking</span> as you read and work it out, half-formed parts included: what’s new, what’s unclear, what looks wrong.
            </p>
            <p>Talking is the easiest way: use your dictation app, such as Wispr Flow or Hex, or the mic on your keyboard. Typing works too.</p>
            <p>Your tutor gets it with your next answer. Select text in the lesson to quote it.</p>
            <p>
              <span className="font-medium text-ink">{props.reworks ? "Rework lesson" : "Send to tutor"}</span> sends it now
              {props.reworks ? ": the tutor explains it another way or steps back to a missing idea, and the open question pauses with no grade." : " and leaves the question open."}
            </p>
            {!touch && (
              <p>
                <Kbd>⌘J</Kbd> opens and hides the note · <Kbd>Esc</Kbd> goes back to the question · <Kbd>⌘↵</Kbd> answers
              </p>
            )}
          </div>
        </HelpPopover>
        <button
          type="button"
          onClick={hide}
          aria-label="Hide Think aloud"
          title={touch ? "Hide" : "Hide (⌘J)"}
          className="ml-auto grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-raised hover:text-ink pointer-coarse:size-10"
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <textarea
        ref={box}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          toCard();
        }}
        aria-label="What you’re thinking"
        placeholder="Say what you’re thinking as you read. What’s new, what’s unclear, what looks wrong."
        className={cx(
          "block min-h-0 w-full flex-1 resize-none bg-transparent px-3.5 pt-1.5 pb-2.5 text-[14.5px] leading-relaxed text-ink outline-none! [field-sizing:content] placeholder:text-ink-3 max-md:text-[16px] pointer-coarse:text-[16px]",
          beside ? "max-h-[22rem] min-h-[8.75rem]" : "max-h-[30vh] min-h-[4.5rem]",
        )}
      />
      <div className="flex shrink-0 items-center gap-2 border-t border-line/70 py-2 pr-2 pl-3.5">
        <p className="min-w-0 flex-1 text-[12px] leading-snug text-ink-2">{cardId ? "Goes with your answer" : "Goes with your next answer"}</p>
        <button
          type="button"
          disabled={!canSend}
          onClick={() => void sendDraft(key, props.onSend)}
          title={
            props.busy
              ? "Wait for the tutor to finish"
              : props.reworks
                ? "Send it now: the tutor explains it another way or steps back to a missing idea. This question pauses with no grade."
                : "Send it to the tutor now. The question stays open."
          }
          className="tap shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1 text-[12.5px] font-medium whitespace-nowrap text-ink-2 transition enabled:hover:border-line-strong enabled:hover:text-ink disabled:opacity-60 max-md:px-3.5 max-md:text-[14px]"
        >
          {props.sending ? "Sending…" : props.reworks ? "Rework lesson" : "Send to tutor"}
        </button>
      </div>
    </section>
  );

  return (
    <>
      {/* One tree for both places, so the box keeps its cursor when the window changes width. */}
      <div className={beside ? "absolute right-5 bottom-5 z-10" : "shrink-0 px-6 pb-5 max-md:px-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]"}>
        <div className={beside ? undefined : "mx-auto max-w-[720px]"} style={beside ? { width: Math.min(MAX_WIDTH, (props.areaWidth - COLUMN) / 2 - GAP) } : undefined}>
          {panel}
        </div>
      </div>
      {quoteButton}
    </>
  );
}

export function Kbd({ children }: { children: string }) {
  return <kbd className="rounded border border-line bg-raised px-1 font-sans text-[10.5px] text-ink-2">{children}</kbd>;
}
