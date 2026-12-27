import type { FactDetail, FactLine, ServerEvent } from "@lati/contracts";
import { Check, ChevronDown, Dumbbell, Search, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { factMatches, outcomeLabel, scoreLabel, shortScore } from "../lib/facts.ts";
import { cx, dueLabel, relativeTime } from "../lib/format.ts";
import { usePractice } from "../lib/practice.ts";
import { rpc, useRpc } from "../lib/rpc.ts";
import { plural } from "../lib/tree.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

const HEADING = "mb-2 text-[11px] font-medium tracking-wide text-ink-2 uppercase";
const refresh = (e: ServerEvent) => e.type === "graph.changed";

export function FactScoreBadge({ fact }: { fact: FactLine }) {
  return (
    <span title={scoreLabel(fact.score)} className={cx("inline-flex shrink-0 items-center gap-1 text-[12.5px] tabular-nums", fact.state === "held" ? "text-known" : "text-ink-2")}>
      {fact.state === "held" && <Check size={12} strokeWidth={2.6} aria-hidden />}
      <span className="sr-only">{scoreLabel(fact.score)}</span>
      <span aria-hidden>{shortScore(fact)}</span>
      {fact.due && <span className="text-parked">· due</span>}
    </span>
  );
}

export function PracticeFacts({ factIds, title, label, secondary }: { factIds: string[]; title: string; label: string; secondary?: boolean }) {
  const practice = usePractice();
  return (
    <button
      type="button"
      disabled={practice.busy || factIds.length === 0}
      onClick={() => void practice.run({ factIds, title })}
      className={cx(
        "tap inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition disabled:opacity-60",
        secondary ? "border border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink" : "bg-accent text-accent-ink hover:bg-accent-hover",
      )}
    >
      <Dumbbell size={13} /> {label}
    </button>
  );
}

/** Any number of facts. A search shows up once there are too many to scan. */
export function FactList({ facts, onOpen, inline }: { facts: FactLine[]; onOpen?: (id: string) => void; inline?: boolean }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const shown = useMemo(() => (query.trim() ? facts.filter((f) => factMatches(f, query)) : facts), [facts, query]);
  return (
    <div>
      {facts.length > 8 && (
        <label className="mb-1 flex items-center gap-2 border-b border-line py-2 text-ink-2">
          <Search size={14} />
          <input type="search" aria-label="Find a fact" placeholder="Find a fact…" value={query} onChange={(e) => setQuery(e.target.value)} className="min-w-0 flex-1 rounded bg-transparent p-1 text-[14px] text-ink max-md:text-[16px]" />
          <span className="text-[12px] tabular-nums">{shown.length}</span>
        </label>
      )}
      {shown.length === 0 && <p className="py-3 text-[13px] text-ink-2">No fact matches that search.</p>}
      <ul className="divide-y divide-line">
        {shown.map((f) => (
          <li key={f.id}>
            <button
              type="button"
              aria-expanded={inline ? open === f.id : undefined}
              onClick={() => (inline ? setOpen(open === f.id ? null : f.id) : onOpen?.(f.id))}
              className="tap flex w-full items-baseline gap-3 rounded-md px-1.5 py-2 text-left transition hover:bg-raised"
            >
              <span className="min-w-0 flex-1 text-[14px] break-words text-ink">
                {f.cue} <span className="text-ink-2">· {f.answer}</span>
              </span>
              <FactScoreBadge fact={f} />
              {inline && <ChevronDown size={14} className={cx("shrink-0 self-center text-ink-3 transition-transform motion-reduce:transition-none", open === f.id && "rotate-180")} />}
            </button>
            {inline && open === f.id && (
              <div className="px-1.5 pt-1 pb-4">
                <FactDetails factId={f.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One fact: how recall has gone, which ideas use it, and practicing it. */
export function FactDetails({ factId, onIdea, onDeleted, titled }: { factId: string; onIdea?: (id: string) => void; onDeleted?: () => void; titled?: boolean }) {
  const { data, error } = useRpc("facts.get", { factId }, refresh);
  const [asking, setAsking] = useState(false);
  if (!data) return error ? <p className="text-[13px] text-warn">{error}</p> : null;
  const { fact } = data;
  return (
    <div>
      {titled && (
        <>
          <p className="text-[13px] text-ink-2">{fact.ask}</p>
          <h2 className="selectable mt-1 font-reading text-[24px] leading-tight tracking-tight break-words text-ink">
            {fact.cue} · {fact.answer}
          </h2>
        </>
      )}
      {fact.note && <p className="selectable mt-1.5 text-[13.5px] leading-relaxed text-ink-2">{fact.note}</p>}
      {(fact.accept.length > 0 || fact.cueAccept.length > 0) && <p className="selectable mt-1.5 text-[12.5px] text-ink-2">Also accepted: {[...fact.accept, ...fact.cueAccept].join(", ")}</p>}
      <ul className="mt-3 space-y-2">
        {data.directions.map((d) => (
          <li key={d.direction} className="text-[13px]">
            {data.directions.length > 1 && (
              <p className="text-ink-2">
                {d.from} → {d.to}
              </p>
            )}
            <p className="text-ink">{scoreLabel(d.score)}</p>
            {d.nextReview && <p className="text-[12.5px] text-ink-2">Comes back {dueLabel(d.nextReview)}</p>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <PracticeFacts factIds={[fact.id]} title={fact.cue} label="Practice this fact" secondary={!titled} />
        <button type="button" onClick={() => setAsking(true)} className="tap inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[13px] text-ink-2 transition hover:bg-raised hover:text-ink">
          <Trash2 size={13} /> Delete
        </button>
      </div>
      {data.ideas.length > 0 && (
        <section className="mt-5">
          <h4 className={HEADING}>Used in</h4>
          <ul className="space-y-1">
            {data.ideas.map((c) =>
              onIdea ? (
                <li key={c.id}>
                  <button type="button" onClick={() => onIdea(c.id)} className="tap w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[13px] font-medium text-ink transition hover:border-line-strong">
                    {c.name}
                  </button>
                </li>
              ) : (
                <li key={c.id} className="text-[13px] text-ink">
                  {c.name}
                </li>
              ),
            )}
          </ul>
        </section>
      )}
      <History detail={data} />
      {data.sets.length > 0 && (
        <p className="mt-4 text-[12.5px] text-ink-2">
          From {data.sets.map((s) => `${s.name} (${s.goal})`).join(", ")}
        </p>
      )}
      {asking && (
        <ConfirmDialog
          title={`Delete “${fact.cue} · ${fact.answer}”?`}
          body={<p>Its recall history goes with it, and it leaves every set it's in. The ideas that use it stay.</p>}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          onClose={() => setAsking(false)}
          onConfirm={async () => {
            await rpc("facts.delete", { factId });
            setAsking(false);
            onDeleted?.();
          }}
        />
      )}
    </div>
  );
}

function History({ detail }: { detail: FactDetail }) {
  const { history, directions } = detail;
  if (history.length === 0) return null;
  return (
    <section className="mt-5">
      <h4 className={HEADING}>Recall history</h4>
      <ol className="space-y-1.5">
        {history.slice(0, 12).map((h) => {
          const good = h.outcome === "recalled" && !h.disputed;
          return (
            <li key={h.id} className="flex items-baseline gap-2 text-[12.5px]">
              {good ? <Check size={12} strokeWidth={2.6} className="shrink-0 translate-y-0.5 text-known" aria-hidden /> : <X size={12} className="shrink-0 translate-y-0.5 text-ink-3" aria-hidden />}
              <span className="min-w-0 break-words text-ink">
                {outcomeLabel({ ...h, disputed: h.disputed ? "open" : undefined })}
                {!good && h.response && <span className="text-ink-2"> · {h.response}</span>}
                {directions.length > 1 && <span className="text-ink-2"> · {h.direction === "forward" ? "forward" : "other way round"}</span>}
              </span>
              <span className="ml-auto shrink-0 text-[11.5px] text-ink-2">{relativeTime(h.at)}</span>
            </li>
          );
        })}
      </ol>
      {history.length > 12 && <p className="mt-1.5 text-[12px] text-ink-2">The latest 12 of {plural(history.length, "entry", "entries")}</p>}
    </section>
  );
}
