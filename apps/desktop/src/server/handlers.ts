import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RpcInput, RpcMethod, RpcOutputs, ServerEvent } from "@lati/contracts";
import { Effect } from "effect";
import { ROUND_SIZE } from "@lati/learning-core";
import type { AppHost } from "./app.ts";
import { nowIso, transaction } from "./db.ts";
import type { Engine } from "./engine.ts";
import { exportAll } from "./export.ts";
import { planDelete, runDelete } from "./graph-delete.ts";
import { importLearnHarness } from "./import-learnharness.ts";
import type { Prompts } from "./prompts.ts";
import type { Repo } from "./repo.ts";
import { annotate, library, notes, studySummary } from "./study.ts";
import type { Tutor } from "./tutor.ts";
import { chatSummaries, chatView, claimDetail, factDetail, graphView, topicClaimIds, topicFactIds } from "./views.ts";

/** Who's calling: the host machine, or a connected browser. */
export type Caller = "owner" | "device";

// Per-device RPC limits are intentionally not enforced yet; paired workspaces use remote.ts's allowlist.
export const mayCall = (_caller: Caller, _method: RpcMethod): boolean => true;

/** Failures are shown as they came, and may name a file or an address on the computer: a device sees neither. */
export const withoutHostDetails = (text: string): string =>
  text
    .replace(/(['"`‘“])(?:~|[a-z]:)?[\\/][^'"`’”\n]*(?=['"`’”])/gi, "$1…")
    .replace(/\b(?:https?|wss?|file):\/\/\S+/gi, "…")
    .replace(/(?<![\w/])(?:~|[a-z]:)?(?:[\\/][^\s\\/'"`,;:()]+){2,}[\\/]?/gi, "…");

export type Handlers = { [M in RpcMethod]: (input: RpcInput<M>, caller: Caller) => RpcOutputs[M] | Promise<RpcOutputs[M]> };

export interface HandlerDeps {
  dataDir: string;
  repo: Repo;
  engine: Engine;
  prompts: Prompts;
  host: AppHost;
  emit: (event: ServerEvent) => void;
  tutor: Tutor;
  /** True for an isolated paired browser workspace opened via openClient. */
  client?: boolean;
}

const OK = { ok: true } as const;

export function createHandlers({ dataDir, repo, engine, prompts, host, emit, tutor, client }: HandlerDeps): Handlers {
  const sessions = path.join(dataDir, "sessions");
  /** A folder that won't go is only clutter: it must not make the delete look failed. */
  const removeSessions = (chatIds: readonly string[]) =>
    Promise.all(chatIds.map((id) => rm(path.join(sessions, id), { recursive: true, force: true }).catch((e: unknown) => console.warn(`[lati] couldn't remove the folder of chat ${id}:`, e))));
  const refreshed = () => Effect.runPromise(tutor.refresh());
  const chatsChanged = () => emit({ type: "chats.changed" });
  const graphChanged = () => emit({ type: "graph.changed" });
  const busy = (chatId: string) => Boolean(engine.jobState(chatId)) || engine.queued(chatId) > 0;

  // A paired browser keeps its own study defaults, and never sees the proxy's address.
  const settings = () => (client ? { ...tutor.settings(), claudeProxyUrl: null, ...repo.studyDefaults() } : tutor.settings());

  return {
    "devices.control": (input) => {
      if (!host.devices) throw new Error("Device access is available only in the desktop app.");
      return host.devices(input);
    },
    "study.summary": ({ chatId }) => studySummary(repo, chatId),
    "study.finish": ({ chatId }) => {
      if (busy(chatId)) throw new Error("Wait for the tutor to finish.");
      const recap = studySummary(repo, chatId);
      repo.db
        .prepare("INSERT INTO study_sessions(chat_id, finished_at) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET finished_at = excluded.finished_at")
        .run(chatId, nowIso());
      emit({ type: "chat.changed", chatId });
      return recap;
    },
    "study.target": ({ chatId, target }) => {
      if (!repo.chat(chatId)) throw new Error("Chat not found.");
      repo.saveStudyPreferences(chatId, { target });
      emit({ type: "chat.changed", chatId });
      return studySummary(repo, chatId);
    },
    "study.preferences": ({ chatId, replaceOpenCard, ...patch }) => {
      if (!repo.chat(chatId)) throw new Error("Chat not found.");
      transaction(repo.db, () => {
        repo.saveStudyPreferences(chatId, patch);
        if (replaceOpenCard) engine.replaceOpenCard(chatId);
        engine.refreshRecall(chatId);
      });
      emit({ type: "chat.changed", chatId });
      return studySummary(repo, chatId);
    },
    "study.defaults": (patch) => {
      transaction(repo.db, () => {
        for (const [key, value] of Object.entries(patch)) if (value !== undefined) repo.saveSetting(key, value);
      });
      chatsChanged();
      return settings();
    },
    "study.review": () => {
      const claimIds = repo.dueClaims(nowIso(), 3);
      const factIds = repo.facts.due(nowIso()).slice(0, ROUND_SIZE).map((f) => f.factId);
      if (!claimIds.length && !factIds.length) throw new Error("No reviews are due right now.");
      return { chatId: engine.createPractice({ claimIds, factIds, title: "Today's review" }) };
    },
    "study.library": () => library(repo),
    "study.notes": ({ chatId }) => notes(repo, chatId),
    "study.annotate": (entry) => annotate(repo, entry),
    "study.material": () => {
      if (!host.pickMaterial) throw new Error("Study material files can only be picked in the desktop app.");
      return host.pickMaterial();
    },

    "app.bootstrap": () => {
      const all = { providers: tutor.statuses(), settings: settings(), chats: chatSummaries(repo), practice: repo.practiceSummary(new Date().toISOString()), claimCount: repo.claimCount(), dataDir };
      if (!client) return all;
      return {
        ...all,
        dataDir: "",
        providers: all.providers.map((p) => ({ ...p, path: null, proxyUrl: null, message: p.message && withoutHostDetails(p.message) })),
      };
    },
    "app.copyText": ({ text }) => {
      if (!host.copyText) throw new Error("Copying isn't available here.");
      host.copyText(text);
      return OK;
    },

    "providers.refresh": refreshed,
    "providers.testProxy": () => tutor.testProxy(),
    "providers.signIn": () => tutor.signIn(),
    "providers.submitSignInCode": async ({ code }) => {
      await tutor.submitSignInCode(code);
      return refreshed();
    },
    "providers.cancelSignIn": () => {
      tutor.cancelSignIn();
      return refreshed();
    },
    "providers.checkSignIn": async () => {
      await tutor.checkSignIn().finally(refreshed);
      return tutor.statuses();
    },
    "providers.signOut": async () => {
      await tutor.signOut();
      return refreshed();
    },

    "chats.list": () => chatSummaries(repo),
    "chats.get": ({ chatId }) => chatView(repo, engine, chatId),
    "chats.createGoal": ({ text, material }) => ({ chatId: engine.createGoal(text, material) }),
    "chats.createFree": () => ({ chatId: engine.createFree() }),
    "chats.createPractice": ({ claimIds, factIds, topicId, title }) => ({
      chatId: engine.createPractice(topicId ? { claimIds: topicClaimIds(repo, topicId), factIds: topicFactIds(repo, topicId), title } : { claimIds, factIds, title }),
    }),
    "recall.answer": ({ chatId, text, ...at }) => engine.answerRecall(chatId, at, text),
    "recall.later": ({ chatId, roundId }) => {
      engine.laterRecall(chatId, roundId);
      return OK;
    },
    "recall.dispute": ({ chatId, roundId, itemId }) => {
      engine.disputeRecall(chatId, roundId, itemId);
      return OK;
    },
    "facts.get": ({ factId }) => factDetail(repo, factId),
    "facts.delete": ({ factId }) => {
      if (!repo.facts.fact(factId)) throw new Error("That fact isn't saved any more.");
      transaction(repo.db, () => {
        repo.facts.delete([factId]);
        engine.factsDeleted([factId]);
      });
      graphChanged();
      chatsChanged();
      return OK;
    },
    "chats.send": ({ chatId, text, shaping }) => {
      engine.send(chatId, text, shaping);
      return OK;
    },
    "chats.note": ({ chatId, text }) => {
      engine.sendNote(chatId, text);
      return OK;
    },
    "chats.answerCard": ({ chatId, cardId, answer }) => {
      engine.answerCard(chatId, cardId, answer);
      return OK;
    },
    "chats.nextProblem": ({ chatId }) => {
      engine.nextProblem(chatId);
      return OK;
    },
    "chats.cancel": ({ chatId }) => {
      engine.cancel(chatId);
      return OK;
    },
    "chats.retry": ({ chatId }) => {
      engine.retry(chatId);
      return OK;
    },
    "chats.rename": ({ chatId, title }) => {
      repo.renameChat(chatId, title);
      chatsChanged();
      emit({ type: "chat.changed", chatId });
      return OK;
    },
    "chats.read": ({ chatId }) => {
      repo.markChatRead(chatId);
      chatsChanged();
      return OK;
    },
    "chats.delete": async ({ chatIds }) => {
      const ids = [...new Set(chatIds)].filter((id) => repo.chat(id));
      if (ids.length === 0) throw new Error("Chat not found.");
      // The tutors stop only once this has committed: a delete that fails leaves them working.
      transaction(repo.db, () => {
        for (const id of ids) {
          const running = engine.jobState(id);
          if (running) repo.discardJob(running.id, "cancelled", null);
          repo.deleteChat(id);
        }
      });
      for (const id of ids) engine.forget(id);
      await removeSessions(ids);
      chatsChanged();
      graphChanged();
      return OK;
    },

    "asides.get": ({ chatId, cardId }) => engine.aside(chatId, cardId),
    "asides.send": ({ chatId, cardId, text }) => {
      engine.askAside(chatId, cardId, text);
      return OK;
    },
    "visuals.get": ({ chatId, messageId, idea }) => engine.visual(chatId, messageId, idea),
    "visuals.make": ({ chatId, messageId, idea }) => {
      engine.makeVisual(chatId, messageId, idea);
      return OK;
    },
    "cards.event": ({ chatId, cardId, event, duringFinishing }) => engine.cardEvent(chatId, cardId, event, duringFinishing),
    "cards.background": ({ chatId, cardId, text }) => {
      engine.requestBackground(chatId, cardId, text);
      return OK;
    },
    "cards.know": ({ chatId, cardId }) => {
      engine.knowFromCard(chatId, cardId);
      return OK;
    },
    "cards.unknow": ({ chatId, cardId }) => {
      engine.unknowFromCard(chatId, cardId);
      return OK;
    },

    "goals.planAction": ({ goalId, claimId, action }) => {
      engine.planAction(goalId, claimId, action);
      return OK;
    },
    "goals.skipMeasure": ({ goalId }) => {
      engine.skipMeasure(goalId);
      return OK;
    },
    "goals.startOutline": ({ goalId, revision, keep, questionFormat }) => {
      engine.startOutline(goalId, revision, keep, questionFormat);
      return OK;
    },
    "goals.milestone": ({ goalId, key, action }) => {
      engine.milestoneAction(goalId, key, action);
      return OK;
    },
    "goals.startCapstone": ({ goalId }) => {
      engine.startCapstone(goalId);
      return OK;
    },
    "goals.addMilestones": ({ goalId, text }) => {
      engine.addMilestones(goalId, text);
      return OK;
    },
    "goals.wrapUp": ({ goalId }) => {
      engine.wrapUp(goalId);
      return OK;
    },
    "goals.keepGoing": ({ goalId }) => {
      engine.keepGoing(goalId);
      return OK;
    },

    "graph.get": ({ goalId, claimId }) => graphView(repo, goalId, claimId ?? null),
    "graph.claim": ({ claimId }) => claimDetail(repo, claimId),
    "graph.search": ({ query, limit = 20, exclude = [] }) => {
      const skip = new Set(exclude);
      return repo.searchClaims(query, limit + skip.size).filter((c) => !skip.has(c.id)).slice(0, limit);
    },
    "graph.planDelete": (target) => planDelete(repo, target, busy).plan,
    "graph.delete": async ({ token, ...target }) => {
      const work = planDelete(repo, target, busy);
      if (work.plan.blocked) throw new Error(work.plan.blocked);
      if (work.plan.token !== token) throw new Error("This changed since you looked. Look again before deleting.");
      const touched = transaction(repo.db, () => runDelete(repo, work));
      const gone = work.plan.chats.map((c) => c.id);
      for (const id of gone) engine.forget(id);
      // Before any await: a message sent meanwhile would skip it.
      engine.ideasDeleted(touched);
      engine.factsDeleted(work.facts.drop);
      await removeSessions(gone);
      chatsChanged();
      graphChanged();
      for (const chat of repo.listChats()) emit({ type: "chat.changed", chatId: chat.id });
      return OK;
    },

    "import.learnHarness": async ({ path: given }) => {
      const dir = given ?? (await host.pickFolder("Choose your LearnHarness data folder", path.join(host.homeDir, "Library", "Application Support", "LearnHarness", "data")));
      if (!dir) return null;
      const result = await Effect.runPromise(importLearnHarness(repo, dir));
      graphChanged();
      return result;
    },
    "data.export": async () => {
      const file = await host.pickSaveFile("Export Lati data", `lati-export-${new Date().toISOString().slice(0, 10)}.json`);
      if (!file) return null;
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(exportAll(repo.db), null, 2));
      return { path: file };
    },
    "prompts.list": () => prompts.list(),
    "prompts.save": ({ id, body }) => prompts.save(id, body),
    "prompts.reset": ({ id }) => prompts.reset(id),
    "settings.save": (change) => tutor.saveSettings(change),
  };
}
