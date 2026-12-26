import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { sendDraft, useDraft } from "../lib/drafts.ts";
import { cx } from "../lib/format.ts";
import { useTouch } from "../lib/useNarrow.ts";

export function Composer(props: {
  placeholder: string;
  /** Resolves to whether it was sent; if not, the text comes back. */
  onSend: (text: string) => Promise<boolean>;
  /** What's typed is kept under this while the box is off screen. */
  draftKey: string;
  running?: boolean;
  onStop?: () => void;
  autoFocus?: boolean;
  large?: boolean;
  hint?: string;
  seed?: { text: string; n: number };
  sending?: boolean;
  focusSignal?: number;
}) {
  const [text, setText] = useDraft(props.draftKey);
  const ref = useRef<HTMLTextAreaElement>(null);
  const touch = useTouch();
  const hint = touch && props.hint?.includes("Enter") ? undefined : props.hint;

  useEffect(() => {
    if (!props.seed) return;
    setText(props.seed.text);
    const el = ref.current;
    if (!el) return;
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length));
  }, [props.seed?.n]);

  useEffect(() => {
    if (props.focusSignal) ref.current?.focus();
  }, [props.focusSignal]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, props.large ? 260 : 200)}px`;
  }, [text, props.large]);

  useEffect(() => {
    // Don't take focus from a box being typed in elsewhere (say, a rename in the sidebar).
    const el = document.activeElement;
    const typing = (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range"].includes(el.type)) || (el instanceof HTMLTextAreaElement && el !== ref.current);
    if (typing) return;
    if (props.autoFocus && !window.matchMedia("(hover: none) and (pointer: coarse)").matches) ref.current?.focus();
  }, [props.autoFocus]);

  const send = () => {
    if (!props.sending) void sendDraft(props.draftKey, props.onSend);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touch) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div
      className={cx(
        "rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.12)] transition focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15",
        props.large ? "p-3" : "p-2",
      )}
    >
      <textarea
        ref={ref}
        rows={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
        placeholder={props.placeholder}
        className={cx(
          "block w-full resize-none bg-transparent px-2 text-ink outline-none! placeholder:text-ink-3",
          props.large ? "min-h-[56px] py-1.5 text-[16px] leading-relaxed" : "min-h-[24px] py-1 text-[14px]",
        )}
      />
      <div className="mt-1 flex items-center gap-2 pl-2">
        <span className="truncate text-[11.5px] text-ink-3">{hint}</span>
        <div className="ml-auto">
          {props.running && props.onStop && !text.trim() ? (
            <button
              type="button"
              onClick={props.onStop}
              className="grid size-8 place-items-center rounded-full bg-ink text-canvas transition hover:opacity-85 max-md:size-10"
              title="Stop"
              aria-label="Stop"
            >
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => send()}
              disabled={!text.trim() || props.sending}
              className="grid size-8 place-items-center rounded-full bg-accent text-accent-ink transition enabled:hover:opacity-90 disabled:bg-sunken disabled:text-ink-3 max-md:size-10"
              title={touch ? "Send" : "Send (Enter)"}
              aria-label="Send"
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
