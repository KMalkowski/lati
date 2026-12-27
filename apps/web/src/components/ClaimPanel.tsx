import type { Claim, EvidenceType, ServerEvent } from "@lati/contracts";
import { confidenceLabel, isGuess } from "@lati/contracts/confidence";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, BookOpen, Dumbbell, X } from "lucide-react";
import { cx, dueLabel, relativeTime, STATUS_LABEL } from "../lib/format.ts";
import { useAction } from "../lib/action.ts";
import { FactList } from "./Facts.tsx";
import { rpc, useRpc } from "../lib/rpc.ts";

const EVIDENCE_LABEL: Record<EvidenceType, string> = {
  taught: "Taught",
  checked_correct: "Checked: right",
  checked_wrong: "Checked: not yet",
  recalled: "Recalled in practice",
  missed: "Missed in practice",
  self_reported: "You said you know it",
};

const refresh = (e: ServerEvent) => e.type === "graph.changed";

/** A statement that only repeats the name adds nothing. */
const sameText = (a: string, b: string) => a.trim().replace(/[.!]$/, "").toLowerCase() === b.trim().replace(/[.!]$/, "").toLowerCase();

/** `overlay`: a floating card over the map instead of a docked column. */
export function ClaimPanel({ claimId, onClose, onSelect, onFact, overlay = false }: { claimId: string; onClose: () => void; onSelect: (id: string) => void; onFact?: (id: string) => void; overlay?: boolean }) {
  const { data, error } = useRpc("graph.claim", { claimId }, refresh);
  return (
    <aside
      className={cx(
        "flex flex-col",
        overlay ? "h-full w-full overflow-hidden rounded-xl border border-line-strong bg-surface/95 shadow-[0_16px_40px_rgb(0_0_0/0.28)] backdrop-blur" : "w-[340px] shrink-0 border-l border-line bg-surface/50",
      )}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className={cx("flex shrink-0 items-center justify-end px-3", overlay ? "h-10" : "drag h-[52px]")}>
        <button type="button" onClick={onClose} className="no-drag grid size-7 place-items-center rounded-md text-ink-3 transition hover:bg-ink/5 hover:text-ink max-md:size-10" title="Close" aria-label="Close">
          <X size={15} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        {error && <p className="text-[13px] text-warn">{error}</p>}
        {data && (
          <>
            <span
              className={cx(
                "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium",
                data.status === "known" ? "bg-known-soft text-known" : data.status === "parked" ? "bg-parked-soft text-parked" : "bg-raised text-ink-2",
              )}
            >
              {data.factsOnly ? (data.status === "known" ? "All recalled" : "A set of facts") : STATUS_LABEL[data.status]}
            </span>
            <h2 className="mt-2 text-[17px] font-semibold tracking-tight text-ink">{data.claim.name}</h2>
            {!sameText(data.claim.statement, data.claim.name) && <p className="selectable mt-1.5 text-[13.5px] leading-relaxed text-ink">{data.claim.statement}</p>}
            {data.claim.aliases.length > 0 && (
              <p className="selectable mt-2 text-[12px] text-ink-3">Also said as: {data.claim.aliases.slice(0, 4).join(" · ")}</p>
            )}
            {data.nextReview && <p className="mt-2 text-[12px] text-ink-2">Next practice {dueLabel(data.nextReview)}</p>}
            {/* Learned somewhere (known, scheduled, or brought in from LearnHarness): practice it now, on its own. */}
            {data.practicable && <PracticeIdea claimId={data.claim.id} name={data.claim.name} />}

            {data.facts.length > 0 && (
              <section className="mt-6">
                <h4 className="mb-1 text-[11px] font-medium tracking-wide text-ink-2 uppercase">Facts used here</h4>
                <FactList key={data.claim.id} facts={data.facts} onOpen={onFact} inline={!onFact} />
              </section>
            )}
            {!data.factsOnly && <>
            <Links title="Rests on" icon={<ArrowDown size={12} />} claims={data.premises} onSelect={onSelect} empty="Nothing below it: a foundation." />
            <Links title="Supports" icon={<ArrowUp size={12} />} claims={data.dependents} onSelect={onSelect} empty="Nothing rests on it yet." />
            </>}

            <section className="mt-6" hidden={data.factsOnly}>
              <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Evidence</h4>
              {data.evidence.length === 0 ? (
                <p className="text-[12.5px] text-ink-3">No evidence yet.</p>
              ) : (
                <ol className="space-y-1.5">
                  {data.evidence.slice(0, 20).map((e) => (
                    <li key={e.id} className="flex items-baseline gap-2 text-[12.5px]">
                      <span
                        className={cx(
                          "size-1.5 shrink-0 translate-y-[-1px] rounded-full",
                          (e.type === "checked_correct" || e.type === "recalled") && !isGuess(e.confidence)
                            ? "bg-known"
                            : e.type === "checked_wrong" || e.type === "missed" || isGuess(e.confidence)
                              ? "bg-parked"
                              : "bg-ink-3",
                        )}
                      />
                      <span className="text-ink">{EVIDENCE_LABEL[e.type]}</span>
                      {e.confidence !== null && (
                        <span className="text-ink-3" title={`Confidence ${e.confidence} of 5`}>
                          {confidenceLabel(e.confidence)}
                          {isGuess(e.confidence) && " · a guess"}
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-[11px] text-ink-3">{relativeTime(e.createdAt)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {data.sources.length > 0 && (
              <section className="mt-6">
                <h4 className="mb-2 text-[11px] font-medium tracking-wide text-ink-3 uppercase">Came up in</h4>
                <ul className="space-y-1">
                  {data.sources.slice(0, 12).map((s) => (
                    <li key={`${s.kind}:${s.ref}`} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                      <BookOpen size={12} className="shrink-0 text-ink-3" />
                      <span className="truncate">{s.label}</span>
                      {s.kind.startsWith("lh_") && <span className="ml-auto shrink-0 text-[10.5px] text-ink-3">LearnHarness</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function Links(props: { title: string; icon: React.ReactNode; claims: Claim[]; onSelect: (id: string) => void; empty: string }) {
  return (
    <section className="mt-6">
      <h4 className="mb-2 flex items-center gap-1 text-[11px] font-medium tracking-wide text-ink-3 uppercase">
        {props.icon} {props.title}
      </h4>
      {props.claims.length === 0 ? (
        <p className="text-[12.5px] text-ink-3">{props.empty}</p>
      ) : (
        <ul className="space-y-1">
          {props.claims.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => props.onSelect(c.id)}
                className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left transition hover:border-line-strong"
              >
                <div className="text-[12.5px] font-medium text-ink">{c.name}</div>
                {!sameText(c.statement, c.name) && <div className="line-clamp-2 text-[11.5px] text-ink-2">{c.statement}</div>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PracticeIdea({ claimId, name }: { claimId: string; name: string }) {
  const navigate = useNavigate();
  const go = useAction(async () => {
    const { chatId } = await rpc("chats.createPractice", { claimIds: [claimId], title: name.length > 60 ? `${name.slice(0, 57)}…` : name });
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  });
  return (
    <button
      type="button"
      disabled={go.busy}
      onClick={() => void go.run()}
      className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2 transition hover:border-line-strong hover:text-ink disabled:opacity-60"
    >
      <Dumbbell size={12} className="text-accent" /> Practice this idea
    </button>
  );
}
