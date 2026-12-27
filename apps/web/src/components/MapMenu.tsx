import type { DeletePlan, GraphView } from "@lati/contracts";
import { Crosshair, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useAction } from "../lib/action.ts";
import { rpc } from "../lib/rpc.ts";
import { toast } from "../lib/toast.ts";
import { plural } from "../lib/tree.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import type { MapMenuTarget } from "./IslandMap.tsx";
import { Menu, type MenuAnchor } from "./Menu.tsx";

export function useMapMenu({ view, onOpen, onDeleted }: { view: GraphView | undefined; onOpen: (target: MapMenuTarget) => void; onDeleted: (target: MapMenuTarget) => void }) {
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; target: MapMenuTarget } | null>(null);
  // The name is kept: once deleted, the map no longer has it for the toast.
  const [confirm, setConfirm] = useState<{ target: MapMenuTarget; plan: DeletePlan; name: string; title: string; body: ReactNode } | null>(null);

  const nameOf = (target: MapMenuTarget) =>
    "claimId" in target ? (view?.nodes.find((n) => n.id === target.claimId)?.name ?? "this idea") : (view?.topics.find((t) => t.id === target.topicId)?.name ?? "this topic");

  const askDelete = useAction(async (target: MapMenuTarget) => {
    const plan = await rpc("graph.planDelete", target);
    if (plan.blocked) throw new Error(plan.blocked);
    const name = nameOf(target);
    if ("claimId" in target) {
      const plans = plan.goals.filter((g) => !g.lostTarget);
      const lost = plan.goals.filter((g) => g.lostTarget);
      setConfirm({
        target,
        plan,
        name,
        title: `Delete “${name}”?`,
        body: (
          <>
            <p>Its links and your progress on it are deleted.</p>
            {plan.dependents > 0 && <p className="mt-1.5">{plural(plan.dependents, "other idea loses its", "other ideas lose their")} link to it.</p>}
            {plans.length > 0 && <p className="mt-1.5">It leaves the {plans.length === 1 ? "plan" : "plans"} of {plans.map((g) => `“${g.title}”`).join(", ")}.</p>}
            {plan.orphans > 0 && (
              <p className="mt-1.5">
                {plural(plan.orphans, "idea that only led to it leaves", "ideas that only led to it leave")} the {plan.orphanGoals.length === 1 ? "plan" : "plans"} of {plan.orphanGoals.map((t) => `“${t}”`).join(", ")} too.
              </p>
            )}
            {plan.facts > 0 && <p className="mt-1.5">{plural(plan.facts, "fact")} only it used {plan.facts === 1 ? "goes" : "go"} with it.</p>}
            {lost.length > 0 && <p className="mt-1.5">{lost.map((g) => `“${g.title}”`).join(", ")} (finished) {lost.length === 1 ? "loses what it was for" : "lose what they were for"}.</p>}
          </>
        ),
      });
      return;
    }
    const more = plan.claimIds.length - plan.names.length;
    setConfirm({
      target,
      plan,
      name,
      title: `Delete the topic “${name}”?`,
      body: (
        <>
          {plan.claimIds.length > 0 ? (
            <>
              <p>{plural(plan.claimIds.length, "idea", "ideas")} and your progress on them:</p>
              <p className="mt-1 rounded-lg bg-raised px-3 py-2 text-[12.5px] text-ink">
                {plan.names.join(", ")}
                {more > 0 && `, and ${more} more`}
              </p>
            </>
          ) : (
            <p>No ideas: every one of them is used by another topic too.</p>
          )}
          {plan.chats.length > 0 && (
            <>
              <p className="mt-1.5">{plan.chats.length === 1 ? "This goal and its chat:" : "These goals and their chats:"}</p>
              <ul className="mt-1 space-y-0.5">
                {plan.chats.map((c) => (
                  <li key={c.id} className="flex items-baseline gap-2">
                    <span className="min-w-0 flex-1 break-words text-ink">{c.title}</span>
                    <span className={c.open ? "shrink-0 text-[11.5px] font-medium text-danger" : "shrink-0 text-[11.5px] text-ink-3"}>{c.open ? "in progress" : "finished"}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.facts > 0 && <p className="mt-1.5">{plural(plan.facts, "fact")} and {plan.facts === 1 ? "its" : "their"} recall history.</p>}
          {plan.dependents > 0 && <p className="mt-1.5">{plural(plan.dependents, "idea that stays loses a link", "ideas that stay lose a link")} to these.</p>}
          {plan.kept > 0 && <p className="mt-1.5">{plural(plan.kept, "idea another topic also uses stays", "ideas other topics also use stay")}.</p>}
        </>
      ),
    });
  });

  const open = (target: MapMenuTarget, x: number, y: number) => setMenu({ anchor: { x, y, align: "left", above: y }, target });

  const element = (
    <>
      {menu && (
        <Menu
          anchor={menu.anchor}
          label={nameOf(menu.target)}
          onClose={() => setMenu(null)}
          items={[
            { label: "claimId" in menu.target ? "Open idea" : "Open topic", icon: <Crosshair size={13} />, onSelect: () => onOpen(menu.target) },
            "separator",
            { label: "claimId" in menu.target ? "Delete idea…" : "Delete topic…", icon: <Trash2 size={13} />, danger: true, onSelect: () => void askDelete.run(menu.target) },
          ]}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel="Delete"
          busyLabel="Deleting…"
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            await rpc("graph.delete", { ...confirm.target, token: confirm.plan.token });
            const { target, name } = confirm;
            setConfirm(null);
            onDeleted(target);
            toast(`Deleted “${name}”`);
          }}
        />
      )}
    </>
  );
  return { open, element };
}
