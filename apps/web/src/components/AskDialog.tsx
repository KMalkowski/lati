import type { Card, ServerEvent } from "@lati/contracts";
import { ArrowUp, MessageCircleQuestion, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../lib/format.ts";
import { revealReply } from "../lib/replyScroll.ts";
import { Markdown } from "../lib/markdown.tsx";
import { rpc, useRpc, useServerEvent } from "../lib/rpc.ts";
import { unescapeNewlines } from "../lib/unescape.ts";

/** Unsent quick questions per card, so closing the window doesn't lose what was typed. */
const drafts = new Map<string, string>();

/**
 * Quick questions about one card, in their own small chat answered by the quick model (Settings → Quick questions).
 * It runs beside the tutor: the lesson isn't touched, and on an open card the helper won't give the answer away.
 * What was asked travels with the card's answer, so the tutor sees what was unclear.
 */
export function AskDialog(props: { onBackground?: (text: string) => void; suggestion?: string; chatId: string; card: Card; open: boolean; onClose: () => void }) {
  const { chatId, card } = props;
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(drafts.get(card.id) ?? props.suggestion ?? "");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState("");
  const { data } = useRpc("asides.get", { chatId, cardId: card.id }, (e: ServerEvent) => e.type === "aside.changed" && e.cardId === card.id);
  useServerEvent((e) => {
    if (e.type === "aside.delta" && e.cardId === card.id) setStreaming(e.text);
  });
  const running = data?.running ?? false;
  useEffect(() => {
    if (!running) setStreaming("");
  }, [running]);
  useEffect(() => {
    if (text && text !== props.suggestion) drafts.set(card.id, text);
    else drafts.delete(card.id);
  }, [card.id, text, props.suggestion]);

  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    // Modal: Escape closes from anywhere, and focus that wanders behind (say, a card unlocking) comes back.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    const onFocus = (e: FocusEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) box.current?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus, true);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  // Position once per question. Replacing the draft with the saved answer
  // must leave the reader where they are.
  const questionId = data?.messages.findLast((m) => m.role === "user")?.id;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el || !questionId) return;
    const reply = el.querySelector("[data-reply]");
    if (reply) revealReply(el, reply);
    else el.scrollTop = el.scrollHeight;
  }, [questionId]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const send = async () => {
    const q = text.trim();
    if (!q || running || sending) return;
    setSending(true);
    setError(null);
    try {
      await rpc("asides.send", { chatId, cardId: card.id, text: q });
      setText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
      box.current?.focus();
    }
  };

  const messages = data?.messages ?? [];
  const isOpen = props.open;

  return createPortal(
    <div className="no-drag vv-fixed fixed inset-0 z-50 grid place-items-center bg-black/25 p-6 dark:bg-black/45 max-md:place-items-end max-md:p-0" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className="rise flex h-[min(640px,85vh)] w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl max-md:h-[calc(var(--app-h,100dvh)-2.5rem)] max-md:max-h-none max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0"
      >
        <div className="flex items-center gap-2 border-b border-line/70 px-4 py-2.5">
          <MessageCircleQuestion size={15} className="text-accent" />
          <h2 id={`${id}-title`} className="text-[13px] font-medium text-ink">
            Ask about this question
          </h2>
          <button type="button" onClick={props.onClose} aria-label="Close" className="ml-auto grid size-7 place-items-center max-md:size-10 rounded-md text-ink-3 transition hover:bg-raised hover:text-ink">
            <X size={15} />
          </button>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
          <div className="space-y-3 px-4 py-3">
            <div className="rounded-lg bg-raised px-3 py-2">
              <Markdown text={unescapeNewlines(card.question)} className="!text-[13px] text-ink-2 line-clamp-4" />
            </div>
            {messages.length === 0 && !running && (
              <p className="text-[12.5px] leading-relaxed text-ink-3">
                Something unclear in the explanation or the question? Ask here. A quick helper answers{isOpen ? " without giving the answer away" : ""}, and your tutor sees what you asked when you answer.
              </p>
            )}
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <div className="selectable max-w-[85%] rounded-2xl rounded-br-md bg-raised px-3 py-1.5 text-[13.5px] leading-relaxed whitespace-pre-wrap text-ink">{m.text}</div>
                </div>
              ) : m.role === "error" ? (
                <p key={m.id} className="text-[12.5px] text-parked">
                  {m.text}
                </p>
              ) : (
                <Markdown key={m.id} text={m.text} className="!text-[13.5px]" />
              ),
            )}
            {running && <div data-reply>{streaming ? <Markdown text={streaming} className="caret !text-[13.5px]" /> : <p className="animate-pulse text-[12.5px] text-ink-3">Thinking…</p>}</div>}
          </div>
        </div>
        <div className="border-t border-line/70 p-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {props.onBackground && <button type="button" disabled={running || sending}
            className="mb-2 text-[12.5px] font-medium text-accent hover:underline disabled:opacity-50"
            onClick={() => props.onBackground?.(text.trim() || messages.findLast((m) => m.role === "user")?.text || "")}>
            Work on this in the lesson
          </button>}
          {error && <p className="mb-2 text-[12.5px] text-parked">{error}</p>}
          <div className="flex items-end gap-2 rounded-xl border border-line bg-canvas px-2 py-1.5 focus-within:border-line-strong">
            <textarea
              ref={box}
              value={text}
              rows={1}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder="What's unclear?"
              aria-label="Your question"
              className="block min-h-[24px] w-full resize-none bg-transparent px-1.5 py-0.5 text-[13.5px] text-ink outline-none placeholder:text-ink-3"
            />
            <button
              type="button"
              onClick={() => void send()}
              disabled={!text.trim() || running || sending}
              aria-label="Ask"
              title={running ? "Wait for the answer" : "Ask (Enter)"}
              className={cx("grid size-7 shrink-0 place-items-center rounded-lg transition max-md:size-9", text.trim() && !running && !sending ? "bg-accent text-accent-ink hover:opacity-90" : "bg-sunken text-ink-3")}
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
