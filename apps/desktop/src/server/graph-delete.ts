import { createHash } from "node:crypto";
import type { DeletePlan } from "@lati/contracts";
import { assignTopics } from "@lati/learning-core";
import type { Repo } from "./repo.ts";
import { OTHER_TOPIC } from "./views.ts";

export type DeleteTarget = { claimId: string } | { topicId: string };

/** A plan, plus what only the server needs to carry it out. */
export interface DeleteWork {
  plan: DeletePlan;
  /** Kept ideas that leave a deleted imported topic: their source rows for it go. */
  detach: { claimId: string; topicKey: string }[];
}

/**
 * What deleting from the knowledge map takes with it, worked out before anything changes:
 * - an idea: itself, its links and its progress; goals that use it carry on without it. An open goal's own target
 *   isn't deleted here: that's deleting the goal.
 * - a topic (an island, with the subtopics that joined it): its goal chats, and the ideas no other topic uses. Ideas
 *   another goal or an imported session also brought in stay, and move to that topic.
 * Nothing is deleted while the tutor is working or has work queued anywhere, so no step loses an idea under it.
 */
export function planDelete(repo: Repo, target: DeleteTarget, busy: (chatId: string) => boolean): DeleteWork {
  const pending = repo.pendingClaimIds();
  const working = repo.listChats().find((c) => busy(c.id));
  const blockedBusy = working ? `The tutor is working in “${working.title}”. Try again once it's done.` : null;
  const title = (goalId: string) => {
    const g = repo.goal(goalId);
    return g ? (repo.chat(g.chatId)?.title ?? g.title) : "";
  };
  // Everything the dialog shows or the delete does: if any of it changes before Delete, the delete is refused.
  const token = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
  /** Links between ideas that go and ideas that stay, either way round. */
  const cutLinks = (gone: Set<string>) =>
    repo
      .allEdges(null)
      .filter((e) => gone.has(e.premiseId) !== gone.has(e.claimId))
      .map((e) => `${e.premiseId}>${e.claimId}`)
      .toSorted();
  const survivors = (links: string[], gone: Set<string>) => new Set(links.flatMap((l) => l.split(">")).filter((id) => !gone.has(id))).size;

  if ("claimId" in target) {
    const claim = repo.claim(target.claimId);
    if (!claim) throw new Error("That idea isn't in your graph.");
    if (pending.has(claim.id)) throw new Error("It's part of a draft that isn't saved yet.");
    const rows = repo.db.prepare("SELECT goal_id, role FROM goal_claims WHERE claim_id = ? AND job_id IS NULL").all(claim.id) as { goal_id: string; role: string }[];
    const goals = rows.map((r) => ({ id: r.goal_id, title: title(r.goal_id), lostTarget: r.role === "target" }));
    // A goal's target can't go while the goal is open, or while a wrapped-up tree goal can still be reopened (Keep going).
    const ownTarget = rows.find((r) => {
      const g = repo.goal(r.goal_id);
      return r.role === "target" && (g?.stage !== "done" || g.closedReason === "wrapped");
    });
    const blocked = ownTarget ? `“${claim.name}” is what the goal “${title(ownTarget.goal_id)}” is for. Delete that goal instead.` : blockedBusy;
    const gone = new Set([claim.id]);
    const links = cutLinks(gone);
    const cut = rows.filter((r) => repo.goal(r.goal_id)?.stage !== "done").map((r) => ({ title: title(r.goal_id), n: orphansOf(repo, r.goal_id, gone).length })).filter((g) => g.n > 0);
    const orphans = cut.reduce((n, g) => n + g.n, 0);
    return {
      plan: {
        claimIds: [claim.id],
        names: [claim.name],
        kept: 0,
        dependents: survivors(links, gone),
        orphans,
        orphanGoals: cut.map((g) => g.title),
        chats: [],
        goals,
        blocked,
        token: token([claim.id], goals.toSorted((a, b) => a.id.localeCompare(b.id)), links, cut),
      },
      detach: [],
    };
  }

  const { topics, memberships } = repo.topicMemberships();
  const { home, parent } = assignTopics(topics, memberships, repo.edgesWithPending());
  const root = (key: string) => {
    let k = key;
    for (let p = parent.get(k); p !== undefined; p = parent.get(k)) k = p;
    return k;
  };
  // The island: its topic and the subtopics that joined it.
  const keys = new Set(topics.map((t) => t.key).filter((k) => root(k) === target.topicId));
  if (keys.size === 0 && target.topicId !== OTHER_TOPIC) throw new Error("That topic isn't in your graph.");
  const onIsland = (repo.db.prepare("SELECT id, name FROM claims WHERE job_id IS NULL ORDER BY created_at").all() as { id: string; name: string }[]).filter(
    (c) => (home.get(c.id) ?? OTHER_TOPIC) === target.topicId,
  );
  const elsewhere = new Set(memberships.filter((m) => !keys.has(m.topicKey)).map((m) => m.claimId));
  const gone = onIsland.filter((c) => !elsewhere.has(c.id));
  const kept = new Set(onIsland.filter((c) => elsewhere.has(c.id)).map((c) => c.id));
  const chats = [...keys]
    .filter((k) => k.startsWith("g:"))
    .map((k) => repo.goal(k.slice(2)))
    .flatMap((g) => {
      const chat = g ? repo.chat(g.chatId) : null;
      return g && chat ? [{ id: chat.id, title: chat.title, open: g.stage !== "done" }] : [];
    });
  const ids = gone.map((c) => c.id);
  const goneSet = new Set(ids);
  // Every surviving idea leaves the deleted imported sessions, wherever it's drawn: otherwise the topic comes back.
  const detach = memberships
    .filter((m) => !goneSet.has(m.claimId) && keys.has(m.topicKey) && m.topicKey.startsWith("s:"))
    .map((m) => ({ claimId: m.claimId, topicKey: m.topicKey }))
    .toSorted((a, b) => `${a.claimId}${a.topicKey}`.localeCompare(`${b.claimId}${b.topicKey}`));
  const links = cutLinks(goneSet);
  return {
    plan: {
      claimIds: ids,
      names: gone.slice(0, 5).map((c) => c.name),
      kept: kept.size,
      dependents: survivors(links, goneSet),
      orphans: 0,
      orphanGoals: [],
      chats,
      goals: [],
      blocked: blockedBusy,
      token: token(ids.toSorted(), chats.toSorted((a, b) => a.id.localeCompare(b.id)), links, detach),
    },
    detach,
  };
}

/**
 * Carries out a plan, in one transaction: the topic's goal chats, surviving ideas' sources for its imported sessions,
 * then the ideas (their links, sources, evidence, schedules and goal memberships go with them). A card about a deleted
 * idea that's still waiting goes too: unanswered, an open problem, or the answer whose grading failed (and with it
 * that Retry). Past cards stay, as history. Returns the chats whose step was on a deleted idea, so it can move on.
 */
export function runDelete(repo: Repo, { plan, detach }: DeleteWork): string[] {
  const ids = new Set(plan.claimIds);
  for (const c of plan.chats) repo.deleteChat(c.id);
  for (const d of detach) repo.detachSession(d.claimId, d.topicKey);
  // Open goals that used a deleted idea: what only led to it leaves the goal too (it stays in the graph).
  const open = repo.goalIds().filter((id) => {
    const g = repo.goal(id);
    return g && g.stage !== "done" && repo.goalClaims(id).some((r) => ids.has(r.claimId));
  });
  const orphaned = new Map<string, Set<string>>();
  for (const goalId of open) {
    const lost = orphansOf(repo, goalId, ids);
    if (lost.length === 0) continue;
    const drop = repo.db.prepare("DELETE FROM goal_claims WHERE goal_id = ? AND claim_id = ?");
    for (const id of lost) drop.run(goalId, id);
    orphaned.set(repo.goal(goalId)!.chatId, new Set(lost));
  }
  const touched = new Set<string>();
  for (const chat of repo.listChats()) {
    const failed = repo.unresolvedInput(chat.id) as { type?: string; cardId?: string } | null;
    const here = orphaned.get(chat.id);
    const affects = (id: string) => ids.has(id) || (here?.has(id) ?? false);
    for (const m of repo.messages(chat.id)) {
      for (const p of m.parts) {
        if (p.type !== "card" || !p.card.claimIds.some(affects)) continue;
        const retry = failed?.type === "answer" && failed.cardId === p.card.id;
        const waiting = p.card.answer === null || (p.card.kind === "problem" && p.card.verdict === null) || retry;
        if (!waiting) continue;
        repo.removeCard(chat.id, p.card.id);
        if (retry) repo.retireFailedJobs(chat.id);
        touched.add(chat.id);
      }
    }
  }
  for (const goalId of repo.goalIds()) {
    const g = repo.goal(goalId);
    if (g?.currentClaimId && (ids.has(g.currentClaimId) || orphaned.get(g.chatId)?.has(g.currentClaimId))) {
      repo.updateGoal(goalId, { currentClaimId: null });
      touched.add(g.chatId);
    }
  }
  const del = repo.db.prepare("DELETE FROM claims WHERE id = ?");
  const due = repo.db.prepare("UPDATE goals SET check_due = NULL WHERE check_due = ?");
  for (const id of ids) {
    due.run(id);
    del.run(id);
  }
  return [...touched];
}

/** A goal's ideas that `gone` cuts off: they led to one of its targets before, and don't once it's deleted. */
function orphansOf(repo: Repo, goalId: string, gone: ReadonlySet<string>): string[] {
  const before = new Set(unreached(repo, goalId, new Set()));
  return unreached(repo, goalId, gone).filter((id) => !before.has(id));
}

/** A goal's ideas (other than `gone`) with no path to any of its targets. */
function unreached(repo: Repo, goalId: string, gone: ReadonlySet<string>): string[] {
  const rows = repo.goalClaims(goalId).filter((r) => !gone.has(r.claimId));
  const inGoal = new Set(rows.map((r) => r.claimId));
  const premises = new Map<string, string[]>();
  for (const e of repo.allEdges(null)) {
    if (!inGoal.has(e.premiseId) || !inGoal.has(e.claimId)) continue;
    premises.set(e.claimId, [...(premises.get(e.claimId) ?? []), e.premiseId]);
  }
  const reached = new Set<string>();
  const stack = rows.filter((r) => r.role === "target").map((r) => r.claimId);
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (reached.has(id)) continue;
    reached.add(id);
    stack.push(...(premises.get(id) ?? []));
  }
  return rows.filter((r) => !reached.has(r.claimId)).map((r) => r.claimId);
}
