import type { GoalView, MessagePart, OutlineMilestone } from "@lati/contracts";
import { Check, Play } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { cx } from "../lib/format.ts";
import { rpc } from "../lib/rpc.ts";
import { joinNames, lowerFirst, outlineDependents, outlineStart, plural } from "../lib/tree.ts";
import { toast } from "./Toaster.tsx";

/** Ticks per outline card (goal and revision), so leaving the chat and coming back keeps them. */
const drafts = new Map<string, string[]>();

/**
 * A tree goal's outline, to shape before Start: what you'll be able to do in the end, then each milestone to keep or
 * leave out. Only the goal's current card, before Start, is live; older ones are read-only and dimmed. Typing in the
 * chat box revises the outline (a new card).
 */
export function OutlineCard({ part, goal, running }: { part: Extract<MessagePart, { type: "outline" }>; goal: GoalView | null; running: boolean }) {
  const g = goal?.goal ?? null;
  // Once started, the card that was started stays the current one (milestones added later post no card).
  const startedRevision = g?.outline?.startedAt ? (g.outline.startedRevision ?? g.outlineRevision) : null;
  const current = !!g?.outline && (startedRevision !== null ? startedRevision === part.revision : g.outlineRevision === part.revision);
  const started = current && startedRevision !== null;
  const live = current && !started;
  // A started card shows what Start kept (the live outline carries the drops).
  const outline = started && g?.outline ? g.outline : part.outline;
  const { milestones, capstone } = outline;
  const draftKey = `${g?.id ?? "?"}:${part.revision}`;
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(drafts.get(draftKey) ?? milestones.filter((m) => !m.dropped).map((m) => m.key)));
  const [ask, setAsk] = useState<{ key: string; after: OutlineMilestone[] } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (live) drafts.set(draftKey, [...ticked]);
  }, [live, draftKey, ticked]);

  const on = (m: OutlineMilestone) => (live ? ticked.has(m.key) : !m.dropped);
  const keptKeys = new Set(milestones.filter(on).map((m) => m.key));
  const start = outlineStart(milestones, keptKeys);
  const leftOut = milestones.filter((m) => !on(m));
  const names = new Map(milestones.map((m) => [m.key, m.name]));
  const listId = useId();

  const toggle = (m: OutlineMilestone, value: boolean) => {
    const next = new Set(ticked);
    if (value) next.add(m.key);
    else next.delete(m.key);
    setTicked(next);
    // Unticking one that others come after asks once, right there: drop them too, or keep them (they stop waiting).
    const after = value ? [] : outlineDependents(milestones, m.key, next);
    setAsk(after.length ? { key: m.key, after } : ask?.key === m.key ? null : ask);
  };

  const dropToo = () => {
    if (!ask) return;
    const next = new Set(ticked);
    for (const m of ask.after) next.delete(m.key);
    setTicked(next);
    setAsk(null);
  };

  const begin = async () => {
    if (!g) return;
    setBusy(true);
    try {
      await rpc("goals.startOutline", { goalId: g.id, revision: part.revision, keep: milestones.filter((m) => ticked.has(m.key)).map((m) => m.key) });
      drafts.delete(draftKey);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const count = keptKeys.size;
  const title = capstone?.name ?? g?.title ?? outline.subject;
  const startTitle = running ? "Wait for the tutor to finish" : count === 0 ? "Tick at least one milestone" : undefined;

  return (
    <section
      aria-labelledby={`${listId}-title`}
      className={cx("rise rounded-xl border p-4", live ? "border-accent/35 bg-accent-soft/45" : "border-line bg-surface/60")}
    >
      <div className="flex items-baseline gap-2">
        <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">Your goal</p>
        {!live && (
          <span className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-ink-2">
            {started ? (
              <>
                <Check size={11} strokeWidth={2.6} className="text-known" /> Started
              </>
            ) : (
              "Changed below"
            )}
          </span>
        )}
      </div>
      <h3 id={`${listId}-title`} className={cx("mt-0.5 text-[16px] font-semibold", live ? "text-ink" : "text-ink-2")}>
        {title}
      </h3>
      <p className="mt-0.5 text-[13px] leading-relaxed text-ink-2">
        {capstone && <>In the end you'll {lowerFirst(capstone.canDo).replace(/\.$/, "")}. </>}
        {milestones.length === 1
          ? "It's one milestone; its ideas are mapped when you start it."
          : `It's made of ${plural(count, "milestone")}${leftOut.length ? ` (${leftOut.length === 1 ? "one" : leftOut.length} left out)` : ""}, learned one at a time; each one's ideas are mapped when you start it.`}
      </p>

      {/* The list scrolls inside the card, so Start and the chat box stay in view. */}
      <ul className={cx("mt-3 overflow-y-auto border-b border-line", live ? "max-h-[min(46vh,430px)]" : "max-h-[min(30vh,260px)] opacity-75")}>
        {milestones.map((m, i) => {
          const checked = on(m);
          const after = m.after.filter((a) => keptKeys.has(a)).map((a) => names.get(a) ?? a);
          return (
            <li key={m.key} className={cx(i > 0 && "border-t border-line")}>
              <label className={cx("grid grid-cols-[20px_minmax(0,1fr)_auto] gap-x-2.5 px-1.5 py-2", live && "cursor-pointer")}>
                <span className="relative mt-[3px] grid size-4">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!live}
                    onChange={(e) => toggle(m, e.target.checked)}
                    className="peer size-4 cursor-[inherit] appearance-none rounded-[4px] border-[1.5px] border-line-strong bg-surface transition checked:border-accent checked:bg-accent focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas focus-visible:outline-none disabled:cursor-default"
                  />
                  <Check size={11} strokeWidth={3} className="pointer-events-none absolute inset-0 m-auto hidden text-accent-ink peer-checked:block" aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className={cx("text-[13.5px] font-semibold", checked ? "text-ink" : "text-ink-3 line-through decoration-line-strong")}>{m.name}</span>
                  {live && m.key === start && <span className="ml-2 text-[11px] font-medium text-accent">starts here</span>}
                  <span className={cx("block text-[12.5px] leading-snug", checked ? "text-ink-2" : "text-ink-3 line-through decoration-line-strong")}>
                    You'll {lowerFirst(m.canDo)}
                  </span>
                  {m.preview.length > 0 && <span className="mt-0.5 block text-[12px] text-ink-3">{m.preview.join(" · ")}</span>}
                </span>
                <span className="mt-[3px] max-w-[200px] text-right text-[11px] leading-snug text-ink-3">{checked && after.length > 0 && `after ${after.join(", ")}`}</span>
              </label>
              {live && ask?.key === m.key && (
                <div role="group" aria-live="polite" aria-label={`What comes after ${m.name}`} className="mb-2 ml-[34px] flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg bg-surface px-3 py-2 text-[12.5px] text-ink-2 shadow-[0_0_0_1px_var(--color-line)]">
                  <span>
                    {joinNames(ask.after.map((x) => x.name))} {ask.after.length === 1 ? "comes" : "come"} after it. Drop {ask.after.length === 1 ? "it" : "them"} too, or keep {ask.after.length === 1 ? "it" : "them"}?
                  </span>
                  <span className="ml-auto flex gap-1.5">
                    <button type="button" onClick={dropToo} className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-[12px] text-ink transition hover:border-line-strong">
                      Drop {ask.after.length === 1 ? "it" : "them"} too
                    </button>
                    <button type="button" onClick={() => setAsk(null)} className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-[12px] text-ink transition hover:border-line-strong" title="They stop waiting on it">
                      Keep {ask.after.length === 1 ? "it" : "them"}
                    </button>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {live && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            disabled={busy || running || count === 0}
            onClick={() => void begin()}
            title={startTitle}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-accent-ink transition hover:opacity-90 disabled:opacity-60"
          >
            <Play size={11} fill="currentColor" /> {busy ? "Starting…" : "Start this goal"}
          </button>
          <span className="text-[12.5px] text-ink-3">
            {plural(count, "milestone")}
            {leftOut.length > 0 && ` · ${joinNames(leftOut.map((m) => m.name))} left out (tick ${leftOut.length === 1 ? "it" : "them"} to add ${leftOut.length === 1 ? "it" : "them"} back)`}
          </span>
        </div>
      )}
    </section>
  );
}
