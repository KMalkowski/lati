import type { RpcOutputs, ServerEvent } from "@lati/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, ChevronDown, Download, Dumbbell, Lightbulb, Paperclip, TerminalSquare } from "lucide-react";
import { useEffect, useState } from "react";
import { Composer } from "../components/Composer.tsx";
import { NavButton } from "../components/MobileNav.tsx";
import { Today } from "../components/StudySession.tsx";
import { useAction } from "../lib/action.ts";
import { dueLabel, relativeTime } from "../lib/format.ts";
import { usePractice } from "../lib/practice.ts";
import { remote, rpc, useRpc } from "../lib/rpc.ts";
import { plural } from "../lib/tree.ts";

const EXAMPLES = [
  "Why does a neural network need a nonlinear activation?",
  "How does public-key cryptography let strangers share a secret?",
  "What does a p-value actually tell me?",
  "Why is the sky blue but sunsets red?",
];

const refresh = (e: ServerEvent) => e.type === "chats.changed" || e.type === "providers.changed" || e.type === "graph.changed";

export function HomePage({ newGoal = false }: { newGoal?: boolean }) {
  const navigate = useNavigate();
  const { data, reload, error } = useRpc("app.bootstrap", {}, refresh);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) reload();
    };
    const timer = setInterval(update, 60000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [reload]);

  const chosen = data?.settings.provider ?? "claude";
  const claude = data?.providers.find((p) => p.id === chosen);
  const needsSetup = !remote && claude !== undefined && !claude.ready;

  const [seed, setSeed] = useState<{ text: string; n: number } | undefined>(undefined);
  const goals = data?.chats.filter((c) => c.kind === "goal" && c.stage !== "done") ?? [];
  const [material, setMaterial] = useState<RpcOutputs["study.material"]>(null);
  const attach = useAction(async () => {
    const file = await rpc("study.material", {});
    if (file) setMaterial(file);
  }, "inline");
  const start = useAction(async (text: string) => {
    const { chatId } = await rpc("chats.createGoal", { text, material: material?.text.trim() || undefined });
    void navigate({ to: "/chat/$chatId", params: { chatId } });
  }, "inline");
  const practice = usePractice();
  const [showExamples, setShowExamples] = useState(false);

  const factsDue = data?.practice.facts.due ?? 0;
  const factsWaiting = factsDue + (data?.practice.facts.fresh ?? 0);
  const nothingToPractice = !data || (data.practice.available === 0 && factsWaiting === 0);
  const practiceDetail =
    !data || nothingToPractice
      ? "Review ideas as you learn them."
      : factsDue > 0 && data.practice.due === 0
        ? `${plural(factsDue, "fact")} to recall. It takes a minute or two.`
      : data.practice.due > 0
        ? data.practice.fresh > 0
          ? `Fresh problems on ideas that are due, then ${data.practice.fresh} from your graph not practiced yet.`
          : "Fresh problems on ideas that are due. Keep going as long as you like."
        : data.practice.fresh > 0
          ? `Start with ${data.practice.fresh === 1 ? "the idea" : `${data.practice.fresh} ideas`} from your graph you haven't practiced yet.`
          : `Nothing due. Next review ${dueLabel(data.practice.nextDue)}.`;
  const importDetail =
    data && data.claimCount > 0 ? `Your graph has ${data.claimCount} ideas. Import again any time; nothing is duplicated.` : "Build on ideas you already know.";

  if (!data && !newGoal) return <div className="drag flex items-center gap-2 p-6 text-sm text-ink-2 max-md:p-2"><NavButton />{error}</div>;

  return (
    <div className="flex h-full flex-col">
      <div className="drag flex h-[52px] shrink-0 items-center px-2 max-md:h-14"><NavButton /></div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!newGoal && goals.length > 0 && data ? (
          <>
            {needsSetup && (
              <Link className="mx-auto block max-w-[740px] px-8 pt-4 text-sm text-parked underline max-md:px-4" to="/settings">
                Connect your tutor in Settings
              </Link>
            )}
            <Today goals={goals} due={data.practice.due} factsDue={factsDue} />
          </>
        ) : (
          <div className="mx-auto flex max-w-[680px] flex-col px-6 pt-[9vh] pb-16 max-md:px-4 max-md:pt-[4vh] max-md:pb-[max(4rem,env(safe-area-inset-bottom))]">
            <h1 className="reading-title text-ink">What do you want to learn?</h1>
            <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">Start with a question or a skill. Lati builds a plan around what you already know.</p>

            {needsSetup && (
              <div className="mt-6 flex items-start gap-3 rounded-xl border border-parked/30 bg-parked-soft px-4 py-3">
                <TerminalSquare size={16} className="mt-0.5 shrink-0 text-parked" />
                <div className="text-[13px] text-ink">
                  <p className="font-medium">{chosen === "antigravity" ? "Connect Antigravity" : "Connect Claude Code"}</p>
                  <p className="mt-0.5 text-ink-2">{claude?.message ?? "Install Claude Code and sign in with your Claude plan."}</p>
                  <Link to="/settings" className="mt-1.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-parked hover:underline">
                    Open settings <ArrowRight size={12} />
                  </Link>
                </div>
              </div>
            )}

            <div className="mt-7">
              <Composer
                large
                autoFocus
                sending={attach.busy || start.busy}
                seed={seed}
                draftKey="home"
                placeholder="e.g. I want to understand how transformers pay attention"
                onSend={start.run}
                hint="Enter to start · Shift+Enter for a new line"
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-ink-2 max-md:text-[14px]">
              {!window.lati && !material && (
                <button type="button" className="inline-flex items-center gap-1.5 py-2 hover:text-accent" onClick={() => setMaterial({ name: "Study notes", text: "", truncated: false })}>
                  <Paperclip size={14} />
                  Paste notes
                </button>
              )}
              {Boolean(window.lati) && (
                <button type="button" disabled={attach.busy} className="inline-flex items-center gap-1.5 rounded-md py-1 hover:text-accent disabled:opacity-60" onClick={() => void attach.run()}>
                  <Paperclip size={13} />
                  {attach.busy ? "Reading on this Mac…" : material ? "Replace material" : "Add a PDF, picture or notes"}
                </button>
              )}
              <button
                type="button"
                aria-expanded={showExamples}
                aria-controls="goal-examples"
                className="ml-auto inline-flex items-center gap-1 rounded-md py-1 hover:text-ink max-md:py-2"
                onClick={() => setShowExamples((v) => !v)}
              >
                <Lightbulb size={13} /> Need an idea? <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${showExamples ? "rotate-180" : ""}`} />
              </button>
            </div>
            {attach.error && <p role="alert" className="mt-1 text-[12.5px] text-warn">{attach.error}</p>}
            {start.error && <p role="alert" className="mt-1 text-[12.5px] text-warn">{start.error}</p>}
            {showExamples && (
              <ul id="goal-examples" className="mt-2 flex flex-wrap gap-2">
                {EXAMPLES.map((e) => (
                  <li key={e}>
                    <button
                      type="button"
                      onClick={() => {
                        setSeed((s) => ({ text: e, n: (s?.n ?? 0) + 1 }));
                        setShowExamples(false);
                      }}
                      title="Put it in the box to edit"
                      className="rounded-full border border-line bg-surface/60 px-3 py-1.5 text-left text-[12.5px] text-ink-2 transition hover:border-line-strong hover:text-ink max-md:py-2 max-md:text-[14px]"
                    >
                      {e}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {material && (
              <div className="mt-3 rounded-xl border border-line bg-surface p-3 text-[12.5px] text-ink-2">
                <div className="flex items-center justify-between gap-2">
                  <strong className="truncate text-ink">{material.name}</strong>
                  <button type="button" className="text-accent hover:text-accent-hover" onClick={() => setMaterial(null)}>
                    Remove
                  </button>
                </div>
                <p className="my-1">Review the text below. Starting the goal sends it to your tutor and saves it in this chat.</p>
                {material.truncated && <p className="text-parked">Only the first 40 pages or 16,000 characters fit. Edit the excerpt as needed.</p>}
                <textarea
                  aria-label="Study material"
                  className="mt-2 h-32 w-full rounded-md border border-line bg-canvas p-2 text-ink"
                  maxLength={16000}
                  value={material.text}
                  onChange={(e) => setMaterial({ ...material, text: e.target.value })}
                />
              </div>
            )}

            {!newGoal && !!data?.chats.length && (
              <section className="mt-10">
                <h2 className="mb-2 text-xs font-medium tracking-wide text-ink-2 uppercase">Recent threads</h2>
                {data.chats.slice(0, 3).map((chat) => (
                  <Link key={chat.id} to="/chat/$chatId" params={{ chatId: chat.id }} className="flex items-center gap-3 rounded-lg py-3 hover:text-accent">
                    <span className="min-w-0 flex-1 truncate font-medium">{chat.title}</span>
                    <span className="text-xs text-ink-2">{chat.running ? "Working…" : chat.unread ? "New reply" : relativeTime(chat.updatedAt)}</span>
                    <ArrowRight size={14} />
                  </Link>
                ))}
              </section>
            )}
            <div hidden={remote && nothingToPractice} className="mt-10 border-t border-line pt-3">
              <button
                type="button"
                onClick={() => void practice.run()}
                disabled={nothingToPractice}
                title={practiceDetail}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] text-ink-2 transition enabled:hover:bg-raised enabled:hover:text-ink disabled:opacity-60 max-md:py-3 max-md:text-[14px]"
              >
                <Dumbbell size={14} className="shrink-0 text-ink-2" />
                <span className="font-medium text-ink">Practice</span>
                <span className="min-w-0 text-pretty">{practiceDetail}</span>
                {data && data.practice.due + factsDue > 0 && <span className="ml-auto shrink-0 rounded-full bg-accent px-1.5 text-[11px] text-accent-ink">{data.practice.due + factsDue} due</span>}
                {data && data.practice.due + factsDue === 0 && data.practice.fresh > 0 && <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{data.practice.fresh} new</span>}
              </button>
              {!remote && (
                <Link to="/settings" hash="import" title={importDetail} className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] text-ink-2 transition hover:bg-raised hover:text-ink">
                  <Download size={14} className="shrink-0 text-ink-2" />
                  <span className="shrink-0 font-medium text-ink">Import LearnHarness</span>
                  <span className="min-w-0 text-pretty">{importDetail}</span>
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
