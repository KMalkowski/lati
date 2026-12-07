import { ArrowUp, Square } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { cx } from "../lib/format.ts";

export function Composer(props: {
  placeholder: string;
  /** Resolves `false` when nothing was sent (another send was on its way): the text goes back in the box. */
  onSend: (text: string) => Promise<unknown> | void;
  running?: boolean;
  onStop?: () => void;
  autoFocus?: boolean;
  large?: boolean;
  hint?: string;
  /** Puts text in the box to edit before sending (say, an example); a new `n` puts it in again. */
  seed?: { text: string; n: number };
  /** Something was just sent (here or by a tap elsewhere): Enter waits, and what's typed stays in the box. */
  sending?: boolean;
  /** A new value puts the cursor in the box ("Something else…" on an outline). */
  focusSignal?: number;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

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
    // Not from a box the learner is typing in elsewhere (say, renaming a chat in the sidebar).
    const el = document.activeElement;
    const typing = (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range"].includes(el.type)) || (el instanceof HTMLTextAreaElement && el !== ref.current);
    if (typing) return;
    if (props.autoFocus) ref.current?.focus();
  }, [props.autoFocus]);

  const send = async () => {
    const value = text.trim();
    if (!value || props.sending) return;
    setText("");
    try {
      if ((await props.onSend(value)) === false) setText(value);
    } catch {
      setText(value); // nothing lost if it didn't go through; the caller shows why
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div
      className={cx(
        "rounded-2xl border border-line bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.12)] transition focus-within:border-line-strong",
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
          "block w-full resize-none bg-transparent px-2 text-ink outline-none placeholder:text-ink-3",
          props.large ? "min-h-[56px] py-1.5 text-[16px] leading-relaxed" : "min-h-[24px] py-1 text-[14px]",
        )}
      />
      <div className="mt-1 flex items-center gap-2 pl-2">
        <span className="truncate text-[11.5px] text-ink-3">{props.hint}</span>
        <div className="ml-auto">
          {props.running && props.onStop && !text.trim() ? (
            <button
              type="button"
              onClick={props.onStop}
              className="grid size-8 place-items-center rounded-full bg-ink text-canvas transition hover:opacity-85"
              title="Stop"
            >
              <Square size={12} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!text.trim() || props.sending}
              className="grid size-8 place-items-center rounded-full bg-accent text-accent-ink transition enabled:hover:opacity-90 disabled:bg-sunken disabled:text-ink-3"
              title="Send (Enter)"
            >
              <ArrowUp size={16} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
