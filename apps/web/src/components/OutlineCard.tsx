import type { GoalView, MessagePart, OutlineMilestone, QuestionFormat, ServerEvent } from "@lati/contracts";
import { Check, ChevronDown, ChevronRight, Play } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { cx } from "../lib/format.ts";
import { Markdown } from "../lib/markdown.tsx";
import { rpc, useRpc } from "../lib/rpc.ts";
import { joinNames, lowerFirst, outlineDependents, outlineStart, plural } from "../lib/tree.ts";
import { toast } from "../lib/toast.ts";

/** Ticked keys per outline card (goal and revision), so leaving the chat and coming back keeps them. */
const drafts = new Map<string, string[]>();
const draftKey = (goalId: string, revision: number) => `${goalId}:${revision}`;

/** The milestones unticked on a goal's outline card of this revision: they go with a message sent while shaping. */
export function leftOutFor(goalId: string, revision: number, milestones: readonly OutlineMilestone[]): string[] {
  const ticked = drafts.get(draftKey(goalId, revision));
  return ticked ? milestones.filter((m) => !ticked.includes(m.key)).map((m) => m.key) : [];
}

/** What the outline cards share with the chat around them. */
export interface Shaping {
  /** Sending, Start, or the tutor working (or about to): the card's controls wait. */
  busy: boolean;
  /** Send a reply as the learner's message (with the live card's unticked milestones). */
  send: (text: string) => Promise<unknown>;
  /** Run Start (or another action that writes a learner message) under the same busy state; false if skipped. */
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  /** Put the cursor in the chat box. */
  focusComposer: () => void;
  /** Has the learner written anything after this message? */
  repliedAfter: (messageId: string) => boolean;
  /** The milestone keys of the outline card of this revision, if the chat has one. */
  keysOf: (revision: number) => Set<string> | null;
}

export const ShapingContext = createContext<Shaping | null>(null);

/** Milestones whose middle is below the list's fold. */
function countHidden(ul: HTMLElement): number {
  const bottom = ul.scrollTop + ul.clientHeight;
  return [...ul.children].filter((li) => (li as HTMLElement).offsetTop + (li as HTMLElement).offsetHeight / 2 > bottom).length;
}

/**
 * A tree goal's outline, to shape before Start: what you'll be able to do in the end, each milestone to keep or leave
 * out, then the tutor's reading of the goal and its question, with answers to tap. Only the goal's current card,
 * before Start, is live; an older one collapses its list but keeps the tutor's words, so the chat still reads as
 * question, answer, new list.
 */
export function OutlineCard({ part, goal, messageId }: { part: Extract<MessagePart, { type: "outline" }>; goal: GoalView | null; messageId: string }) {
  const shaping = useContext(ShapingContext);
  const g = goal?.goal ?? null;
  // Once started, the card that was started stays the current one (milestones added later post no card).
  const startedRevision = g?.outline?.startedAt ? (g.outline.startedRevision ?? g.outlineRevision) : null;
  const current = !!g?.outline && (startedRevision !== null ? startedRevision === part.revision : g.outlineRevision === part.revision);
  const started = current && startedRevision !== null;
  const live = current && !started;
  // A started card shows what Start kept (the live outline carries the drops).
  const outline = started && g?.outline ? g.outline : part.outline;
  const { milestones, capstone } = outline;
  const { reading, question, replies } = part.outline;
  const key = draftKey(g?.id ?? "?", part.revision);
  const [ticked, setTickedState] = useState<Set<string>>(() => new Set(drafts.get(key) ?? milestones.filter((m) => !m.dropped).map((m) => m.key)));
  const [ask, setAsk] = useState<{ key: string; after: OutlineMilestone[] } | null>(null);
  const listId = useId();
  const [quickStart, setQuickStart] = useState(true);
  const summary = useRpc(
    "study.summary",
    live && g ? { chatId: g.chatId } : null,
    (e: ServerEvent) => !!g && (e.type === "chats.changed" || (e.type === "chat.changed" && e.chatId === g.chatId)),
  );
  const [questionFormat, setQuestionFormat] = useState<QuestionFormat>("mixed");
  useEffect(() => {
    if (summary.data?.questionFormat) setQuestionFormat(summary.data.questionFormat);
  }, [summary.data?.questionFormat]);
  const [expanded, setExpanded] = useState(false);
  // An older draft collapses its list (expandable) and its intro; the started card and the live one show them.
  const collapsed = !current && !expanded;
  const collapsedKey = `${collapsed}:${milestones.length}`;
  // How many milestones sit below the list's fold, so a cut-off list says so.
  const listRef = useRef<HTMLUListElement>(null);
  const [hidden, setHidden] = useState(0);
  const measure = () => setHidden(listRef.current ? countHidden(listRef.current) : 0);
  // Measured when the list mounts and whenever its size changes (not on every render: the chat re-renders per token).
  useEffect(() => {
    const ul = listRef.current;
    if (!ul) {
      setHidden(0);
      return;
    }
    const ro = new ResizeObserver(() => setHidden(countHidden(ul)));
    ro.observe(ul);
    for (const li of ul.children) ro.observe(li);
    return () => ro.disconnect();
  }, [collapsedKey]);
  const busy = shaping?.busy ?? false;

  // Written at once (not in an effect), so a message sent right after a tick carries it.
  const setTicked = (next: Set<string>) => {
    setTickedState(next);
    if (live) drafts.set(key, [...next]);
  };

  const on = (m: OutlineMilestone) => (live ? ticked.has(m.key) : !m.dropped);
  const keptKeys = new Set(milestones.filter(on).map((m) => m.key));
  const start = outlineStart(milestones, keptKeys);
  const leftOut = milestones.filter((m) => !on(m));
  const names = new Map(milestones.map((m) => [m.key, m.name]));
  // New on this card: not on the card before it (the live card only).
  const before = live && part.revision > 1 ? (shaping?.keysOf(part.revision - 1) ?? null) : null;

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
    if (!g || !shaping) return;
    try {
      const ran = await shaping.run(() =>
        rpc("goals.startOutline", {
          goalId: g.id,
          revision: part.revision,
          quickStart,
          questionFormat,
          keep: milestones.filter((m) => ticked.has(m.key)).map((m) => m.key),
        }),
      );
      if (ran) drafts.delete(key);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };

  const reply = (text: string) => {
    if (!shaping) return;
    shaping.send(text).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e)));
  };

  const count = keptKeys.size;
  // The current card goes by the goal's name; an older draft by the subject it had then.
  const title = current ? (goal?.name ?? outline.subject) : part.outline.subject;
  const startTitle = busy ? "Wait for the tutor to finish" : count === 0 ? "Tick at least one milestone" : undefined;
  const showChips = live && !!question && !!replies?.length && !(shaping?.repliedAfter(messageId) ?? false);
  const draftLabel = `${part.revision <= 1 ? "First draft" : `Draft ${part.revision}`} · ${plural(milestones.filter((m) => !m.dropped).length, "milestone")}`;

  return (
    <section
      aria-labelledby={`${listId}-title`}
      className={cx("rise rounded-xl border p-4", live ? "border-accent/35 bg-accent-soft/45" : "border-line bg-surface/60")}
    >
      <div className="flex items-baseline gap-2">
        <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">
          Your goal{live && part.revision > 1 ? ` · draft ${part.revision}` : ""}
        </p>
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
      {!collapsed && part.outline.insight && (
        <div className="my-3 rounded-lg bg-surface p-3">
          <Markdown text={part.outline.insight} />
        </div>
      )}
      {!collapsed && (
        <p className="mt-0.5 text-[13px] leading-relaxed text-ink-2">
          {capstone && <>In the end you'll {lowerFirst(capstone.canDo).replace(/\.$/, "")}. </>}
          {milestones.length === 1
            ? "It's one milestone; its ideas are mapped when you start it."
            : live && reading
              ? "Milestones are learned one at a time; each one's ideas are mapped when you start it."
              : `It's made of ${plural(count, "milestone")}${leftOut.length ? ` (${leftOut.length === 1 ? "one" : leftOut.length} left out)` : ""}, learned one at a time; each one's ideas are mapped when you start it.`}
        </p>
      )}

      {!current && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          aria-controls={`${listId}-list`}
          className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] text-ink-2 transition hover:text-ink"
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {draftLabel}
        </button>
      )}

      {/* The list scrolls inside the card, so the question, Start and the chat box stay in view. */}
      {!collapsed && (
        <div>
        <ul
          id={`${listId}-list`}
          ref={listRef}
          onScroll={measure}
          // Fades out at the fold while milestones sit below it, so no line looks sliced.
          style={hidden > 0 ? { maskImage: "linear-gradient(to bottom, black calc(100% - 28px), transparent)" } : undefined}
          className={cx(
            "relative mt-3 overflow-y-auto border-b border-line",
            live ? (reading ? "max-h-[min(34vh,310px)]" : "max-h-[min(46vh,430px)]") : "max-h-[min(30vh,260px)] opacity-75",
          )}
        >
          {milestones.map((m, i) => {
            const checked = on(m);
            const after = m.after.filter((a) => keptKeys.has(a)).map((a) => names.get(a) ?? a);
            const isNew = before !== null && !before.has(m.key);
            return (
              <li key={m.key} className={cx(i > 0 && "border-t border-line")}>
                <label className={cx("grid grid-cols-[20px_minmax(0,1fr)_auto] gap-x-2.5 px-1.5 py-2", live && !busy && "cursor-pointer")}>
                  <span className="relative mt-[3px] grid size-4">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!live || busy}
                      onChange={(e) => toggle(m, e.target.checked)}
                      className="peer size-4 cursor-[inherit] appearance-none rounded-[4px] border-[1.5px] border-line-strong bg-surface transition checked:border-accent checked:bg-accent focus-visible:ring-2 focus-visible:ring-accent/50 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas focus-visible:outline-none disabled:cursor-default"
                    />
                    <Check size={11} strokeWidth={3} className="pointer-events-none absolute inset-0 m-auto hidden text-accent-ink peer-checked:block" aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className={cx("text-[13.5px] font-semibold", checked ? "text-ink" : "text-ink-3 line-through decoration-line-strong")}>{m.name}</span>
                    {isNew && <span className="ml-2 rounded bg-accent/12 px-1 py-px text-[10.5px] font-medium text-accent">new</span>}
                    {live && m.key === start && <span className="ml-2 text-[11px] font-medium text-accent">starts here</span>}
                    <span className={cx("block text-[12.5px] leading-snug", checked ? "text-ink-2" : "text-ink-3 line-through decoration-line-strong")}>
                      You'll {lowerFirst(m.canDo)}
                    </span>
                    {m.facts && <span className="mt-0.5 block text-[12.5px] text-ink-2">To recall: {m.facts.name}</span>}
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
                      <button type="button" disabled={busy} onClick={dropToo} className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-[12px] text-ink transition hover:border-line-strong disabled:opacity-60">
                        Drop {ask.after.length === 1 ? "it" : "them"} too
                      </button>
                      <button type="button" disabled={busy} onClick={() => setAsk(null)} className="rounded-md border border-line bg-surface px-2.5 py-0.5 text-[12px] text-ink transition hover:border-line-strong disabled:opacity-60" title="They stop waiting on it">
                        Keep {ask.after.length === 1 ? "it" : "them"}
                      </button>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
          {hidden > 0 && (
            <div className="mt-1 flex justify-end">
              <button
                type="button"
                onClick={() => listRef.current?.scrollBy({ top: listRef.current.clientHeight * 0.8, behavior: "smooth" })}
                className="text-[11.5px] text-ink-2 transition hover:text-ink"
              >
                {hidden} more below ↓
              </button>
            </div>
          )}
        </div>
      )}

      {/* The tutor's words: how it read the goal and its question, before Start so they're read first. */}
      {(reading || question) && (
        <div className={cx("mt-3", !live && "opacity-90")}>
          {reading && <Markdown text={reading} className={live ? undefined : "text-ink-2"} />}
          {question && <p className={cx("text-[14.5px] leading-relaxed font-semibold", reading && "mt-1.5", live ? "text-ink" : "text-ink-2")}>{question}</p>}
        </div>
      )}
      {showChips && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Answer the tutor">
          {replies!.map((r, i) => (
            <button
              key={i}
              type="button"
              disabled={busy}
              onClick={() => reply(r)}
              className="rounded-full border border-accent/40 bg-surface px-3 py-1 text-[12.5px] text-ink transition hover:border-accent disabled:opacity-60"
            >
              {r}
            </button>
          ))}
          <button
            type="button"
            onClick={() => shaping?.focusComposer()}
            className="rounded-full border border-dashed border-line-strong px-3 py-1 text-[12.5px] text-ink-2 transition hover:border-accent hover:text-ink"
          >
            Something else…
          </button>
        </div>
      )}

      {live && (
        <div className="mt-4 space-y-2">
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2 max-md:min-h-10">
            <input type="checkbox" className="accent-accent" checked={quickStart} disabled={busy} onChange={(e) => setQuickStart(e.target.checked)} />
            Short placement · up to two quick questions per milestone
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-2 max-md:min-h-10">
            <input
              type="checkbox"
              className="accent-accent"
              checked={questionFormat === "choices"}
              disabled={busy}
              onChange={(e) => {
                const next: QuestionFormat = e.target.checked ? "choices" : "mixed";
                setQuestionFormat(next);
                if (g) void rpc("study.preferences", { chatId: g.chatId, questionFormat: next }).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
              }}
            />
            Multiple choice only · choices for every question, including milestones
          </label>
        </div>
      )}
      {live && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            disabled={busy || count === 0}
            onClick={() => void begin()}
            title={startTitle}
            className="tap inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
          >
            <Play size={11} fill="currentColor" /> Start this goal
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
