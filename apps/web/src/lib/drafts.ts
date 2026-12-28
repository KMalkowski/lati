import { useSyncExternalStore } from "react";

const drafts = new Map<string, string>();
/** Drafts on their way: one at a time each, so two that fail can't come back in the wrong order. */
const sending = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function write(key: string, text: string): void {
  if (text) drafts.set(key, text);
  else drafts.delete(key);
  for (const listener of listeners) listener();
}

/** Takes the draft out of its box and sends it. If that fails it comes back, before anything typed since. */
export async function sendDraft(key: string, send: (text: string) => Promise<boolean>): Promise<void> {
  const text = drafts.get(key)?.trim();
  if (!text || sending.has(key)) return;
  sending.add(key);
  write(key, "");
  const sent = await send(text).finally(() => sending.delete(key));
  if (!sent) giveBackDraft(key, text);
}

/** Takes the draft out of its box, to send along with something else. */
export function takeDraft(key: string): string {
  const text = drafts.get(key)?.trim() ?? "";
  if (text) write(key, "");
  return text;
}

/** Puts back a draft that wasn't sent, before anything typed since. */
export function giveBackDraft(key: string, text: string): void {
  const since = drafts.get(key);
  write(key, since ? `${text}\n\n${since}` : text);
}

export function editDraft(key: string, edit: (text: string) => string): void {
  write(key, edit(drafts.get(key) ?? ""));
}

/** Text typed under `key`. It outlives the box it's typed in. */
export function useDraft(key: string): [text: string, setText: (text: string) => void] {
  const read = () => drafts.get(key) ?? "";
  return [useSyncExternalStore(subscribe, read, read), (text) => write(key, text)];
}
