import type { ChatView, GoalView } from "@lati/contracts";
import { useState, type ReactNode } from "react";
import { rpc } from "../lib/rpc.ts";
import { joinNames, keptMilestones, milestoneName, plural } from "../lib/tree.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { toast } from "./Toaster.tsx";

interface Ask {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  tone: "danger" | "accent";
  run: () => Promise<unknown>;
}

const say = (e: unknown) => toast(e instanceof Error ? e.message : String(e));

/**
 * Why a milestone (or the final task) can't start right now, or null: a step only switches once the tutor is idle
 * and the open card is answered or skipped.
 */
export function startBlocked(view: Pick<ChatView, "job" | "openCardId">): string | null {
  if (view.job) return "Wait for the tutor to finish";
  if (view.openCardId) return "Answer or skip the open card first";
  return null;
}

/**
 * A tree goal's actions, shared by the Plan tab, the milestone cards, the paused bar and the menus: each one says why
 * it failed in a toast, and the ones that drop or close something ask first.
 */
export function useTreeActions(goal: GoalView | null) {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const goalId = goal?.goal.id ?? "";
  const tree = goal?.tree ?? null;

  const run = async (key: string, p: () => Promise<unknown>): Promise<boolean> => {
    setBusy(key);
    try {
      await p();
      return true;
    } catch (e) {
      say(e);
      return false;
    } finally {
      setBusy(null);
    }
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

  return { startMilestone, retry, startCapstone, keepGoing, addMilestones, askDrop, askWrapUp, busy, dialog };
}

export type TreeActions = ReturnType<typeof useTreeActions>;
