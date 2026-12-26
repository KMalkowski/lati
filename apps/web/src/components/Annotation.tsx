import type { StudyNote } from "@lati/contracts";
import { Bookmark, NotebookPen } from "lucide-react";
import { useState } from "react";
import { useAction } from "../lib/action.ts";
import { rpc } from "../lib/rpc.ts";

export function Annotation({ entry, reload }: { entry: StudyNote; reload: () => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const write = useAction(async (saved: boolean, note: string) => {
    await rpc("study.annotate", { messageId: entry.messageId, saved, note });
    setDraft(null);
    reload();
  }, "inline");
  const button = "tap inline-flex items-center gap-1 rounded px-1.5 py-1 text-[12px] text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50";
  return (
    <div>
      {entry.note && draft === null && <p className="selectable mt-2 border-l-2 border-accent/40 pl-3 text-[13px] whitespace-pre-wrap text-ink-2">{entry.note}</p>}
      <div className="-ml-1.5 flex items-center gap-1">
        <button className={button} disabled={write.busy || draft !== null} aria-pressed={entry.saved} onClick={() => void write.run(!entry.saved, entry.note)}>
          <Bookmark size={13} className={entry.saved ? "fill-accent text-accent" : ""} />{entry.saved ? "Saved" : "Save"}
        </button>
        <button className={button} disabled={draft !== null} onClick={() => setDraft(entry.note)}><NotebookPen size={13} />{entry.note ? "Edit note" : "Add note"}</button>
      </div>
      {draft !== null && <div className="mt-1">
        <textarea autoFocus aria-label="Personal note" placeholder="What clicked for you?" maxLength={8000} className="min-h-20 w-full rounded-lg border border-line bg-surface p-3 text-[13px] outline-accent" value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button className={button} disabled={write.busy} onClick={() => void write.run(entry.saved, draft)}>{!draft.trim() && entry.note ? "Remove note" : "Save note"}</button>
        <button className={button} disabled={write.busy} onClick={() => setDraft(null)}>Cancel</button>
      </div>}
      {write.error && <p role="alert" className="text-sm text-warn">{write.error}</p>}
    </div>
  );
}
