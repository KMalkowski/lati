import type { ChatView, GoalView } from "@lati/contracts";
import { useState, type ReactNode } from "react";
import { useAction } from "../lib/action.ts";
import { rpc } from "../lib/rpc.ts";
import { joinNames, keptMilestones, milestoneName, plural } from "../lib/tree.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

interface Ask {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  tone: "danger" | "accent";
  run: () => Promise<unknown>;
}

export function startBlocked(view: Pick<ChatView, "job" | "openCardId" | "openRoundId">): string | null {
  if (view.job) return "Wait for the tutor to finish";
  if (view.openCardId) return "Answer or skip the open card first";
  if (view.openRoundId) return "Finish the quick recall first, or pick Not now";
  return null;
}

export function useTreeActions(goal: GoalView | null) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const action = useAction((p: () => Promise<unknown>) => p());
  const goalId = goal?.goal.id ?? "";
  const tree = goal?.tree ?? null;

  const run = (name: string, p: () => Promise<unknown>) => {
    setRunning(name);
    return action.run(p);
  };

  const startMilestone = (key: string) => run(`start:${key}`, () => rpc("goals.milestone", { goalId, key, action: "start" }));
  const retry = (key: string) => run(`retry:${key}`, () => rpc("goals.milestone", { goalId, key, action: "retry" }));
  const startCapstone = () => run("capstone", () => rpc("goals.startCapstone", { goalId }));
  const keepGoing = () => run("keep", () => rpc("goals.keepGoing", { goalId }));
  const addMilestones = (text: string) => run("add", () => rpc("goals.addMilestones", { goalId, text }));

  const askDrop = (key: string) => {
    if (!tree) return;
    const name = milestoneName(tree, key);
    const after = keptMilestones(tree).filter((m) => m.after.includes(key));
    setAsk({
      title: `Drop ${name}?`,
      body: (
        <>
          <p>It leaves this goal. Ideas you've learned for it stay in your knowledge graph.</p>
          {after.length > 0 && (
            <p className="mt-1.5">
              {joinNames(after.map((m) => m.name))} {after.length === 1 ? "comes" : "come"} after it, and will stop waiting on it.
            </p>
          )}
        </>
      ),
      confirmLabel: "Drop it",
      busyLabel: "Dropping…",
      tone: "danger",
      run: () => rpc("goals.milestone", { goalId, key, action: "drop" }),
    });
  };

  const askWrapUp = () => {
    if (!tree) return;
    const kept = keptMilestones(tree).length;
    setAsk({
      title: "Wrap up this goal here?",
      body: (
        <p>
          It closes with {tree.reached} of {plural(kept, "milestone")} reached. Nothing you've learned is lost, and you can keep going later.
        </p>
      ),
      confirmLabel: "Wrap up",
      busyLabel: "Wrapping up…",
      tone: "accent",
      run: () => rpc("goals.wrapUp", { goalId }),
    });
  };

  const dialog = ask && (
    <ConfirmDialog
      title={ask.title}
      body={ask.body}
      confirmLabel={ask.confirmLabel}
      busyLabel={ask.busyLabel}
      tone={ask.tone}
      onConfirm={async () => {
        await ask.run();
      }}
      onClose={() => setAsk(null)}
    />
  );

  return { startMilestone, retry, startCapstone, keepGoing, addMilestones, askDrop, askWrapUp, busy: action.busy ? running : null, dialog };
}

export type TreeActions = ReturnType<typeof useTreeActions>;
