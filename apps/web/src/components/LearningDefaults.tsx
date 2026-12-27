import type { ExplanationLength, QuestionFormat, ServerEvent, Settings } from "@lati/contracts";
import { useAction } from "../lib/action.ts";
import { cx } from "../lib/format.ts";
import { rpc, useRpc } from "../lib/rpc.ts";

const FORMATS: { id: QuestionFormat; label: string; note: string }[] = [
  { id: "mixed", label: "Mixed", note: "Choices for quick distinctions, writing for deeper recall and milestones." },
  { id: "choices", label: "Multiple choice only", note: "Every question uses choices, including milestones. Think aloud stays optional." },
];

const LENGTHS: { id: ExplanationLength; label: string }[] = [
  { id: "standard", label: "Standard" },
  { id: "brief", label: "Brief" },
];

const refresh = (e: ServerEvent) => e.type === "chats.changed";

/**
 * Workspace-level defaults for new goals and practice sessions. Shared between Mac Settings and paired devices,
 * since each paired browser keeps its own study preferences without touching Mac provider settings.
 */
export function LearningDefaults(props: { settings?: Settings; onSaved?: () => void }) {
  const boot = useRpc("app.bootstrap", props.settings ? null : {}, refresh);
  const current = props.settings ?? boot.data?.settings;
  const save = useAction(async (patch: { defaultQuestionFormat?: QuestionFormat; defaultExplanationLength?: ExplanationLength }) => {
    await rpc("study.defaults", patch);
    boot.reload();
    props.onSaved?.();
  }, "inline");
  if (!current) return null;
  return (
    <div className="space-y-4">
      <div>
        <div id="default-question-format" className="mb-2 text-[12.5px] font-medium text-ink">
          Default question format
        </div>
        <div role="radiogroup" aria-labelledby="default-question-format" className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
          {FORMATS.map((f) => {
            const active = current.defaultQuestionFormat === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={save.busy}
                onClick={() => void save.run({ defaultQuestionFormat: f.id })}
                className={cx(
                  "tap rounded-xl border bg-surface px-4 py-3 text-left transition disabled:opacity-60",
                  active ? "border-accent bg-accent-soft/60" : "border-line hover:border-line-strong",
                )}
              >
                <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                  <span className={cx("size-2 shrink-0 rounded-full", active ? "bg-accent" : "border border-line-strong")} aria-hidden />
                  {f.label}
                </div>
                <div className="mt-1 pl-4 text-[13px] leading-snug text-ink-2">{f.note}</div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span id="default-explanation-length" className="text-[12.5px] text-ink-2">
          Explanations
        </span>
        <div role="radiogroup" aria-labelledby="default-explanation-length" className="flex overflow-hidden rounded-lg border border-line-strong">
          {LENGTHS.map((l, i) => {
            const active = current.defaultExplanationLength === l.id;
            return (
              <button
                key={l.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={save.busy}
                onClick={() => void save.run({ defaultExplanationLength: l.id })}
                className={cx(
                  "tap px-3 py-1.5 text-[12.5px] transition disabled:opacity-60 max-md:min-h-10 max-md:px-4 max-md:text-[14px]",
                  i > 0 && "border-l border-line",
                  active ? "bg-accent text-accent-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
                )}
              >
                {l.label}
              </button>
            );
          })}
        </div>
        <span className="text-[13px] text-ink-3">Applies to new threads. Override any thread in its bar or by asking the tutor.</span>
      </div>
      {save.error && <p role="alert" className="text-[12.5px] text-warn">{save.error}</p>}
    </div>
  );
}
