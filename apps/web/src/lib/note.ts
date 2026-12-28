import { useSyncExternalStore } from "react";

/** The Think aloud note: one per chat, written beside the lesson and sent with the next answer. */
export const noteKey = (chatId: string) => `note:${chatId}`;

const STORED = "lati.note";
const QUOTE_MAX = 280;

const stored = () => {
  try {
    return localStorage.getItem(STORED) === "open";
  } catch {
    return false;
  }
};

let open = stored();
/** Counts requests to put the cursor in the note. */
let focus = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = () => {
  for (const listener of listeners) listener();
};

export function setNoteOpen(next: boolean, takeFocus = next): void {
  open = next;
  if (takeFocus) focus++;
  try {
    localStorage.setItem(STORED, next ? "open" : "closed");
  } catch {
    // Private windows can refuse storage; the note still opens.
  }
  changed();
}

export function useNoteOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open, () => open);
}

export function useNoteFocus(): number {
  return useSyncExternalStore(subscribe, () => focus, () => focus);
}

/** Selected lesson text as one quoted line. */
export function quoteLine(selected: string): string {
  const flat = selected.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const cut = flat.length > QUOTE_MAX ? `${flat.slice(0, QUOTE_MAX).trimEnd()}…` : flat;
  return `“${cut}”`;
}

/** Adds a quote to the note on its own line, leaving the next line ready for what they think of it. */
export function addQuote(note: string, selected: string): string {
  const quote = quoteLine(selected);
  if (!quote) return note;
  const before = note.trimEnd();
  return `${before ? `${before}\n\n` : ""}${quote}\n`;
}

/** Adds pasted or dictated words to the end of the note. */
export function addWords(note: string, words: string): string {
  const added = words.trim();
  if (!added) return note;
  if (!note.trim()) return added;
  return /\s$/.test(note) ? note + added : `${note} ${added}`;
}

export const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
