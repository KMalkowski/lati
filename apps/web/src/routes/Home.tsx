import type { ServerEvent } from "@lati/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, CalendarClock, Download, Dumbbell, TerminalSquare } from "lucide-react";
import { useRef, useState } from "react";
import { Composer } from "../components/Composer.tsx";
import { addLocalDays, latestGoalDay, shortDay } from "../lib/dates.ts";
import { cx, dueLabel } from "../lib/format.ts";
import { rpc, useRpc } from "../lib/rpc.ts";

const EXAMPLES = [
  "Why does a neural network need a nonlinear activation?",
  "How does public-key cryptography let strangers share a secret?",
  "What does a p-value actually tell me?",
  "Why is the sky blue but sunsets red?",
];

const refresh = (e: ServerEvent) => e.type === "chats.changed" || e.type === "providers.changed" || e.type === "graph.changed";

export function HomePage() {
  const navigate = useNavigate();
  const { data } = useRpc("app.bootstrap", {}, refresh);
  const claude = data?.providers.find((p) => p.id === "claude");
  const needsSetup = claude && (!claude.installed || claude.authenticated === false);

  // "By when?" is asked up front; the plan's pace and the burndown are measured against it.
  const [by, setBy] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const start = async (text: string) => {
    setStartError(null);
    let chatId: string;
    try {
      ({ chatId } = await rpc("chats.createGoal", { text, endDate: by }));
    } catch (e) {
      setStartError(e instanceof Error ? e.message : String(e));
      throw e; // the composer keeps the text
    }
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  };
  const practice = async () => {
    const { chatId } = await rpc("chats.createPractice", {});
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="drag h-[52px] shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[680px] flex-col px-6 pt-[9vh] pb-16">
          <h1 className="text-[28px] font-semibold tracking-tight text-ink">What do you want to learn, and by when?</h1>
          <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
            Say it in your own words. Lati sizes it (the ideas it rests on, minus what you already know), plans a pace to your date, teaches the rest, and shows each day whether you're on track.
          </p>

          {needsSetup && (
            <div className="mt-6 flex items-start gap-3 rounded-xl border border-parked/30 bg-parked-soft px-4 py-3">
              <TerminalSquare size={16} className="mt-0.5 shrink-0 text-parked" />
              <div className="text-[13px] text-ink">
                <p className="font-medium">Connect Claude Code</p>
                <p className="mt-0.5 text-ink-2">{claude?.message ?? "Install Claude Code and sign in with your Claude plan."}</p>
                <Link to="/settings" className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-parked hover:underline">
                  Open settings <ArrowRight size={12} />
                </Link>
              </div>
            </div>
          )}

          <div className="mt-7">
            <Composer large autoFocus placeholder="e.g. I want to understand how transformers pay attention" onSend={start} hint="Enter to start · Shift+Enter for a new line" />
          </div>
          <ByWhen value={by} onChange={setBy} />
          {startError && <p className="mt-2 text-[12.5px] text-warn">{startError}</p>}

          <div className="mt-4 flex flex-wrap gap-2">
            {EXAMPLES.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => void start(e).catch(() => {})}
                className="rounded-full border border-line bg-surface/60 px-3 py-1.5 text-left text-[12.5px] text-ink-2 transition hover:border-line-strong hover:text-ink"
              >
                {e}
              </button>
            ))}
          </div>

          <div className="mt-12 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => void practice()}
              disabled={!data || data.practice.available === 0}
              className="group flex flex-col items-stretch justify-start rounded-xl border border-line bg-surface p-4 text-left transition enabled:hover:border-line-strong disabled:opacity-60"
            >
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <Dumbbell size={15} className="text-accent" /> Practice
                {data && data.practice.due > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[11px] text-accent-ink">{data.practice.due} due</span>}
                {data && data.practice.due === 0 && data.practice.fresh > 0 && <span className="ml-auto text-[11.5px] text-ink-3">{data.practice.fresh} new</span>}
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
                {!data || data.practice.available === 0
                  ? "Ideas in your knowledge graph come back here, spaced out so they stick."
                  : data.practice.due > 0
                    ? data.practice.fresh > 0
                      ? `Fresh problems on ideas that are due, then ${data.practice.fresh} from your graph not practiced yet.`
                      : "Fresh problems on ideas that are due. Keep going as long as you like."
                    : data.practice.fresh > 0
                      ? `Start with ${data.practice.fresh === 1 ? "the idea" : `${data.practice.fresh} ideas`} from your graph you haven't practiced yet.`
                      : `Nothing due. Next review ${dueLabel(data.practice.nextDue)}.`}
              </p>
            </button>
            <Link to="/settings" hash="import" className="group rounded-xl border border-line bg-surface p-4 text-left transition hover:border-line-strong">
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <Download size={15} className="text-accent" /> Bring your LearnHarness graph
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
                {data && data.claimCount > 0
                  ? `Your graph has ${data.claimCount} ideas. Import again any time; nothing is duplicated.`
                  : "Import the ideas you've already learned, so Lati builds on them instead of starting over."}
              </p>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

const PRESETS: { label: string; days: number }[] = [
  { label: "1 week", days: 7 },
  { label: "2 weeks", days: 14 },
  { label: "1 month", days: 30 },
];

const dayAfter = (days: number) => addLocalDays(days);

/** Target date for a new goal: quick picks, any day, or a suggestion from the plan's size (made in Plan, where it can be turned off). */
function ByWhen({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const preset = PRESETS.find((p) => dayAfter(p.days) === value);
  // Radio-group keys: arrows move the choice (and focus); "Pick a date" is focused, and opens on Enter or Space.
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const step = keys[e.key];
    if (step === undefined) return;
    e.preventDefault();
    // From the focused option (focus can rest on "Pick a date" without choosing it), else from the choice.
    const focused = Number((document.activeElement as HTMLElement | null)?.dataset.choice ?? NaN);
    const current = Number.isFinite(focused) ? focused : value === null ? 0 : preset ? PRESETS.indexOf(preset) + 1 : PRESETS.length + 1;
    const next = (current + step + PRESETS.length + 2) % (PRESETS.length + 2);
    if (next === 0) onChange(null);
    else if (next <= PRESETS.length) onChange(dayAfter(PRESETS[next - 1]!.days));
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-choice="${next}"]`)?.focus();
  };
  const picker = useRef<HTMLInputElement>(null);
  const chip = (active: boolean) =>
    cx("rounded-full border px-2.5 py-1 text-[12px] transition", active ? "border-accent/50 bg-accent-soft text-ink" : "border-line text-ink-2 hover:border-line-strong hover:text-ink");
  return (
    <div className="mt-3 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="By when" onKeyDown={onKey}>
      <span className="mr-1 inline-flex items-center gap-1.5 text-[12.5px] text-ink-3">
        <CalendarClock size={13} /> By when?
      </span>
      <button type="button" role="radio" aria-checked={value === null} tabIndex={value === null ? 0 : -1} data-choice="0" onClick={() => onChange(null)} className={chip(value === null)}>
        Suggest one
      </button>
      {PRESETS.map((p) => (
        <button key={p.label} type="button" role="radio" aria-checked={preset === p} tabIndex={preset === p ? 0 : -1} data-choice={PRESETS.indexOf(p) + 1} onClick={() => onChange(dayAfter(p.days))} className={chip(preset === p)}>
          {p.label}
        </button>
      ))}
      {/* A real button that opens the calendar; the input it drives sits under it, out of sight. */}
      <span className="relative inline-flex">
        <button type="button" role="radio" aria-checked={value !== null && !preset} tabIndex={value !== null && !preset ? 0 : -1} data-choice={PRESETS.length + 1} onClick={() => picker.current?.showPicker()} className={chip(value !== null && !preset)}>
          {value !== null && !preset ? shortDay(value) : "Pick a date"}
        </button>
        <input
          ref={picker}
          type="date"
          tabIndex={-1}
          aria-hidden
          min={dayAfter(0)}
          max={latestGoalDay()}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className="pointer-events-none absolute inset-0 -z-10 opacity-0"
        />
      </span>
      <p className="basis-full pt-0.5 text-[11.5px] text-ink-3">{value === null ? "Lati suggests a date from your plan's size." : "You can change it later."}</p>
    </div>
  );
}
