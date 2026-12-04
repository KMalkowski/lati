import type { ChatKind } from "@lati/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Copy, Pencil, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { relativeTime } from "../lib/format.ts";
import { rpc } from "../lib/rpc.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import type { MenuItem } from "./Menu.tsx";
import { toast } from "./Toaster.tsx";

export interface ChatRef {
  id: string;
  title: string;
  kind: ChatKind;
  running?: boolean;
  /** Shown beside the title in a bulk delete, so sessions with the same name can be told apart. */
  updatedAt?: string;
}

interface Pending {
  chats: ChatRef[];
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Said once it's done. */
  done: string;
}

const noun = (c: ChatRef) => (c.kind === "goal" ? "goal" : c.kind === "practice" ? "practice session" : "chat");

/** What deleting costs, said once for every delete: the chat goes, what was learned stays. */
function keeps(chats: ChatRef[]): string {
  const one = chats.length === 1;
  const what = chats.some((c) => c.kind === "goal") ? (one ? "The chat, its plan and progress chart are" : "The chats, their plans and progress charts are") : one ? "The chat is" : "The chats are";
  return `${what} deleted. What you've learned stays in your knowledge graph.`;
}

/**
 * The thread controls shared by the sidebar and the chat header: rename, copy the chat's ID (to hand to whoever
 * looks into what went wrong in it), and delete, one chat or a whole section, after asking.
 */
export function useChatActions() {
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [pending, setPending] = useState<Pending | null>(null);

  const copyId = (chat: ChatRef) => {
    rpc("app.copyText", { text: chat.id }).then(
      () => toast("Chat ID copied"),
      (e: unknown) => toast(e instanceof Error ? e.message : "Couldn't copy"),
    );
  };

  const askDelete = (chats: ChatRef[], what?: string) => {
    if (chats.length === 0) return;
    const working = chats.filter((c) => c.running).length;
    const stops = working === 0 ? "" : chats.length === 1 ? " The tutor is working in it; it stops." : ` The tutor is working in ${working} of them; it stops.`;
    if (chats.length === 1) {
      const c = chats[0]!;
      setPending({ chats, title: `Delete this ${noun(c)}?`, body: <><p className="font-medium break-words text-ink">{c.title}</p><p className="mt-1.5">{keeps(chats)}{stops}</p></>, confirmLabel: "Delete", done: `Deleted “${c.title}”` });
      return;
    }
    const shown = chats.slice(0, 4);
    setPending({
      chats,
      title: `Delete ${chats.length} ${what ?? "chats"}?`,
      body: (
        <>
          <ul className="space-y-1 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink">
            {shown.map((c) => (
              <li key={c.id} className="flex items-baseline gap-2">
                <span className="line-clamp-2 min-w-0 flex-1 break-words">{c.title}</span>
                <span className="shrink-0 text-[11.5px] text-ink-2">
                  {noun(c)}
                  {c.updatedAt && ` · ${relativeTime(c.updatedAt)}`}
                </span>
              </li>
            ))}
            {chats.length > shown.length && <li className="text-ink-3">and {chats.length - shown.length} more</li>}
          </ul>
          <p className="mt-2">{keeps(chats)}{stops}</p>
        </>
      ),
      confirmLabel: `Delete ${chats.length}`,
      done: `Deleted ${chats.length} ${what ?? "chats"}`,
    });
  };

  const run = async ({ chats, done }: Pending) => {
    await rpc("chats.delete", { chatIds: chats.map((c) => c.id) });
    if (chats.some((c) => path === `/chat/${c.id}`)) void navigate({ to: "/" });
    toast(done);
  };

  const dialog = pending && (
    <ConfirmDialog title={pending.title} body={pending.body} confirmLabel={pending.confirmLabel} busyLabel="Deleting…" onConfirm={() => run(pending)} onClose={() => setPending(null)} />
  );

  /** The menu for one chat. */
  const itemsFor = (chat: ChatRef, rename: () => void): MenuItem[] => [
    { label: "Rename", icon: <Pencil size={13} />, onSelect: () => rename() },
    { label: "Copy chat ID", icon: <Copy size={13} />, onSelect: () => copyId(chat) },
    "separator",
    { label: "Delete…", icon: <Trash2 size={13} />, danger: true, onSelect: () => askDelete([chat]) },
  ];

  return { copyId, askDelete, itemsFor, dialog };
}

/**
 * Renaming a chat in place (Electron has no prompt()): Enter or leaving the box saves, Escape cancels. If saving
 * fails, the box opens again with the new name in it and says why. Finished from the keyboard (Enter, Escape), focus
 * goes to `focusAfter()`, since the box it was in is gone; a click elsewhere keeps focus where it landed.
 */
export function useRename(chat: { id: string; title: string }, focusAfter: () => HTMLElement | null) {
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState(chat.title);
  // A ref, not state: Escape (or Enter) then the box's blur must not save twice, or save a cancelled edit.
  const editing = useRef(false);
  // Called bare from handlers: an event or a frame time passed in isn't a draft.
  const start = (draft?: unknown) => {
    setTitle(typeof draft === "string" ? draft : chat.title);
    editing.current = true;
    setRenaming(true);
  };
  const stop = () => {
    editing.current = false;
    setRenaming(false);
  };
  // Not if the box opened again meanwhile (saving failed fast): that would blur it into a second save.
  const refocus = () =>
    requestAnimationFrame(() => {
      if (!editing.current) focusAfter()?.focus();
    });
  const save = async () => {
    if (!editing.current) return;
    stop();
    const next = title.trim();
    if (!next || next === chat.title) return;
    try {
      await rpc("chats.rename", { chatId: chat.id, title: next });
    } catch (e) {
      toast(`Couldn't rename: ${e instanceof Error ? e.message : String(e)}`);
      start(next);
    }
  };
  const inputProps = {
    autoFocus: true,
    value: title,
    maxLength: 200,
    "aria-label": "Chat name",
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setTitle(e.target.value),
    // All selected, with the start of the title in view (select() scrolls to its end).
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => {
      const el = e.currentTarget;
      el.setSelectionRange(0, el.value.length, "backward");
      // Chromium scrolls a focused field to its end after focus handlers run.
      requestAnimationFrame(() => (el.scrollLeft = 0));
    },
    onBlur: () => void save(),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        stop();
        refocus();
      }
    },
  };
  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void save();
    refocus();
  };
  return { renaming, start: () => start(), inputProps, onSubmit };
}
