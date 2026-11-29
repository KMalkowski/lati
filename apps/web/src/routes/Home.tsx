import type { ServerEvent } from "@lati/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Download, Dumbbell, TerminalSquare } from "lucide-react";
import { Composer } from "../components/Composer.tsx";
import { dueLabel } from "../lib/format.ts";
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

  const start = async (text: string) => {
    const { chatId } = await rpc("chats.createGoal", { text });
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
          <h1 className="text-[28px] font-semibold tracking-tight text-ink">What do you want to understand?</h1>
          <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
            Say it in your own words. Lati finds the ideas it rests on, checks which ones you already have, and teaches the rest one step at a time.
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

          <div className="mt-4 flex flex-wrap gap-2">
            {EXAMPLES.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => void start(e)}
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
              disabled={!data || data.practice.known === 0}
              className="group flex flex-col items-stretch justify-start rounded-xl border border-line bg-surface p-4 text-left transition enabled:hover:border-line-strong disabled:opacity-60"
            >
              <div className="flex items-center gap-2 text-[13px] font-medium text-ink">
                <Dumbbell size={15} className="text-accent" /> Practice
                {data && data.practice.due > 0 && <span className="ml-auto rounded-full bg-accent px-1.5 text-[11px] text-accent-ink">{data.practice.due} due</span>}
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-2">
                {!data || data.practice.known === 0
                  ? "Ideas you've shown you know come back here, spaced out so they stick."
                  : data.practice.due > 0
                    ? "Fresh problems on ideas that are due. Keep going as long as you like."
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
