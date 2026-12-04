import type { GoalView, MessagePart } from "@lati/contracts";
import { Check, Hammer } from "lucide-react";
import { useState } from "react";
import { cx } from "../lib/format.ts";
import { rpc, useAction } from "../lib/rpc.ts";

const MAX_PICK = 3;

/**
 * The subject written down as areas, to pick this goal's slice from (up to 3; the rest can be later goals). Only the
 * goal's current, unpicked card is interactive; older ones show what they offered, and a picked one what was picked.
 */
export function ScopeCard({ part, goal }: { part: Extract<MessagePart, { type: "scope" }>; goal: GoalView | null }) {
  const g = goal?.goal;
  const live = !!g && g.stage === "draft" && g.scopeRevision === part.revision && !!g.scope && !g.scope.confirmedAt;
  const picked = g?.scope?.confirmedAt && g.scopeRevision === part.revision ? g.scope.chosen : null;
  const reached = new Set(goal?.reachedInLine ?? []);
  const [chosen, setChosen] = useState<string[]>(() => part.suggested.filter((id) => !reached.has(id)));
  const build = useAction(() => rpc("goals.confirmScope", { goalId: g!.id, revision: part.revision, areaIds: chosen }));
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < MAX_PICK ? [...c, id] : c));

  // Once picked (or replaced by a newer map), the card shrinks to what it settled, so the plan below stays in view.
  if (!live) {
    const names = picked ? part.areas.filter((a) => picked.includes(a.id)).map((a) => a.name) : [];
    return (
      <div className="rise rounded-xl border border-line bg-surface/60 px-4 py-3 text-[13px] text-ink-2">
        <span className="font-medium text-ink">{part.subject}</span>
        {picked ? (
          <>
            {" "}
            · this goal: {names.join(", ")}
            <span className="text-ink-3">
              {" "}
              ({part.areas.length - names.length} more {part.areas.length - names.length === 1 ? "area" : "areas"} for later goals)
            </span>
          </>
        ) : (
          <span className="text-ink-3"> · replaced by a newer map</span>
        )}
      </div>
    );
  }

  return (
    <div className={cx("rise rounded-xl border p-4", live ? "border-accent/30 bg-accent-soft/40" : "border-line bg-surface/60")}>
      <p className="text-[11px] font-medium tracking-wide text-ink-2 uppercase">The subject</p>
      <p className="mt-1 text-[15px] font-medium text-ink">{part.subject}</p>
      <p className="mt-1 text-[12.5px] text-ink-2">
        {live
          ? part.suggested.length === 0 && part.areas.every((a) => reached.has(a.id))
            ? "Everything here is already reached in this line."
            : `${part.areas.length} ${part.areas.length === 1 ? "area" : "areas"}. Pick up to ${MAX_PICK} for this goal; the rest can be your next goals.`
          : picked
            ? "Picked for this goal:"
            : "Replaced by a newer map."}
      </p>
      <ul className="mt-3 space-y-1">
        {part.areas.map((a) => {
          const on = live ? chosen.includes(a.id) : !!picked?.includes(a.id);
          const done = reached.has(a.id);
          const full = live && !on && chosen.length >= MAX_PICK;
          return (
            <li key={a.id}>
              <button
                type="button"
                disabled={!live || full}
                aria-pressed={on}
                onClick={() => toggle(a.id)}
                title={done ? "Reached in an earlier goal" : full ? `Up to ${MAX_PICK} per goal` : undefined}
                className={cx(
                  "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition",
                  live && !full && "hover:bg-ink/5",
                  on && live && "bg-surface shadow-sm",
                  !live && !on && "opacity-60",
                )}
              >
                <span
                  className={cx(
                    "mt-0.5 grid size-4 shrink-0 place-items-center rounded border",
                    on ? "border-accent bg-accent text-accent-ink" : done ? "border-known/60 text-known" : "border-line-strong",
                  )}
                >
                  {(on || done) && <Check size={11} strokeWidth={3} />}
                </span>
                <span className="min-w-0">
                  <span className="text-[13px] font-medium text-ink">{a.name}</span>
                  {done && <span className="ml-1.5 text-[11.5px] text-known">reached earlier</span>}
                  <span className="block text-[12.5px] leading-snug text-ink-2">{a.line}</span>
                  {a.aim && <span className="block text-[12px] text-ink-3">For you: {a.aim}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {live && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={chosen.length === 0 || build.busy}
            onClick={() => void build.run()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-1.5 text-[13px] font-medium text-accent-ink transition hover:opacity-90 disabled:opacity-60"
          >
            <Hammer size={13} /> Build my plan
          </button>
          <span className="text-[12px] text-ink-3">Or type what to change below.</span>
        </div>
      )}
      {build.error && <p className="mt-2 text-[12px] text-warn">{build.error}</p>}
    </div>
  );
}
