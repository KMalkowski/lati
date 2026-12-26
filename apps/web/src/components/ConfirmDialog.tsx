import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Asks before something that can't be undone. Cancel has focus, so a stray Enter does nothing harmful; Escape or a
 * click outside cancels. While the action runs the buttons wait, and a failure is shown here instead of lost.
 */
export function ConfirmDialog(props: {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
  /** Red for what can't be undone (the default); the accent for a step that can be taken back (say, Wrap up). */
  tone?: "danger" | "accent";
}) {
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busyRef = useRef(false);
  busyRef.current = busy;
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const cancel = () => panel.current?.querySelector<HTMLButtonElement>("[data-cancel]");
    (panel.current?.querySelector<HTMLElement>("[data-initial-focus]") ?? cancel())?.focus();
    // Modal: keys are handled wherever focus is, and focus that wanders behind (say, a card unlocking) comes back.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!busyRef.current) closeRef.current();
      } else if (e.key === "Tab") {
        const buttons = [...(panel.current?.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)") ?? [])];
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        buttons[(i + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) cancel()?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus, true);
      // What opened it may be gone (its row was deleted): keyboard users land on the sidebar's first chat instead.
      if (opener?.isConnected) opener.focus();
      else if (document.activeElement === document.body) document.querySelector<HTMLElement>("[data-chat-row]")?.focus();
    };
  }, []);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm();
      props.onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return createPortal(
    <div className="no-drag vv-fixed fixed inset-0 z-50 grid place-items-center bg-black/25 p-6 dark:bg-black/45 max-md:place-items-end max-md:p-0" onMouseDown={(e) => e.target === e.currentTarget && !busy && props.onClose()}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        tabIndex={-1}
        className="rise outline-none w-full max-w-[380px] rounded-xl border border-line bg-surface p-5 shadow-2xl max-md:max-w-none max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <h2 id={`${id}-title`} className="text-[14.5px] font-semibold text-ink max-md:text-[17px]">
          {props.title}
        </h2>
        {/* A long body (say, many goals going with a topic) scrolls; the buttons stay in view. */}
        <div id={`${id}-body`} className="mt-2 max-h-[min(55vh,420px)] overflow-y-auto text-[13px] leading-relaxed text-ink-2 max-md:max-h-[calc(var(--app-h,100dvh)*0.6)] max-md:text-[15px]">
          {props.body}
        </div>
        {error && <p className="mt-3 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2 max-md:[&>button]:min-h-11 max-md:[&>button]:flex-1 max-md:[&>button]:text-[15px]">
          <button
            type="button"
            data-cancel
            disabled={busy}
            onClick={props.onClose}
            className="rounded-lg border border-line bg-surface px-3.5 py-1.5 text-[13px] text-ink-2 transition hover:border-line-strong hover:text-ink disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirm()}
            className={
              props.tone === "accent"
                ? "rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
                : "rounded-lg bg-danger-solid px-3.5 py-1.5 text-[13px] font-medium text-danger-ink transition hover:opacity-90 disabled:opacity-60"
            }
          >
            {busy ? props.busyLabel : props.confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
