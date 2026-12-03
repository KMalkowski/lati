import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type {
  Card,
  CardAnswer,
  CardKind,
  Chat,
  FailureClass,
  JobKind,
  JobState,
  Message,
  MessagePart,
  PromptId,
  ServerEvent,
  Settings,
  Stage,
} from "@lati/contracts";
import { isGuess } from "@lati/contracts";
import {
  CARD_KINDS_BY_JOB,
  MAX_DEPTH,
  MAX_MEASURE_QUESTIONS,
  MAX_RECHECKS,
  MAX_TURNS_PER_JOB,
  TOOL_DESCRIPTIONS,
  TOOLS_BY_JOB,
  ToolInputs,
  chatJob,
  choiceKey,
  bracket,
  decideAfterCheck,
  depthsFromTargets,
  draftJob,
  evidenceForVerdict,
  firstSchedule,
  formatClaims,
  formatZodError,
  goalDone,
  isKnown,
  measureJob,
  missingToolFollowUp,
  normalizeStatement,
  nextSchedule,
  parseToolInput,
  planOrder,
  practiceJob,
  teachJob,
  type AnsweredCard,
  type ClaimLine,
  type GoalClaimState,
  type ToolInput,
  type ToolName,
  setAsideCount,
} from "@lati/learning-core";
import type { ProviderAdapter, ProviderEvent, ToolResult, TurnTool } from "@lati/providers";
import { newId, nowIso, transaction } from "./db.ts";
import { deriveGoal, measurePlan, teachingStart, type DerivedGoal, type MeasurePlan } from "./goal-state.ts";
import type { Prompts } from "./prompts.ts";
import { LoopError, type Repo } from "./repo.ts";

/** Error marker on queued jobs that Stop dropped before they ran. */
export const NOT_SENT = "not sent";

/** No provider events for this long interrupts the turn (spec: stall watchdog). */
export const STALL_MS = 3 * 60 * 1000;
/** A turn that keeps retrying longer than this is stopped (T3's PROVIDER_RETRY_BUDGET_MS). */
export const RETRY_BUDGET_MS = 10 * 60 * 1000;
/** Hard wall-clock limit for one provider turn. */
export const TURN_LIMIT_MS = 20 * 60 * 1000;

export type JobInput =
  | { type: "start" }
  /** `fresh`: start a new provider session (a redraft: the old one remembers the deleted draft's claims). */
  | { type: "message"; text: string; messageId?: string; fresh?: boolean }
  | { type: "answer"; cardId: string }
  | { type: "next" }
  | { type: "continue" };

interface ChatRuntime {
  /** `superseded`: stopped because the learner moved on (skipped measuring, changed the scope); no notice, no Retry. */
  running: { jobId: string; abort: AbortController; state: JobState; superseded?: boolean } | null;
  /** Waiting inputs; each is already a "queued" row in the jobs table, so restarts keep them. */
  queue: { input: JobInput; jobId: string }[];
}

interface JobCtx {
  jobId: string;
  chat: Chat;
  goalId: string | null;
  kind: JobKind;
  answered: Card | null;
  called: Set<ToolName>;
  askedCard: boolean;
  askedKind: CardKind | null;
  /** Set by afterCommit; the next step is queued only once the commit has succeeded. */
  continueAfter: boolean;
  measureComplete: boolean;
  goalReached: boolean;
  requirePropose: boolean;
  draftSubmitted: boolean;
  /** Teach: the claim being taught. Written to the goal only when the job commits. */
  currentClaimId: string | null;
  /** Teach: what this step is: a written probe (no teaching first) or the predict → explain → check cycle. */
  stepKind: "probe" | "teach";
  /** Card verdicts, applied when the job commits so a failed job leaves cards ungraded. */
  cardUpdates: Map<string, { verdict: Card["verdict"]; feedback: string | null }>;
  /** Characters of tutor text since the last grade: a check needs teaching (or repair) above it. */
  textSinceGrade: number;
  lastDeltaAt: number;
  deltaTimer: ReturnType<typeof setTimeout> | null;
  touchedClaims: Map<string, { kind: CardKind | null; good: boolean | null }>;
  messageId: string | null;
  parts: MessagePart[];
}

export interface EngineDeps {
  repo: Repo;
  provider: ProviderAdapter;
  prompts: Prompts;
  sessionsDir: string;
  emit: (event: ServerEvent) => void;
  /** The user's environment; resolves once the login-shell PATH is known. */
  env: () => Promise<Record<string, string | undefined>>;
  settings: () => Settings;
}

const normalize = normalizeStatement;

export class Engine {
  private runtimes = new Map<string, ChatRuntime>();

  constructor(private readonly deps: EngineDeps) {}

  private get repo() {
    return this.deps.repo;
  }

  private rt(chatId: string): ChatRuntime {
    let rt = this.runtimes.get(chatId);
    if (!rt) {
      rt = { running: null, queue: [] };
      this.runtimes.set(chatId, rt);
    }
    return rt;
  }

  jobState(chatId: string): JobState | null {
    return this.runtimes.get(chatId)?.running?.state ?? null;
  }

  queued(chatId: string): number {
    return this.runtimes.get(chatId)?.queue.length ?? 0;
  }

  /**
   * What the Retry/Continue button would run, worked out from the jobs table so
   * it survives restarts: the latest unresolved learning step first, then a
   * failed side question, then (as a backstop) continuing a stuck stage.
   */
  resumable(chatId: string): { kind: "retry" | "continue"; input: JobInput } | null {
    const rt = this.runtimes.get(chatId);
    if (rt?.running || (rt?.queue.length ?? 0) > 0) return null;
    const pending = this.repo.unresolvedInput(chatId);
    if (pending) return { kind: "retry", input: pending as JobInput };
    const chat = this.repo.chat(chatId);
    const stage = chat ? this.stageOf(chat) : null;
    if ((stage === "measure" || stage === "teach") && !this.openCard(chatId)) {
      return { kind: "continue", input: { type: "continue" } };
    }
    return null;
  }

  // ─── Public actions ────────────────────────────────────────────────────

  createGoal(text: string, endDate: string | null = null, noDate = false): string {
    const title = text.length > 80 ? `${text.slice(0, 77)}…` : text;
    const chat = transaction(this.repo.db, () => {
      const created = this.repo.insertChat("goal", title);
      const goal = this.repo.insertGoal(created.id, text);
      // "By when" asked up front; teaching starts (and the line begins) when the plan is confirmed.
      if (endDate) this.repo.updateGoal(goal.id, { endDate });
      else if (noDate) this.repo.setGoalNoDate(goal.id, true);
      this.repo.setChatGoal(created.id, goal.id);
      this.repo.insertMessage(created.id, "user", [{ type: "text", text }]);
      return created;
    });
    this.deps.emit({ type: "chats.changed" });
    this.enqueue(chat.id, { type: "start" });
    return chat.id;
  }

  createFree(): string {
    const chat = this.repo.insertChat("free", "New chat");
    this.deps.emit({ type: "chats.changed" });
    return chat.id;
  }

  /**
   * Practice over the whole graph carries on in today's session if there is one. With `claimIds`, a new session
   * limited to those ideas (a topic, an idea, a finished goal).
   */
  createPractice(opts: { claimIds?: string[]; title?: string } = {}): string {
    // Asked for some ideas (even none, say an empty island): a session limited to them. Otherwise the whole graph.
    const focus = opts.claimIds ? [...new Set(opts.claimIds)].toSorted() : null;
    if (focus) {
      const practicable = this.repo.practicableSet();
      // Refused up front rather than opening an empty session.
      if (!focus.some((id) => practicable.has(id))) {
        throw new Error(focus.length === 1 ? "Nothing to practice here yet: an idea comes to Practice once you've learned it." : "Nothing here to practice yet: ideas come to Practice once you've learned them.");
      }
    }
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    // Today's session on the same ideas (or the whole graph) carries on.
    const today = this.repo.practiceChatSince(midnight.toISOString(), focus);
    if (today) {
      const rt = this.runtimes.get(today.id);
      const busy = rt?.running || (rt?.queue.length ?? 0) > 0;
      // Pick up where it left off: an open problem waits; a failed step waits for Retry; otherwise pose the next one.
      if (!busy && !this.openCard(today.id) && this.resumable(today.id)?.kind !== "retry" && this.practiceClaims(today.id).length > 0) {
        if (this.repo.countCards(today.id, "problem") > 0) this.nextProblem(today.id);
        else this.enqueue(today.id, { type: "next" });
      }
      return today.id;
    }
    const title = focus ? `Practice · ${opts.title ?? (focus.length === 1 ? "one idea" : `${focus.length} ideas`)}` : `Practice · ${new Date().toLocaleDateString()}`;
    const chat = this.repo.insertChat("practice", title, focus);
    this.deps.emit({ type: "chats.changed" });
    if (this.practiceClaims(chat.id).length === 0) {
      this.repo.insertMessage(chat.id, "system", [
        {
          type: "notice",
          tone: "info",
          text: focus
            ? "Nothing here to practice yet. An idea comes to Practice once you've learned it (in a goal) or brought it in from LearnHarness."
            : "Nothing to practice yet. Ideas come here once they're in your knowledge graph: learn one in a goal, or bring your LearnHarness graph.",
        },
      ]);
    } else {
      this.enqueue(chat.id, { type: "next" });
    }
    return chat.id;
  }

  send(chatId: string, text: string): void {
    const chat = this.mustChat(chatId);
    // The message and its queued job are written together, so a quit can't strand one without the other.
    transaction(this.repo.db, () => {
      const message = this.repo.insertMessage(chatId, "user", [{ type: "text", text }]);
      if (chat.kind === "free" && chat.title === "New chat") {
        this.repo.renameChat(chatId, text.length > 60 ? `${text.slice(0, 57)}…` : text);
      }
      const jobId = this.enqueue(chatId, { type: "message", text, messageId: message.id });
      this.repo.setMessageJob(message.id, jobId);
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  answerCard(chatId: string, cardId: string, answer: CardAnswer): void {
    const found = this.repo.findCard(chatId, cardId);
    if (!found) throw new Error("That card no longer exists.");
    const { card } = found;
    const rt = this.runtimes.get(chatId);
    if (rt?.running || (rt?.queue.length ?? 0) > 0) throw new Error("Wait for the tutor to finish, then send your answer.");
    const reopenable = card.kind === "problem" && card.verdict === null;
    if (card.answer !== null && !reopenable) throw new Error("That card was already answered.");
    if (card.answer === null && this.isStaleCard(chatId, card)) {
      throw new Error("That idea was set aside or marked known, so this card is closed.");
    }
    if (answer.reveal && card.kind !== "problem") throw new Error("Only a practice problem has a solution to show.");
    if (card.kind !== "predict" && !answer.dontKnow && !answer.reveal && answer.confidence === null) {
      throw new Error("Pick how sure you are.");
    }
    const goalId = this.repo.chat(chatId)?.goalId ?? null;
    // A written answer is required on a goal's target: a pick alone can't settle it (cards from before this rule).
    if ((card.kind === "check" || card.kind === "probe") && goalId && !answer.dontKnow && !answer.text.trim() && this.isTarget(goalId, card.claimIds[0]!)) {
      throw new Error("Answer this one in your own words.");
    }
    // "I don't know" on a click or a written probe is settled by code at once: nothing to read, so no tutor turn just
    // to grade it.
    if ((card.kind === "measure" || card.kind === "probe") && answer.dontKnow && goalId) {
      const stage = this.repo.goal(goalId)?.stage;
      transaction(this.repo.db, () => {
        this.repo.updateCard(chatId, cardId, (c) => ({ ...c, answer, verdict: "wrong", feedback: null }));
        for (const claimId of card.claimIds) {
          this.repo.insertEvidence({ claimId, type: "checked_wrong", confidence: null, chatId, goalId, cardKind: card.kind, written: null, note: "I don't know", jobId: null });
        }
        if (stage === "measure") {
          if (this.plan(goalId, null).done) this.finishMeasuring(goalId, chatId);
          else this.enqueue(chatId, { type: "next" });
        } else this.enqueue(chatId, { type: "continue" });
      });
      this.deps.emit({ type: "graph.changed" });
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId });
      return;
    }
    // "Show solution" ends the problem as a miss, settled by code: the worked solution shows at once, and the ideas
    // come back for review soon.
    if (card.kind === "problem" && answer.reveal) {
      transaction(this.repo.db, () => {
        this.repo.updateCard(chatId, cardId, (c) => ({ ...c, answer, verdict: "wrong", feedback: null }));
        if (card.answer !== null) this.repo.insertMessage(chatId, "user", [{ type: "text", text: "Show me the solution." }]);
        // A failed step on this problem is moot now that it's settled.
        this.repo.retireFailedJobs(chatId, "practice");
        const now = new Date();
        for (const claimId of card.claimIds) {
          this.repo.insertEvidence({ claimId, type: "missed", confidence: null, chatId, goalId: null, cardKind: "problem", note: "Asked for the solution", jobId: null });
          const current = this.repo.schedule(claimId);
          const next = current ? nextSchedule(current, false, now) : firstSchedule(now);
          this.repo.setSchedule(claimId, next.step, next.dueAt);
        }
      });
      this.deps.emit({ type: "graph.changed" });
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId });
      return;
    }
    transaction(this.repo.db, () => {
      this.repo.updateCard(chatId, cardId, (c) => ({ ...c, answer }));
      if (card.kind === "problem" && card.answer !== null) {
        // Later attempts on a practice problem also go into the transcript.
        const said = answer.dontKnow ? "A hint, please." : answer.choice ?? (answer.text || answer.reasoning);
        this.repo.insertMessage(chatId, "user", [{ type: "text", text: said }]);
      }
      this.enqueue(chatId, { type: "answer", cardId });
    });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /**
   * Measuring ends (nothing left open, the question budget spent, or skipped): the plan is next. If every target was
   * settled in writing along the way, the goal is reached right here.
   */
  private finishMeasuring(goalId: string, chatId: string, text?: string): void {
    const d = deriveGoal(this.repo, goalId, null)!;
    if (goalDone(d.states)) {
      this.repo.updateGoal(goalId, { stage: "done", currentClaimId: null });
      this.repo.insertMessage(chatId, "system", [{ type: "notice", tone: "progress", text: "Goal reached." }]);
      return;
    }
    // Out of questions with ideas still unasked (not merely done on the last click).
    const spent = measurePlan(this.repo, d).asked >= MAX_MEASURE_QUESTIONS && bracket(d.states, d.edges).unresolved.size > 0;
    this.repo.updateGoal(goalId, { stage: "plan" });
    this.repo.insertMessage(chatId, "system", [
      {
        type: "notice",
        tone: "progress",
        text: text ?? (spent ? "That's enough questions. Your plan is ready; anything not asked about is on it to learn." : "Measuring is done. Your plan is ready."),
        action: "show-plan",
      },
    ]);
  }

  /** What "Where you are" asks next (`jobId`: see goalState). */
  private plan(goalId: string, jobId: string | null): MeasurePlan {
    return measurePlan(this.repo, deriveGoal(this.repo, goalId, jobId)!);
  }

  /** The measuring instruction: the one card Lati wants next, or that measuring is complete. */
  private measureNext(goalId: string, jobId: string | null, lines: Map<string, ClaimLine>): string {
    const plan = this.plan(goalId, jobId);
    if (plan.probe) {
      const line = lines.get(plan.probe)!;
      return `Their answers so far show they can likely reach this goal target. Ask its written probe now: one fresh case that needs the idea itself, answered in their own words (ask, kind "probe", claimIds ["${plan.probe}"], no choices, with a modelSolution). Don't name the idea or hint at it.\n${formatClaims([line])}`;
    }
    if (plan.next) {
      return `Ask the next "Where you are" question about this claim alone (ask, kind "measure", claimIds ["${plan.next.claimId}"]):\n${formatClaims([lines.get(plan.next.claimId)!])}`;
    }
    return "Measuring is complete. Don't ask anything, and don't describe what comes next: Lati takes it from here.";
  }

  private isTarget(goalId: string, claimId: string): boolean {
    return this.repo.goalClaims(goalId).some((r) => r.claimId === claimId && r.role === "target");
  }

  /** "New to this": skip the remaining questions; what's unmeasured counts as to learn. */
  skipMeasure(goalId: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal) throw new Error("Goal not found.");
    if (goal.stage !== "measure") throw new Error("This goal isn't asking where you are any more.");
    this.supersede(goal.chatId);
    transaction(this.repo.db, () => {
      const open = this.repo.openCard(goal.chatId);
      if (open?.kind === "measure" || open?.kind === "probe") this.repo.removeCard(goal.chatId, open.id);
      // From the basics: what this measuring placed stops counting, so teaching starts at the bottom.
      this.repo.setGoalMeasureFrom(goal.id, nowIso());
      this.finishMeasuring(goal.id, goal.chatId, "Skipped the questions: your plan starts from the basics. Mark anything you already know.");
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** Before teaching: redraft with a change of scope. The old draft (and what was measured against it) goes. */
  rescope(goalId: string, text: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal) throw new Error("Goal not found.");
    if (goal.stage !== "measure" && goal.stage !== "plan") throw new Error("The scope can change only before teaching starts.");
    this.supersede(goal.chatId);
    transaction(this.repo.db, () => {
      const open = this.repo.openCard(goal.chatId);
      if (open?.kind === "measure" || open?.kind === "probe") this.repo.removeCard(goal.chatId, open.id);
      this.repo.clearGoalDraft(goal.id, goal.chatId);
      this.repo.updateGoal(goal.id, { stage: "draft", currentClaimId: null });
      // The question budget starts over for the new scope.
      this.repo.setGoalMeasureFrom(goal.id, nowIso());
      // Side questions still waiting would run as drafting turns once the goal is back in Draft: they aren't sent
      // (with the usual notice). One being answered now finishes.
      // A failed side question would also come back as a drafting turn through Retry: retired (it stays in the recap).
      this.repo.retireFailedJobs(goal.chatId, null, true);
      const rt = this.rt(goal.chatId);
      const waiting = rt.queue.filter((q) => q.input.type === "message");
      for (const q of waiting) this.repo.updateJob(q.jobId, { status: "cancelled", error: NOT_SENT });
      rt.queue = rt.queue.filter((q) => q.input.type !== "message");
      if (waiting.length > 0) {
        this.repo.insertMessage(goal.chatId, "system", [
          { type: "notice", tone: "info", text: waiting.length === 1 ? "Your waiting message wasn't sent to the tutor. Send it again if you still need it." : `${waiting.length} waiting messages weren't sent to the tutor. Send them again if you still need them.` },
        ]);
      }
      const message = this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Change of scope: ${text}` }]);
      // A fresh tutor session when the redraft starts (a side question finishing first can't hand it the old one).
      const jobId = this.enqueue(goal.chatId, { type: "message", text: `Change of scope: ${text}`, messageId: message.id, fresh: true });
      this.repo.setMessageJob(message.id, jobId);
    });
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /**
   * The learner set aside, or marked known, the claim being taught. Its open
   * card is retired and the next claim starts. If a job is running, its next
   * card on that claim is refused (see toolAsk) and Continue picks up after.
   */
  claimRetired(chatId: string, claimId: string): void {
    const open = this.repo.openCard(chatId);
    const goalId = this.repo.chat(chatId)?.goalId;
    const current = goalId ? this.repo.goal(goalId)?.currentClaimId : null;
    // Marking an idea known or setting it aside can take others off the path too (its premises, or everything
    // if it was the last target): whatever is being taught now must still be on the path.
    const order = goalId ? (() => {
      const { states, edges } = this.goalState(goalId, null);
      return new Set(planOrder(states, edges));
    })() : null;
    const offPath = (ids: readonly string[]) => order !== null && !ids.some((id) => order.has(id));
    // A ladder probe's claim is placed, so it's never on the plan: it stays while it's still the step.
    const retainedLadder = !!goalId && !!current && this.isProbeStep(goalId, current, null);
    let retired = false;
    if (open && (open.kind === "check" || open.kind === "predict" || open.kind === "probe") && (open.claimIds.includes(claimId) || this.isStaleCard(chatId, open))) {
      this.repo.removeCard(chatId, open.id);
      retired = true;
    }
    const currentGone = current !== null && current !== undefined && (current === claimId || (offPath([current]) && !retainedLadder));
    if ((retired || currentGone) && !this.rt(chatId).running) this.enqueue(chatId, { type: "continue" });
  }

  /**
   * A card that can't be answered usefully any more: a Teach card whose claim was set aside or marked known (or left
   * the path), a measuring card after measuring ended, or a card from before clicks only placed ideas (a click on a
   * target or on several claims at once, a choice check on a target).
   */
  private isStaleCard(chatId: string, card: Card): boolean {
    const goalId = this.repo.chat(chatId)?.goalId;
    if (!goalId || card.kind === "problem") return false;
    const goal = this.repo.goal(goalId);
    if (card.answer === null && this.isLegacyCard(goalId, card)) return true;
    if (card.kind === "measure") {
      if (card.answer !== null || card.verdict !== null) return false;
      if (goal?.stage !== "measure") return true;
      // Still the search's question: its claim still open, and no target probe due before it.
      const d = deriveGoal(this.repo, goalId, null)!;
      return measurePlan(this.repo, d).probe !== null || !bracket(d.states, d.edges).unresolved.has(card.claimIds[0]!);
    }
    if (card.kind === "probe" && goal?.stage === "measure") {
      return card.answer === null && this.plan(goalId, null).probe !== card.claimIds[0];
    }
    if (goal && goal.stage !== "teach") return true;
    const parked = this.repo.parkedSet(goalId, null);
    const d = deriveGoal(this.repo, goalId, null)!;
    const known = new Set(card.answer === null ? d.states.filter((s) => s.known).map((s) => s.claimId) : []);
    if (card.claimIds.some((id) => parked.has(id) || known.has(id))) return true;
    // An unanswered card about an idea that has left the path (its dependent known or set aside) is stale too. A
    // probe is valid only while it's the step now (a ladder probe's placed claim isn't on the plan at all).
    if (card.answer !== null) return false;
    if (card.kind === "probe") return !this.isProbeStep(goalId, card.claimIds[0]!, null);
    const onPath = new Set(planOrder(d.states, d.edges));
    return !card.claimIds.some((id) => onPath.has(id));
  }

  /** Cards from before the rules changed that the new rules can't grade: answered by Continue, not by a grade. */
  private isLegacyCard(goalId: string, card: Card): boolean {
    if (card.kind === "measure") return card.claimIds.length !== 1 || card.claimIds.some((id) => this.isTarget(goalId, id));
    if (card.kind === "check") return !!card.choices && card.claimIds.some((id) => this.isTarget(goalId, id));
    return false;
  }

  /** For the renderer: the one card the learner may answer now (server-side rules). */
  openCardId(chatId: string): string | null {
    return this.openCard(chatId)?.id ?? null;
  }

  /** The open card, ignoring stale Teach cards (they can't be answered usefully). */
  private openCard(chatId: string): Card | null {
    const card = this.repo.openCard(chatId);
    return card && !this.isStaleCard(chatId, card) ? card : null;
  }

  nextProblem(chatId: string): void {
    this.repo.insertMessage(chatId, "user", [{ type: "text", text: "Next problem." }]);
    this.deps.emit({ type: "chat.changed", chatId });
    this.enqueue(chatId, { type: "next" });
  }

  startTeaching(goalId: string, endDate: string | null): void {
    const goal = this.repo.goal(goalId);
    if (!goal) throw new Error("Goal not found.");
    if (goal.stage !== "plan") throw new Error("This goal isn't at the plan step.");
    // The plan should be settled before its line starts. (Turns in other chats are fine: their writes are
    // stamped when they commit, so they land after the start, as scope or progress.)
    const rt = this.runtimes.get(goal.chatId);
    if (rt?.running || (rt?.queue.length ?? 0) > 0) throw new Error("Wait for the tutor to finish, then start.");
    // The exact start time, so the line's starting count is what was left at that moment.
    this.repo.updateGoal(goalId, { stage: "teach", startDate: nowIso(), endDate });
    this.repo.insertMessage(goal.chatId, "system", [{ type: "notice", tone: "progress", text: "Plan confirmed. Teaching starts." }]);
    this.deps.emit({ type: "chats.changed" });
    this.enqueue(goal.chatId, { type: "continue" });
  }

  /**
   * The learner moved on (skipped measuring, changed the scope): stop the step in flight and drop waiting steps
   * without a "Stopped" notice or a Retry. Waiting side questions stay queued; they still get answered.
   */
  private supersede(chatId: string): void {
    const rt = this.rt(chatId);
    const keep = rt.queue.filter((q) => q.input.type === "message");
    for (const q of rt.queue) if (q.input.type !== "message") this.repo.updateJob(q.jobId, { status: "cancelled", error: NOT_SENT });
    rt.queue = keep;
    // A side question being answered isn't part of the step the learner moved on from: let it finish.
    if (rt.running && rt.running.state.kind !== "chat") {
      rt.running.superseded = true;
      // Marked now, so a quit before the step unwinds still doesn't bring it back as a Retry.
      this.repo.updateJob(rt.running.jobId, { error: "retired" });
      rt.running.abort.abort();
    }
    // A failed learning step of the stage being left is no longer something to retry (side questions keep theirs).
    this.repo.retireFailedJobs(chatId);
  }

  cancel(chatId: string): void {
    const rt = this.rt(chatId);
    const dropped = rt.queue.filter((q) => q.input.type === "message").length;
    // Dropped before they ran: never retried, never recapped to the tutor.
    for (const q of rt.queue) this.repo.updateJob(q.jobId, { status: "cancelled", error: NOT_SENT });
    rt.queue = [];
    rt.running?.abort.abort();
    if (dropped > 0 && this.repo.chat(chatId)) {
      this.notice(chatId, "info", dropped === 1 ? "Your waiting message wasn't sent to the tutor. Send it again if you still need it." : `${dropped} waiting messages weren't sent to the tutor. Send them again if you still need them.`);
    }
  }

  /**
   * The chat was deleted (its jobs went with it): drop its waiting jobs and stop the running one, quietly (no
   * "wasn't sent" notice). The running job's own cleanup forgets the chat once it unwinds.
   */
  forget(chatId: string): void {
    const rt = this.runtimes.get(chatId);
    if (!rt) return;
    rt.queue = [];
    if (rt.running) rt.running.abort.abort();
    else this.runtimes.delete(chatId);
  }

  private shuttingDown = false;

  /** If a quit was called off after shutdown(), start draining again. */
  resume(): void {
    if (!this.shuttingDown) return;
    this.shuttingDown = false;
    for (const [chatId, rt] of this.runtimes) if (!rt.running && rt.queue.length > 0) void this.drain(chatId);
  }

  anyRunning(): boolean {
    return [...this.runtimes.values()].some((rt) => rt.running);
  }

  /**
   * On quit: stop running turns (closing the Claude Code processes) and record
   * them as stopped. Queued inputs stay queued; the next launch runs them.
   */
  async shutdown(timeoutMs = 2000): Promise<void> {
    this.shuttingDown = true;
    for (const rt of this.runtimes.values()) rt.running?.abort.abort();
    const deadline = Date.now() + timeoutMs;
    while (this.anyRunning() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  }

  retry(chatId: string): void {
    const next = this.resumable(chatId);
    if (next) this.enqueue(chatId, next.input);
  }

  /**
   * At startup: jobs a crash interrupted are discarded (the user can retry them
   * with one click); inputs that were still waiting in a queue run in order.
   */
  recover(): void {
    this.reopenClickClosedGoals();
    for (const { jobId, chatId, retired } of this.repo.discardInterruptedJobs()) {
      if (!this.repo.chat(chatId)) continue;
      this.stripJobCards(chatId, jobId);
      this.repo.setProviderSession(chatId, null);
      // A step the learner had already moved on from (skipped, rescoped) goes quietly.
      if (retired) continue;
      this.repo.insertMessage(chatId, "system", [
        { type: "notice", tone: "warning", text: "Lati closed during the last step, so it was undone. Retry to run it again." },
      ]);
    }
    for (const { jobId, chatId, input } of this.repo.queuedJobs()) {
      if (!this.repo.chat(chatId)) continue;
      this.rt(chatId).queue.push({ input: input as JobInput, jobId });
    }
    for (const [chatId, rt] of this.runtimes) if (!rt.running && rt.queue.length > 0) void this.drain(chatId);
  }

  /**
   * Goals finished before clicks stopped counting as known, whose targets were never reached in writing (or by "I know
   * this") at the time: they go back to "Where you are", from scratch. Goals finished properly stay done, even if
   * Practice later shows something slipping. Idempotent: a reopened goal isn't done.
   */
  private reopenClickClosedGoals(): void {
    for (const goalId of this.repo.goalIds()) {
      const goal = this.repo.goal(goalId);
      if (!goal || goal.stage !== "done" || !this.repo.chat(goal.chatId)) continue;
      const at = this.repo.goalReachedAt(goal.chatId) ?? goal.updatedAt;
      const targets = this.repo.goalClaims(goalId).filter((r) => r.role === "target").map((r) => r.claimId);
      if (targets.length === 0) continue;
      const parked = this.repo.parkedSet(goalId, null, at);
      // As things stood when it was reached (an "I know this" undone later still counted then).
      const history = this.repo.evidenceHistory(targets).filter((e) => e.createdAt <= at && !(e.revokedAt && e.revokedAt <= at));
      // Closed on clicks alone: a target not known once clicks are ignored. A goal closed by a choice check after
      // teaching (the normal loop then) stays done.
      const reached = (id: string) => parked.has(id) || isKnown(history.filter((e) => e.claimId === id));
      if (targets.every(reached)) continue;
      // Reopened quietly: the learner picks it up (Continue) when they come back to it, not every reopened goal at once.
      transaction(this.repo.db, () => {
        this.repo.updateGoal(goalId, { stage: "measure", startDate: null, currentClaimId: null });
        this.repo.setGoalMeasureFrom(goalId, nowIso());
        this.repo.setProviderSession(goal.chatId, null);
        this.repo.insertMessage(goal.chatId, "system", [
          { type: "notice", tone: "info", text: "This goal was closed on quick answers alone, so it's open again. Continue to find where you are." },
        ]);
      });
    }
  }

  // ─── Queue ─────────────────────────────────────────────────────────────

  private enqueue(chatId: string, input: JobInput): string {
    const rt = this.rt(chatId);
    const chat = this.repo.chat(chatId);
    const kind = (chat && this.jobKindFor(chat, input)) ?? "chat";
    const jobId = this.repo.insertJob(chatId, kind, {}, input, "queued");
    rt.queue.push({ input, jobId });
    this.deps.emit({ type: "chat.changed", chatId });
    // Start on the next tick, outside any transaction the caller holds.
    if (!rt.running) setTimeout(() => void this.drain(chatId), 0);
    return jobId;
  }

  private async drain(chatId: string): Promise<void> {
    // Deleted before its turn came: nothing to run, and nothing to bring back.
    const rt = this.runtimes.get(chatId);
    if (!rt) return;
    while (!rt.running && rt.queue.length > 0 && !this.shuttingDown) {
      const { input, jobId } = rt.queue.shift()!;
      try {
        await this.runJob(chatId, input, jobId);
      } catch (error) {
        console.error("[lati] job crashed", error);
      }
    }
  }

  // ─── Choosing and running a job ────────────────────────────────────────

  private mustChat(chatId: string): Chat {
    const chat = this.repo.chat(chatId);
    if (!chat) throw new Error("Chat not found.");
    return chat;
  }

  private stageOf(chat: Chat): Stage | null {
    return chat.goalId ? (this.repo.goal(chat.goalId)?.stage ?? null) : null;
  }

  private jobKindFor(chat: Chat, input: JobInput): JobKind | null {
    if (chat.kind === "free") return input.type === "message" ? "chat" : null;
    if (chat.kind === "practice") {
      if (input.type === "message") return "chat";
      return "practice";
    }
    const stage = this.stageOf(chat);
    switch (stage) {
      case "draft":
        return input.type === "start" || input.type === "message" || input.type === "continue" ? "draft" : null;
      case "measure":
        return input.type === "message" ? "chat" : "measure";
      case "teach":
        return input.type === "message" ? "chat" : "teach";
      case "plan":
      case "done":
        return input.type === "message" ? "chat" : null;
      default:
        return null;
    }
  }

  private async runJob(chatId: string, input: JobInput, jobId: string): Promise<void> {
    const chat = this.repo.chat(chatId);
    if (!chat) return;
    // Nothing to run for this input (any more): close its queued row quietly.
    const skip = () => this.repo.updateJob(jobId, { status: "done" });
    const kind = this.jobKindFor(chat, input);
    if (!kind) return skip();

    let answered: Card | null = null;
    if (input.type === "answer") {
      answered = this.repo.findCard(chatId, input.cardId)?.card ?? null;
      if (!answered?.answer) return skip();
      // An answer to a card from before the rules changed (say, a click on a target) can't be graded now: it's set
      // aside and the step carries on under the new rules.
      if (chat.goalId && answered.verdict === null && this.isLegacyCard(chat.goalId, answered)) {
        this.repo.removeCard(chatId, answered.id);
        skip();
        this.enqueue(chatId, { type: "continue" });
        return;
      }
    }
    // A stale Teach card left open (its claim was set aside or marked known) is retired.
    const stale = this.repo.openCard(chatId);
    if (stale && this.isStaleCard(chatId, stale)) this.repo.removeCard(chatId, stale.id);
    if (!answered && this.finishIfNoWork(chat, kind)) return skip();

    if (input.type === "message" && input.fresh) this.repo.setProviderSession(chatId, null);
    const promptIds = this.promptIdsFor(chat, kind);
    const systemPrompt = promptIds.map((id) => this.deps.prompts.body(id)).join("\n\n---\n\n");
    const versions = Object.fromEntries(promptIds.map((id) => [id, this.deps.prompts.version(id)]));
    this.repo.startJob(jobId, kind, versions);
    const rt = this.rt(chatId);
    const abort = new AbortController();
    rt.running = { jobId, abort, state: { id: jobId, chatId, kind, status: "running", activity: "Thinking", error: null } };
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });

    const ctx: JobCtx = {
      jobId,
      chat,
      goalId: chat.goalId,
      kind,
      answered,
      called: new Set(),
      askedCard: false,
      askedKind: null,
      continueAfter: false,
      measureComplete: false,
      goalReached: false,
      requirePropose: false,
      draftSubmitted: false,
      currentClaimId: null,
      stepKind: "teach",
      cardUpdates: new Map(),
      textSinceGrade: 0,
      lastDeltaAt: 0,
      deltaTimer: null,
      touchedClaims: new Map(),
      messageId: null,
      parts: [],
    };

    if (kind === "teach" && chat.goalId) {
      const step = this.currentTeachStep(chat.goalId, answered);
      ctx.currentClaimId = step?.claimId ?? null;
      ctx.stepKind = step?.kind ?? "teach";
    }

    let failure: { class: FailureClass; message: string } | null = null;
    try {
      let prompt = this.jobText(ctx, input);
      for (let turn = 1; turn <= MAX_TURNS_PER_JOB; turn++) {
        this.repo.updateJob(jobId, { turns: turn });
        failure = await this.runTurn(ctx, systemPrompt, prompt, abort.signal);
        if (failure || abort.signal.aborted) break;
        const missing = this.missingTools(ctx);
        if (missing.length === 0) break;
        if (turn === MAX_TURNS_PER_JOB) {
          failure = {
            class: "validation_error",
            message: `The tutor didn't finish this step (it never called ${missing.join(", ")}). Retry, or rephrase in chat.`,
          };
          break;
        }
        prompt = missingToolFollowUp(missing.join(" and "));
      }
    } catch (error) {
      failure = { class: "unknown", message: error instanceof Error ? error.message : String(error) };
    }

    const running = rt.running;
    rt.running = null;
    if (!this.repo.chat(chatId)) {
      // The chat was deleted while this ran. Its tutor may have written to its folder while stopping.
      this.repo.discardJob(jobId, "cancelled", null);
      this.runtimes.delete(chatId);
      try {
        rmSync(path.join(this.deps.sessionsDir, chatId), { recursive: true, force: true });
      } catch (error) {
        console.warn("[lati] couldn't remove a deleted chat's folder", error);
      }
      return;
    }
    const discard = (status: "cancelled" | "failed", message: string | null, notice: MessagePart) => {
      this.repo.discardJob(jobId, status, message);
      // Cards from a discarded job point at writes that no longer exist; the
      // provider session also remembers them, so the next job starts fresh.
      this.stripJobCards(chatId, jobId);
      this.repo.setProviderSession(chatId, null);
      this.repo.insertMessage(chatId, "system", [notice]);
    };
    // Stop/quit wins over any error the CLI sent while shutting down (watchdogs abort a separate controller).
    if (abort.signal.aborted && running?.superseded) {
      this.repo.discardJob(jobId, "cancelled", "retired");
      // The learner moved on: what this step half-wrote goes too, cards and text alike.
      for (const m of this.repo.messagesForJob(chatId, jobId)) this.repo.deleteMessage(m.id);
      this.repo.setProviderSession(chatId, null);
    } else if (abort.signal.aborted) {
      discard("cancelled", null, {
        type: "notice",
        tone: "info",
        text: this.shuttingDown ? "Stopped when Lati quit. Retry to run this step again." : "Stopped. Retry to run this step again.",
      });
    } else if (failure) {
      discard("failed", failure.message, { type: "notice", tone: "warning", text: failure.message });
    } else {
      try {
        this.repo.commitJob(
          jobId,
          () => this.afterCommit(ctx),
          () => this.checkBeforeCommit(ctx),
        );
        if (ctx.continueAfter) this.enqueue(chatId, { type: "continue" });
      } catch (error) {
        const message = error instanceof Error ? error.message : `Couldn't save this step: ${String(error)}`;
        discard("failed", message, { type: "notice", tone: "warning", text: message });
      }
    }
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /**
   * Code owns the "done" rules: when a stage has nothing left to do, move on
   * without asking the agent for a job it can't complete.
   */
  private finishIfNoWork(chat: Chat, kind: JobKind): boolean {
    if (!chat.goalId || (kind !== "measure" && kind !== "teach")) return false;
    const { states, edges } = this.goalState(chat.goalId, null);
    if (kind === "measure" && this.plan(chat.goalId, null).done) {
      this.finishMeasuring(chat.goalId, chat.id);
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId: chat.id });
      return true;
    }
    if (kind === "teach" && planOrder(states, edges).length === 0) {
      this.repo.updateGoal(chat.goalId, { stage: "done", currentClaimId: null });
      const aside = setAsideCount(states, edges);
      this.notice(chat.id, "progress", aside > 0 ? `Goal reached, with ${aside} still to crack.` : "Goal reached: you already hold everything it needs.");
      return true;
    }
    return false;
  }

  private notice(chatId: string, tone: "info" | "progress" | "warning", text: string, action?: "show-plan"): void {
    this.repo.insertMessage(chatId, "system", [{ type: "notice", tone, text, ...(action ? { action } : {}) }]);
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /** Removes cards a discarded job created (its text stays readable). */
  private stripJobCards(chatId: string, jobId: string): void {
    for (const m of this.repo.messagesForJob(chatId, jobId)) {
      const parts = m.parts.filter((p) => p.type !== "card");
      if (parts.length === m.parts.length) continue;
      if (parts.length === 0) this.repo.deleteMessage(m.id);
      else this.repo.updateMessageParts(m.id, parts);
    }
  }

  private promptIdsFor(chat: Chat, kind: JobKind): PromptId[] {
    if (chat.kind === "free") return ["core"];
    if (chat.kind === "practice") return ["core", "practice"];
    const stage = this.stageOf(chat);
    if (kind === "chat") {
      if (stage === "draft" || stage === "measure" || stage === "teach") return ["core", stage];
      return ["core"];
    }
    // Drafting ends by asking the first "Where you are" question, so it follows Measure's rules too.
    if (kind === "draft") return ["core", "draft", "measure"];
    return ["core", kind as PromptId];
  }

  private missingTools(ctx: JobCtx): string[] {
    const missing: string[] = [];
    const answeredNeedsGrade = ctx.answered && ctx.answered.kind !== "predict" && ctx.kind !== "practice";
    if (answeredNeedsGrade && !ctx.called.has("grade")) missing.push("grade");
    switch (ctx.kind) {
      case "draft": {
        // Asking the first measure question in the same turn saves a turn, but isn't required: without it, Measure
        // picks up after the commit (a follow-up could fail the job and lose a good draft).
        if (ctx.draftSubmitted) break;
        // A clarifying question in plain text is allowed instead of the tree.
        const lastText = ctx.parts.toReversed().find((p) => p.type === "text");
        if (!(lastText?.type === "text" && lastText.text.trim().endsWith("?"))) missing.push("add_draft_tree");
        break;
      }
      case "measure":
        if (!ctx.measureComplete && !ctx.askedCard) missing.push("ask");
        break;
      case "teach":
        if (ctx.requirePropose && !ctx.called.has("propose_premise")) missing.push("propose_premise");
        // After a prediction the turn ends on a check, unless the step moved on (its claim was retired meanwhile).
        if (ctx.answered?.kind === "predict" && ctx.askedCard && ctx.askedKind !== "check" && !ctx.goalReached && ctx.currentClaimId === ctx.answered.claimIds[0]) {
          missing.push("ask (a check)");
        }
        if (!ctx.goalReached && !ctx.askedCard) missing.push("ask");
        break;
      case "practice":
        if (!ctx.answered && !ctx.askedCard) missing.push("ask");
        break;
      case "chat":
        break;
    }
    return missing;
  }

  // ─── One provider turn ─────────────────────────────────────────────────

  private async runTurn(ctx: JobCtx, systemPrompt: string, prompt: string, signal: AbortSignal): Promise<{ class: FailureClass; message: string } | null> {
    const chatId = ctx.chat.id;
    const cwd = path.join(this.deps.sessionsDir, chatId);
    mkdirSync(cwd, { recursive: true });
    const tools = this.toolsFor(ctx);
    const turnAbort = new AbortController();
    const onParentAbort = () => turnAbort.abort();
    signal.addEventListener("abort", onParentAbort, { once: true });

    let streaming = "";
    let lastEventAt = Date.now();
    let retryingSince: number | null = null;
    let stalled = false;
    let overBudget = false;
    let overTime = false;
    const startedAt = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - startedAt > TURN_LIMIT_MS) {
        overTime = true;
        turnAbort.abort();
      }
      if (Date.now() - lastEventAt > STALL_MS) {
        stalled = true;
        turnAbort.abort();
      }
      if (retryingSince !== null && Date.now() - retryingSince > RETRY_BUDGET_MS) {
        overBudget = true;
        turnAbort.abort();
      }
    }, 5_000);

    const env = await this.deps.env();
    const run = async (resume: string | null, text: string): Promise<{ class: FailureClass; message: string; sessionLost?: boolean } | null> => {
      for await (const event of this.deps.provider.runTurn({
        cwd,
        resumeSessionId: resume,
        systemPrompt,
        prompt: text,
        model: this.deps.settings().tutorModel,
        tools,
        signal: turnAbort.signal,
        env,
      })) {
        lastEventAt = Date.now();
        const result = this.onProviderEvent(ctx, event, {
          getStreaming: () => streaming,
          setStreaming: (s) => (streaming = s),
          setRetrying: (on) => (retryingSince = on ? (retryingSince ?? Date.now()) : null),
        });
        if (result) return result;
      }
      return null;
    };

    try {
      const session = this.repo.providerSession(chatId);
      // A fresh session (first turn, lost session, or after a discarded job) gets a recap of the chat.
      let failure = await run(session, session ? prompt : this.withRecap(ctx, prompt));
      if (failure?.sessionLost && !signal.aborted && !turnAbort.signal.aborted) {
        this.repo.setProviderSession(chatId, null);
        failure = await run(null, this.withRecap(ctx, prompt));
      }
      if (overTime) return { class: "stalled", message: "This step ran for 20 minutes without finishing, so it was stopped. Retry it." };
      if (stalled) return { class: "stalled", message: "The tutor stopped responding for 3 minutes. Retry, or check Claude Code." };
      if (overBudget) return { class: "provider_error", message: "Claude kept retrying for 10 minutes, so this step was stopped. Retry later." };
      if (failure) return { class: failure.class, message: failure.message };
      return null;
    } finally {
      clearInterval(watchdog);
      if (ctx.deltaTimer) clearTimeout(ctx.deltaTimer);
      ctx.deltaTimer = null;
      signal.removeEventListener("abort", onParentAbort);
      const superseded = this.runtimes.get(chatId)?.running?.superseded === true;
      if (streaming.trim() && !ctx.askedCard && !superseded && this.repo.chat(chatId)) this.appendPart(ctx, { type: "text", text: streaming });
    }
  }

  private onProviderEvent(
    ctx: JobCtx,
    event: ProviderEvent,
    s: { getStreaming: () => string; setStreaming: (v: string) => void; setRetrying: (on: boolean) => void },
  ): { class: FailureClass; message: string; sessionLost?: boolean } | null {
    const chatId = ctx.chat.id;
    switch (event.type) {
      case "session":
        this.repo.setProviderSession(chatId, event.sessionId);
        return null;
      case "text-delta": {
        s.setRetrying(false);
        // A card is the last thing in a turn; text after it is dropped.
        if (ctx.askedCard) return null;
        const next = s.getStreaming() + event.text;
        s.setStreaming(next);
        const messageId = this.ensureMessage(ctx);
        this.setActivity(chatId, null);
        // At most ~20 updates a second (the renderer re-renders markdown and math on each),
        // with a trailing send so the end of the text never waits for the next block.
        const send = () => {
          ctx.lastDeltaAt = Date.now();
          ctx.deltaTimer = null;
          if (!ctx.askedCard) this.deps.emit({ type: "chat.delta", chatId, messageId, partIndex: ctx.parts.length, text: s.getStreaming() });
        };
        if (Date.now() - ctx.lastDeltaAt >= 50) send();
        else ctx.deltaTimer ??= setTimeout(send, 50);
        return null;
      }
      case "text":
        s.setStreaming("");
        // The block is complete: drop any pending streaming update so the activity line can show again.
        if (ctx.deltaTimer) clearTimeout(ctx.deltaTimer);
        ctx.deltaTimer = null;
        ctx.lastDeltaAt = 0;
        if (!ctx.askedCard) this.appendPart(ctx, { type: "text", text: event.text });
        return null;
      case "tool-call":
      case "heartbeat":
        return null;
      case "activity":
        this.setActivity(chatId, event.label);
        return null;
      case "retry":
        s.setRetrying(true);
        this.setActivity(chatId, event.message);
        return null;
      case "done":
        s.setRetrying(false);
        return null;
      case "error":
        return { class: event.failure, message: event.message, ...(event.sessionLost ? { sessionLost: true } : {}) };
    }
  }

  private setActivity(chatId: string, label: string | null): void {
    const running = this.runtimes.get(chatId)?.running;
    if (!running || running.state.activity === label) return;
    running.state = { ...running.state, activity: label };
    this.deps.emit({ type: "chat.changed", chatId });
  }

  private ensureMessage(ctx: JobCtx): string {
    if (!ctx.messageId) {
      ctx.messageId = this.repo.insertMessage(ctx.chat.id, "tutor", [], ctx.jobId).id;
    }
    return ctx.messageId;
  }

  private appendPart(ctx: JobCtx, part: MessagePart): void {
    const id = this.ensureMessage(ctx);
    ctx.parts.push(part);
    if (part.type === "text") ctx.textSinceGrade += part.text.trim().length;
    this.repo.updateMessageParts(id, ctx.parts);
    this.deps.emit({ type: "chat.changed", chatId: ctx.chat.id });
  }

  private withRecap(ctx: JobCtx, prompt: string): string {
    const dropped = this.repo.droppedMessageIds(ctx.chat.id);
    const history = this.repo.messages(ctx.chat.id).filter((m) => m.id !== ctx.messageId && !dropped.has(m.id));
    if (!history.some((m) => m.role === "tutor")) return prompt;
    return `${this.recap(history)}\n\n${prompt}`;
  }

  private recap(messages: Message[]): string {
    const lines: string[] = [];
    for (const m of messages.slice(-30)) {
      for (const p of m.parts) {
        if (p.type === "text") lines.push(`${m.role}: ${p.text.slice(0, 1500)}`);
        if (p.type === "card") lines.push(`tutor card (${p.card.kind}): ${p.card.question.slice(0, 500)}${p.card.answer ? ` — learner: ${p.card.answer.text || p.card.answer.choice || "(no text)"}` : ""}`);
      }
    }
    return `<recap>\nThis continues an earlier conversation. Steps that failed were undone, so trust the job below over anything here. So far:\n${lines.join("\n")}\n</recap>`;
  }

  // ─── Job text ──────────────────────────────────────────────────────────

  /** `jobId`: undefined = everything; null = committed only; string = committed plus that job's writes. */
  private goalState(goalId: string, jobId?: string | null): { states: GoalClaimState[]; lines: Map<string, ClaimLine>; edges: { premiseId: string; claimId: string }[]; d: DerivedGoal } {
    const d = deriveGoal(this.repo, goalId, jobId)!;
    const claims = this.repo.claims(d.ids);
    const byId = new Map(d.states.map((s) => [s.claimId, s]));
    const b = bracket(d.states, d.edges);
    const tag = (id: string): string | undefined => {
      const s = byId.get(id)!;
      if (s.known || s.parked) return undefined;
      if (s.placed) return "placed: rely on it, don't teach it";
      if (b.covered.has(id)) return "under a placed idea";
      if (s.missed) return "missed";
      if (b.above.has(id)) return "past their edge";
      if (s.target) return undefined;
      return d.goal.stage === "measure" ? undefined : "not asked";
    };
    const lines = new Map<string, ClaimLine>(
      claims.map((c) => {
        const s = byId.get(c.id)!;
        return [
          c.id,
          {
            id: c.id,
            name: c.name,
            statement: c.statement,
            status: s.known ? "known" : s.parked ? "parked" : "unknown",
            target: s.target,
            tag: tag(c.id),
            premiseIds: d.edges.filter((e) => e.claimId === c.id).map((e) => e.premiseId),
          },
        ];
      }),
    );
    return { states: d.states, lines, edges: d.edges, d };
  }

  /**
   * The next Teach step, worked out from evidence alone (so a retry or a restart lands on the same one). Within the
   * first unsettled target's branch:
   * 1. a proposed premise hands back to the claim it was proposed for;
   * 2. a claim whose rechecks are used up first gets its placed direct parts probed in writing (the learner only
   *    clicked through them), before a new premise is proposed;
   * 3. otherwise the first claim in plan order (premises first): probed in writing if it was never asked about and
   *    its target's written probe in Measure showed competence, else taught.
   */
  private nextTeachStep(goalId: string, jobId: string | null, after: string | null): { kind: "probe" | "teach"; claimId: string } | null {
    const { states, edges, d } = this.goalState(goalId, jobId);
    const order = planOrder(states, edges);
    const byId = new Map(states.map((s) => [s.claimId, s]));
    const active = d.targets.find((t) => !byId.get(t)!.known && !byId.get(t)!.parked);
    const branch = active ? this.branch(d, active) : new Set<string>();
    const inBranch = order.filter((id) => branch.has(id));
    const branchOrder = inBranch.length > 0 ? inBranch : order;
    if (after) {
      const proposedFor = this.repo.goalClaims(goalId).find((r) => r.claimId === after)?.proposedFor;
      if (proposedFor && order.includes(proposedFor)) return { kind: "teach", claimId: proposedFor };
    }
    const first = branchOrder[0];
    if (!first) return null;
    const ladder = this.ladderProbes(goalId, first, d);
    if (ladder.length > 0) return { kind: "probe", claimId: ladder[0]! };
    return { kind: this.probesFirst(first, active ?? null, d) ? "probe" : "teach", claimId: first };
  }

  /**
   * The ladder: `claimId` has used up its rechecks, so the parts directly under it that the learner only clicked
   * through (still placed) get a written probe, before any missing premise is proposed. Highest first (nearest the
   * target), then in draft order.
   */
  private ladderProbes(goalId: string, claimId: string, d: DerivedGoal): string[] {
    if (!this.rechecksUsed(goalId, claimId, d)) return [];
    const placed = new Set(d.states.filter((s) => s.placed).map((s) => s.claimId));
    const rows = this.repo.goalClaims(goalId);
    const rank = new Map(rows.map((r, i) => [r.claimId, r.depth * rows.length + i]));
    return d.edges
      .filter((e) => e.claimId === claimId && placed.has(e.premiseId))
      .map((e) => e.premiseId)
      .toSorted((a, b) => rank.get(a)! - rank.get(b)!);
  }

  /** A Teach probe is valid only while it's the step right now (worked out afresh, as for a new job). */
  private isProbeStep(goalId: string, claimId: string, jobId: string | null): boolean {
    const step = this.nextTeachStep(goalId, jobId, null);
    return step?.kind === "probe" && step.claimId === claimId;
  }

  /** The claim's rechecks are used up: Lati would ask for a missing premise next. */
  private rechecksUsed(goalId: string, claimId: string, d: DerivedGoal): boolean {
    const latest = d.evidence.get(claimId)?.at(-1);
    return this.repo.checkAttempts(goalId, claimId) > MAX_RECHECKS && !!latest && latest.cardKind === "check" && !isKnown([latest]);
  }

  /**
   * An idea Measure never reached opens with a written probe, but only for a learner who showed competence: its
   * target's written probe was asked in Measure, and it was already untested when teaching started (an idea that only
   * came into reach as teaching went on is taught). Beginners and anyone who skipped never get a cold question.
   */
  private probesFirst(claimId: string, active: string | null, d: DerivedGoal): boolean {
    const s = d.states.find((x) => x.claimId === claimId);
    if (!s || s.target || s.known || (d.evidence.get(claimId)?.length ?? 0) > 0 || !d.goal.startDate) return false;
    // The branch being worked on must be the one whose probe showed competence.
    if (!active || !this.branch(d, active).has(claimId)) return false;
    // Both as things stood when teaching started: a target checked in Teach since shows nothing, and an idea added
    // since (a proposed premise) wasn't untested then.
    const atStart = deriveGoal(this.repo, d.goal.id, null, teachingStart(this.repo, d.goal));
    // Untested then within this branch too: an idea that was only another target's question isn't vouched for.
    return !!atStart && atStart.probed.has(active) && this.branch(atStart, active).has(claimId) && bracket(atStart.states, atStart.edges).unresolved.has(claimId);
  }

  /**
   * What `targetId` still needs: the claims under it, stopping at known, set-aside and placed ones (what's under a
   * placed claim belongs to another target's branch, if any).
   */
  private branch(d: DerivedGoal, targetId: string): Set<string> {
    const byId = new Map(d.states.map((s) => [s.claimId, s]));
    const out = new Set<string>();
    const stack = [targetId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (out.has(id)) continue;
      out.add(id);
      const s = byId.get(id);
      if (id !== targetId && (!s || s.known || s.parked || s.placed)) continue;
      for (const e of d.edges) if (e.claimId === id) stack.push(e.premiseId);
    }
    return out;
  }

  /**
   * At the start of a Teach job: an answer being handled, or an open card, keeps its claim and kind; otherwise the
   * next step is worked out afresh.
   */
  private currentTeachStep(goalId: string, answered: Card | null): { kind: "probe" | "teach"; claimId: string } | null {
    const pinned = answered ?? this.openCard(this.repo.goal(goalId)!.chatId);
    if (pinned && (pinned.kind === "probe" || pinned.kind === "check" || pinned.kind === "predict")) {
      return { kind: pinned.kind === "probe" ? "probe" : "teach", claimId: pinned.claimIds[0]! };
    }
    return this.nextTeachStep(goalId, null, this.repo.goal(goalId)?.currentClaimId ?? null);
  }

  /**
   * Due claims, topped up with ideas from the graph not practiced yet (or the soonest due when there are none),
   * plus this session's misses so they can be retested. Practice needs a graph, not a goal.
   */
  private practiceClaims(chatId?: string): string[] {
    const { review, retest, fresh } = this.practicePools(chatId);
    return [...review, ...retest, ...fresh];
  }

  /**
   * The claims in three pools: reviews (due, or the soonest scheduled when nothing is), this session's misses to
   * retest, and ideas from the graph not practiced yet. `due` says whether any review is actually due.
   */
  private practicePools(chatId?: string): { review: string[]; retest: string[]; fresh: string[]; due: boolean } {
    // A session limited to some ideas (a topic, an idea, a goal) draws only on those.
    const focus = chatId ? this.repo.chat(chatId)?.focus : null;
    const within = focus ? new Set(focus) : null;
    const pick = (all: (limit: number) => string[], limit: number) => (within ? all(Number.MAX_SAFE_INTEGER).filter((id) => within.has(id)).slice(0, limit) : all(limit));
    const due = pick((n) => this.repo.dueClaims(nowIso(), n), 8);
    const fresh = due.length < 8 ? pick((n) => this.repo.unpracticedClaims(n), 8 - due.length) : [];
    const base = due.length + fresh.length > 0 ? due : pick((n) => this.repo.scheduledClaims(n), 8);
    const missed = chatId ? this.repo.missedInChat(chatId) : [];
    const retest = [...new Set(missed)];
    const review = base.filter((id) => !retest.includes(id));
    return { review, retest, fresh: fresh.filter((id) => !review.includes(id) && !retest.includes(id)), due: due.length > 0 };
  }

  private toAnswered(card: Card | null): AnsweredCard | null {
    if (!card?.answer) return null;
    return { id: card.id, kind: card.kind, question: card.question, choices: card.choices, answer: card.answer, answerKey: card.modelSolution };
  }

  private jobText(ctx: JobCtx, input: JobInput): string {
    const chat = ctx.chat;
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    const answered = this.toAnswered(ctx.answered);
    switch (ctx.kind) {
      case "draft":
        return draftJob({ goal: goal!.title, learnerMessage: input.type === "message" ? input.text : null });
      case "measure": {
        const { lines } = this.goalState(goal!.id, null);
        const skippedLast = input.type === "next";
        return measureJob({ goal: goal!.title, claims: [...lines.values()], answered, skippedLast, next: answered ? "" : this.measureNext(goal!.id, null, lines) });
      }
      case "teach": {
        const { lines } = this.goalState(goal!.id, null);
        const currentId = ctx.currentClaimId;
        if (!currentId) return teachJob({ goal: goal!.title, current: [...lines.values()][0]!, premises: [], attempt: 1, answered, note: "Every claim is known or parked. Wrap up briefly." });
        const current = lines.get(currentId)!;
        const premises = (current.premiseIds ?? []).map((id) => lines.get(id)!).filter(Boolean);
        const attempt = this.repo.checkAttempts(goal!.id, currentId) + 1;
        return teachJob({ goal: goal!.title, current, premises, attempt, answered, note: null, mode: ctx.stepKind });
      }
      case "practice": {
        const pools = this.practicePools(chat.id);
        const ids = [...pools.review, ...pools.retest, ...pools.fresh];
        const status = this.repo.status(ids, null, ctx.jobId);
        const byId = new Map(this.repo.claims(ids).map((c) => [c.id, { id: c.id, name: c.name, statement: c.statement, status: status.get(c.id) ?? "unknown" }]));
        const lines = (list: string[]) => list.flatMap((id) => byId.get(id) ?? []);
        return practiceJob({ review: lines(pools.review), due: pools.due, retest: lines(pools.retest), fresh: lines(pools.fresh), answered, next: input.type === "next" });
      }
      case "chat": {
        const open = this.openCard(chat.id);
        const stage = chat.kind === "goal" ? (goal?.stage ?? "draft") : chat.kind;
        return chatJob({ stage, message: input.type === "message" ? input.text : "", openCard: open?.question ?? null });
      }
    }
  }

  // ─── Tools ─────────────────────────────────────────────────────────────

  private toolsFor(ctx: JobCtx): TurnTool[] {
    return TOOLS_BY_JOB[ctx.kind].map((name) => ({
      name,
      description: TOOL_DESCRIPTIONS[name],
      shape: ToolInputs[name],
      handler: async (raw: unknown): Promise<ToolResult> => {
        // A call that arrives after the job ended must not write rows nobody will commit or discard.
        const live = this.runtimes.get(ctx.chat.id)?.running;
        if (live?.jobId !== ctx.jobId || live.abort.signal.aborted) {
          return { text: "Error: this step has ended. Stop here.", isError: true };
        }
        try {
          const input = parseToolInput(name, raw);
          const text = this.handleTool(ctx, name, input);
          ctx.called.add(name);
          return { text };
        } catch (error) {
          return { text: `Error: ${error instanceof ToolError || error instanceof LoopError ? error.message : formatZodError(error)}`, isError: true };
        }
      },
    }));
  }

  private handleTool(ctx: JobCtx, name: ToolName, input: unknown): string {
    switch (name) {
      case "search_claims":
        return this.toolSearch(ctx, input as ToolInput<"search_claims">);
      case "get_claim":
        return this.toolGetClaim(ctx, input as ToolInput<"get_claim">);
      case "add_draft_tree":
        return transaction(this.repo.db, () => this.toolDraft(ctx, input as ToolInput<"add_draft_tree">));
      case "ask":
        return this.toolAsk(ctx, input as ToolInput<"ask">);
      case "grade":
        return transaction(this.repo.db, () => this.toolGrade(ctx, input as ToolInput<"grade">));
      case "propose_premise":
        return transaction(this.repo.db, () => this.toolPropose(ctx, input as ToolInput<"propose_premise">));
    }
  }

  private toolSearch(ctx: JobCtx, input: ToolInput<"search_claims">): string {
    const found = this.repo.searchClaims(input.query, 10, ctx.jobId);
    if (found.length === 0) return "No similar claims in the learner's graph.";
    const status = this.repo.status(found.map((c) => c.id), null, ctx.jobId);
    return formatClaims(found.map((c) => ({ id: c.id, name: c.name, statement: c.statement, status: status.get(c.id) ?? "unknown" })));
  }

  private toolGetClaim(ctx: JobCtx, input: ToolInput<"get_claim">): string {
    const claim = this.repo.claimVisible(input.claimId, ctx.jobId);
    if (!claim) throw new ToolError(`No claim with id ${input.claimId}.`);
    const ev = this.repo.evidence(claim.id, ctx.jobId).slice(-8);
    return [
      `[${claim.id}] ${claim.name}: ${claim.statement}`,
      `Status: ${isKnown(ev) ? "known" : "unknown"}`,
      `Rests on:\n${formatClaims(this.repo.premisesOf(claim.id, ctx.jobId).map((c) => ({ ...c, status: "unknown" as const })))}`,
      `Supports:\n${formatClaims(this.repo.dependentsOf(claim.id, ctx.jobId).map((c) => ({ ...c, status: "unknown" as const })))}`,
      `Recent evidence: ${ev.map((e) => `${e.type}${e.confidence ? ` (sure ${e.confidence}/5)` : ""}`).join(", ") || "none"}`,
    ].join("\n");
  }

  /** Inside the commit transaction, against the latest committed state. */
  private checkBeforeCommit(ctx: JobCtx): void {
    // Another chat may have committed the same idea while this job ran.
    const twin = this.repo.committedTwinOfJobClaim(ctx.jobId);
    if (twin) throw new ToolError(`Another chat just added “${twin}”. Retry, and Lati will reuse it.`);
    // The learner may have set a claim aside or marked it known after it was graded: their choice wins.
    if (!ctx.goalId) return;
    const parked = this.repo.parkedSet(ctx.goalId, null);
    for (const [claimId, touch] of ctx.touchedClaims) {
      if (touch.kind !== "check" && touch.kind !== "measure" && touch.kind !== "probe") continue;
      if (!parked.has(claimId) && !this.repo.selfReportedSet([claimId], null).has(claimId)) continue;
      this.repo.deleteJobEvidence(ctx.jobId, claimId);
      const undone = this.repo.undoJobDecisions(ctx.jobId, claimId);
      ctx.touchedClaims.delete(claimId);
      // Cards this job asked about an undone premise go with it.
      for (const part of ctx.parts) {
        if (part.type === "card" && part.card.claimIds.some((id) => undone.includes(id))) this.repo.removeCard(ctx.chat.id, part.card.id);
      }
      if (ctx.currentClaimId && (undone.includes(ctx.currentClaimId) || ctx.currentClaimId === claimId)) ctx.currentClaimId = null;
      for (const [cardId, update] of ctx.cardUpdates) {
        const card = this.repo.findCard(ctx.chat.id, cardId)?.card;
        if (card?.claimIds.includes(claimId) && update.verdict !== null) ctx.cardUpdates.set(cardId, { verdict: null, feedback: null });
      }
    }
  }

  private findDuplicate(statement: string, jobId: string): string | null {
    return this.repo.claimIdByNorm(normalizeStatement(statement), jobId);
  }

  private toolDraft(ctx: JobCtx, input: ToolInput<"add_draft_tree">): string {
    const goalId = ctx.goalId!;
    if (ctx.draftSubmitted || this.repo.goalClaims(goalId).length > 0) throw new ToolError("The draft was already submitted for this goal.");
    const keys = new Set<string>();
    const seenStatements = new Map<string, string>();
    for (const c of input.claims) {
      if (keys.has(c.key)) throw new ToolError(`Duplicate key "${c.key}". Each claim needs its own key.`);
      keys.add(c.key);
      if ("statement" in c) {
        const n = normalize(c.statement);
        const other = seenStatements.get(n);
        if (other) throw new ToolError(`Claims "${other}" and "${c.key}" say the same thing. Merge them into one.`);
        seenStatements.set(n, c.key);
      }
    }
    for (const t of input.targets) if (!keys.has(t)) throw new ToolError(`Target "${t}" isn't one of the claim keys.`);
    for (const e of input.edges) {
      if (!keys.has(e.premise)) throw new ToolError(`Edge premise "${e.premise}" isn't one of the claim keys.`);
      if (!keys.has(e.claim)) throw new ToolError(`Edge claim "${e.claim}" isn't one of the claim keys.`);
    }

    // Resolve keys to claim ids, reusing existing claims.
    const idByKey = new Map<string, string>();
    let reused = 0;
    for (const c of input.claims) {
      if ("existingId" in c) {
        if (!this.repo.claimVisible(c.existingId, ctx.jobId)) throw new ToolError(`No existing claim with id ${c.existingId} (key "${c.key}").`);
        idByKey.set(c.key, c.existingId);
        reused++;
      } else {
        const dup = this.findDuplicate(c.statement, ctx.jobId);
        if (dup) throw new ToolError(`Claim "${c.key}" already exists as ${dup}. Reuse it with existingId.`);
      }
    }
    const allEdges = this.repo.allEdges(ctx.jobId);
    for (const c of input.claims) {
      if ("statement" in c) {
        const claim = this.repo.insertClaim({ name: c.name, statement: c.statement, jobId: ctx.jobId });
        this.repo.addSource(claim.id, "chat", ctx.chat.id, ctx.chat.title, ctx.jobId);
        idByKey.set(c.key, claim.id);
      }
    }
    let linked = 0;
    for (const e of input.edges) {
      if (this.repo.insertEdge(idByKey.get(e.premise)!, idByKey.get(e.claim)!, ctx.jobId, null, allEdges)) linked++;
    }
    const ids = [...new Set(idByKey.values())];
    const targets = input.targets.map((t) => idByKey.get(t)!);
    const depths = depthsFromTargets(targets, ids, allEdges);
    const unreachable = input.claims.filter((c) => !depths.has(idByKey.get(c.key)!)).map((c) => c.key);
    if (unreachable.length > 0) throw new ToolError(`These claims aren't connected under any target: ${unreachable.join(", ")}. Link them or leave them out.`);
    const tooDeep = input.claims.filter((c) => depths.get(idByKey.get(c.key)!)! > MAX_DEPTH).map((c) => c.key);
    if (tooDeep.length > 0) throw new ToolError(`These claims are more than ${MAX_DEPTH} levels below a target: ${tooDeep.join(", ")}.`);
    for (const id of ids) {
      this.repo.addGoalClaim(goalId, id, targets.includes(id) ? "target" : "draft", depths.get(id) ?? 0, ctx.jobId);
    }
    ctx.draftSubmitted = true;
    const { lines } = this.goalState(goalId, ctx.jobId);
    const saved = `Draft saved: ${ids.length} claims (${reused} reused), ${linked} links.`;
    if (this.plan(goalId, ctx.jobId).done) {
      return `${saved} In a sentence or two, say what the goal is about, without listing the ideas it rests on. Nothing needs asking first; Lati takes it from here.`;
    }
    return `${saved} In a sentence or two, say what the goal is about and that a few quick questions come first, without listing the ideas it rests on. Then: ${this.measureNext(goalId, ctx.jobId, lines)}`;
  }

  private toolAsk(ctx: JobCtx, input: ToolInput<"ask">): string {
    if (!CARD_KINDS_BY_JOB[ctx.kind].includes(input.kind)) {
      throw new ToolError(`A "${input.kind}" card isn't allowed right now. Allowed: ${CARD_KINDS_BY_JOB[ctx.kind].join(", ") || "none"}.`);
    }
    if (ctx.askedCard) throw new ToolError("You already showed a card this turn. End your turn and wait for the answer.");
    if (ctx.measureComplete) throw new ToolError("Measuring is complete. Don't ask another question.");
    if (ctx.goalReached) throw new ToolError("The goal is reached. Don't ask anything; wrap up.");
    if (ctx.kind === "draft" && !ctx.draftSubmitted) throw new ToolError("Submit the draft tree first, then ask the first question.");
    if (ctx.answered && ctx.answered.kind !== "predict" && ctx.kind !== "practice" && !ctx.called.has("grade")) {
      throw new ToolError(`Grade card ${ctx.answered.id} first.`);
    }
    if (ctx.requirePropose && !ctx.called.has("propose_premise")) throw new ToolError("Call propose_premise first.");
    if (input.kind === "problem" && !input.modelSolution) throw new ToolError("A problem needs your modelSolution.");
    if (input.kind === "predict" && ctx.answered?.kind === "predict") {
      throw new ToolError("They've just made a prediction. Resolve it and explain, then ask a check.");
    }
    const measuring = ctx.kind === "draft" || ctx.kind === "measure";
    // Teach: the step decides the kind of card. A probe asks before any teaching; the cycle never skips to a probe.
    if (ctx.kind === "teach") {
      if (input.kind === "probe" && ctx.stepKind !== "probe") throw new ToolError("This claim is being taught: ask a predict or check card, not a probe.");
      if (input.kind !== "probe" && ctx.stepKind === "probe") {
        throw new ToolError(`This step is a written probe: ask kind "probe" on [${ctx.currentClaimId}], with no teaching first.`);
      }
    }
    if ((input.kind === "predict" || input.kind === "check" || input.kind === "probe") && ctx.kind === "teach" && ctx.goalId && ctx.currentClaimId) {
      // Retired: set aside, known, or off the path (say the learner marked what it supports known).
      const { states, edges } = this.goalState(ctx.goalId, ctx.jobId);
      const s = states.find((x) => x.claimId === ctx.currentClaimId);
      const retired =
        !s ||
        s.parked ||
        s.known ||
        (ctx.stepKind === "probe" ? !this.isProbeStep(ctx.goalId, ctx.currentClaimId, ctx.jobId) : !planOrder(states, edges).includes(ctx.currentClaimId));
      if (retired) {
        const next = this.nextTeachStep(ctx.goalId, ctx.jobId, ctx.currentClaimId);
        if (!next) {
          ctx.goalReached = true;
          throw new ToolError("The learner just set this claim aside or marked it known, and nothing else is left. Wrap up briefly; don't ask anything.");
        }
        ctx.currentClaimId = next.claimId;
        ctx.stepKind = next.kind;
        ctx.textSinceGrade = 0; // the next claim needs its own explanation before a check
        const line = this.repo.claim(next.claimId)!;
        throw new ToolError(
          `The learner just set this claim aside or marked it known. Move on to [${next.claimId}] ${line.name}: ${line.statement}${next.kind === "probe" ? ' (a written probe: ask kind "probe", no teaching first)' : ""}`,
        );
      }
    }
    if (input.kind === "check" && ctx.textSinceGrade < 40) {
      throw new ToolError("Teach before you check: write the explanation (or the repair) for the learner first, then ask the check.");
    }
    if (input.kind === "problem" && this.openCard(ctx.chat.id)) throw new ToolError("A problem is still open. Grade it before posing another.");
    // A goal's target is settled only in the learner's own words.
    if ((input.kind === "check" || input.kind === "probe") && input.choices && ctx.goalId && input.claimIds.some((id) => this.isTarget(ctx.goalId!, id))) {
      throw new ToolError("A question on the goal's target is answered in their own words: drop the choices.");
    }
    if (input.kind === "probe") {
      if (input.choices) throw new ToolError("A probe is answered in their own words: drop the choices.");
      if (!input.modelSolution?.trim()) throw new ToolError("Give a probe a modelSolution: the answer you'd accept, and why.");
    }
    // Measuring has to be quick: the learner answers with a click, not an essay.
    if (input.kind === "measure") {
      const distinct = new Set((input.choices ?? []).map(choiceKey)).size;
      if (!input.choices || input.choices.length < 3 || input.choices.length > 4 || distinct !== input.choices.length) {
        throw new ToolError("Give a measure question three or four different choices: the right answer and the picks a wrong picture leads to.");
      }
      if (!input.modelSolution?.trim()) throw new ToolError("Give a measure question a modelSolution: which choice is right, and why.");
    }
    // The rules decide which claims a card may speak for.
    let targetId: string | undefined;
    if (input.kind === "predict" || input.kind === "check" || (input.kind === "probe" && ctx.kind === "teach")) {
      if (input.claimIds.length !== 1 || input.claimIds[0] !== ctx.currentClaimId) {
        throw new ToolError(`A ${input.kind} card is about the claim ${input.kind === "probe" ? "being probed" : "being taught"}: claimIds must be ["${ctx.currentClaimId}"].`);
      }
    } else if (measuring) {
      // Lati picks every "Where you are" card: a due target probe first, then the one click the search wants next.
      const plan = this.plan(ctx.goalId!, ctx.jobId);
      const want = plan.probe ? { kind: "probe" as const, claimId: plan.probe } : plan.next ? { kind: "measure" as const, claimId: plan.next.claimId } : null;
      if (!want) throw new ToolError("Measuring is complete. Don't ask another question.");
      if (input.kind !== want.kind || input.claimIds.length !== 1 || input.claimIds[0] !== want.claimId) {
        throw new ToolError(
          want.kind === "probe"
            ? `Ask the written probe on the goal's target now: kind "probe", claimIds ["${want.claimId}"], no choices.`
            : `Ask about this claim alone: kind "measure", claimIds ["${want.claimId}"].`,
        );
      }
      if (want.kind === "measure") targetId = plan.next!.targetId;
    } else {
      const pools = this.practicePools(ctx.chat.id);
      const allowed = new Set([...pools.review, ...pools.retest, ...pools.fresh]);
      const outside = input.claimIds.filter((id) => !allowed.has(id));
      if (outside.length > 0) throw new ToolError(`These claims aren't in this practice session: ${outside.join(", ")}.`);
      // Reviews come first: while any idea is due, each problem covers at least one review or retest.
      const reviews = [...pools.review, ...pools.retest];
      if (pools.due && !input.claimIds.some((id) => reviews.includes(id))) {
        throw new ToolError(`Ideas are due for review, so this problem must cover at least one of them: ${reviews.join(", ")}.`);
      }
    }
    const card: Card = {
      id: newId(),
      kind: input.kind,
      claimIds: input.claimIds,
      question: input.question,
      choices: input.choices ?? null,
      answer: null,
      verdict: null,
      feedback: null,
      modelSolution: input.modelSolution ?? null,
      ...(targetId ? { targetId } : {}),
    };
    this.appendPart(ctx, { type: "card", card });
    ctx.askedCard = true;
    ctx.askedKind = input.kind;
    return "Card shown. End your turn now; write nothing more.";
  }

  private toolGrade(ctx: JobCtx, input: ToolInput<"grade">): string {
    const found = this.repo.findCard(ctx.chat.id, input.cardId);
    if (!found) throw new ToolError(`No card ${input.cardId} in this chat.`);
    const card = found.card;
    if (card.kind === "predict") throw new ToolError("Predictions aren't graded. Resolve it in your explanation instead.");
    if (!ctx.answered || ctx.answered.id !== card.id) {
      throw new ToolError(ctx.answered ? `Grade card ${ctx.answered.id}, the one the learner just answered.` : "There's no new answer to grade.");
    }
    if (!card.answer) throw new ToolError("That card hasn't been answered yet.");
    if (card.verdict !== null || ctx.cardUpdates.has(card.id)) throw new ToolError("That card was already graded.");
    const answer = card.answer;
    const confidence = answer.dontKnow ? null : answer.confidence;

    // The learner may have set the claim aside or marked it known while this answer was being graded: that wins.
    if ((card.kind === "check" || card.kind === "measure" || card.kind === "probe") && ctx.goalId) {
      const parked = this.repo.parkedSet(ctx.goalId, null);
      const selfReported = this.repo.selfReportedSet(card.claimIds, null);
      if (card.claimIds.every((id) => parked.has(id) || selfReported.has(id))) {
        ctx.cardUpdates.set(card.id, { verdict: null, feedback: null });
        ctx.textSinceGrade = 0;
        if (card.kind === "measure" || (card.kind === "probe" && ctx.kind !== "teach")) return this.afterMeasureGrade(ctx);
        ctx.currentClaimId = card.claimIds[0]!;
        return this.nextClaimInstruction(ctx, "The learner has just set this claim aside or marked it known, so this answer isn't graded.");
      }
    }

    let results: { claimId: string; verdict: "correct" | "partial" | "wrong" }[];
    if (card.kind === "problem") {
      if (answer.dontKnow) throw new ToolError("They asked for a hint, not to stop: give the next hint and let them carry on. Don't grade.");
      if (!input.results) throw new ToolError("Grade a problem with results: one verdict per claim.");
      const given = input.results.map((r) => r.claimId);
      const bad = given.filter((id) => !card.claimIds.includes(id));
      if (bad.length > 0) throw new ToolError(`These claims aren't on the card: ${bad.join(", ")}.`);
      const missing = card.claimIds.filter((id) => !given.includes(id));
      if (missing.length > 0 || new Set(given).size !== given.length) {
        throw new ToolError(`Give exactly one verdict for each claim on the card: ${card.claimIds.join(", ")}.`);
      }
      // (A hint request can't be graded, above; "Show solution" is settled by code before any tutor turn.)
      results = input.results.map((r) => ({ claimId: r.claimId, verdict: r.verdict }));
    } else {
      if (!input.verdict) throw new ToolError("Give a verdict: correct, partial or wrong.");
      results = card.claimIds.map((claimId) => ({ claimId, verdict: answer.dontKnow ? "wrong" : input.verdict! }));
    }

    // A pick from choices is recorded as one: it never reaches a goal's target, and a click only places an idea.
    const written = !card.choices && !answer.dontKnow;
    for (const r of results) {
      const type = evidenceForVerdict(card.kind, r.verdict);
      this.repo.insertEvidence({
        claimId: r.claimId,
        type,
        confidence,
        chatId: ctx.chat.id,
        goalId: ctx.goalId,
        cardKind: card.kind,
        written: answer.dontKnow ? null : written,
        note: input.feedback ?? null,
        jobId: ctx.jobId,
      });
      ctx.touchedClaims.set(r.claimId, { kind: card.kind, good: r.verdict === "correct" && !isGuess(confidence) });
    }
    const overall = results.every((r) => r.verdict === "correct") ? "correct" : results.some((r) => r.verdict !== "wrong") ? "partial" : "wrong";
    ctx.cardUpdates.set(card.id, { verdict: overall, feedback: input.feedback ?? null });
    ctx.textSinceGrade = 0;

    if (card.kind === "problem") return "Graded; the learner now sees your model solution. In one line, credit a move they made or name where they got stuck, then end your turn.";
    if (card.kind === "measure" || (card.kind === "probe" && ctx.kind !== "teach")) return this.afterMeasureGrade(ctx);
    if (card.kind === "probe") return this.afterProbeGrade(ctx, card);
    return this.afterCheckGrade(ctx, card);
  }

  private afterMeasureGrade(ctx: JobCtx): string {
    const goalId = ctx.goalId!;
    const { lines } = this.goalState(goalId, ctx.jobId);
    if (this.plan(goalId, ctx.jobId).done) {
      ctx.measureComplete = true;
      return "Recorded. Measuring is complete. Say in one sentence that the questions are done; don't describe what comes next (Lati takes it from here) and don't ask anything.";
    }
    return `Recorded. ${this.measureNext(goalId, ctx.jobId, lines)}`;
  }

  /** A written probe in Teach: a pass settles the idea; a miss teaches it (or, under a placed part, opens what's below). */
  private afterProbeGrade(ctx: JobCtx, card: Card): string {
    const goalId = ctx.goalId!;
    const id = card.claimIds[0]!;
    ctx.currentClaimId = id;
    const held = this.goalState(goalId, ctx.jobId).states.find((s) => s.claimId === id)?.known ?? false;
    return this.nextClaimInstruction(ctx, held ? "Held." : "Not held: their answer shows the gap.");
  }

  private afterCheckGrade(ctx: JobCtx, card: Card): string {
    const goalId = ctx.goalId!;
    // The card was scoped to the claim being taught when it was asked.
    const currentId = card.claimIds[0]!;
    ctx.currentClaimId = currentId;
    const row = this.repo.goalClaims(goalId).find((r) => r.claimId === currentId);
    const known = this.repo.knownSet([currentId], ctx.jobId).has(currentId);
    const decision = decideAfterCheck({
      known,
      checkAttempts: this.repo.checkAttempts(goalId, currentId),
      proposals: this.repo.proposalsFor(goalId, currentId),
      depth: row?.depth ?? 0,
      isProposedPremise: row?.proposedFor != null,
    });
    // Before asking for a missing premise (or parking), the parts directly under it that the learner only clicked
    // through get a written probe: the gap may be there.
    if (decision.type === "propose_premise" || decision.type === "park") {
      const { d, lines } = this.goalState(goalId, ctx.jobId);
      const ladder = this.ladderProbes(goalId, currentId, d);
      if (ladder.length > 0) {
        ctx.currentClaimId = ladder[0]!;
        ctx.stepKind = "probe";
        return `Still not held. Before a missing premise, Lati checks an idea it rests on that the learner only clicked through. Probe it in writing: one fresh case that needs it (ask, kind "probe", claimIds ["${ladder[0]}"], no choices, with a modelSolution). Don't teach it first.\n${formatClaims([lines.get(ladder[0]!)!])}`;
      }
    }
    switch (decision.type) {
      case "advance":
        return this.nextClaimInstruction(ctx, "Held.");
      case "recheck":
        return `Not held yet (check ${decision.attempt - 1} of ${MAX_RECHECKS + 1} before Lati asks for a missing premise). Repair what their reasoning shows, then ask a new check in a different form.`;
      case "propose_premise":
        ctx.requirePropose = true;
        return "Still not held after repairs. Call propose_premise with the missing idea underneath that best explains the difficulty.";
      case "park":
        this.repo.logGoalChange(goalId, currentId, "parked", ctx.jobId);
        return this.nextClaimInstruction(ctx, "Not held, and this claim is parked for now. Tell the learner in one calm sentence that you'll come back to it.");
    }
  }

  private nextClaimInstruction(ctx: JobCtx, lead: string): string {
    const goalId = ctx.goalId!;
    const { states, lines } = this.goalState(goalId, ctx.jobId);
    if (goalDone(states)) {
      ctx.goalReached = true;
      return `${lead} The goal is reached. Wrap up in two or three sentences: what they now hold and how it fits together. Don't ask anything.`;
    }
    const next = this.nextTeachStep(goalId, ctx.jobId, ctx.currentClaimId);
    if (!next) {
      ctx.goalReached = true;
      return `${lead} Nothing is left to teach. Wrap up briefly.`;
    }
    ctx.currentClaimId = next.claimId;
    ctx.stepKind = next.kind;
    ctx.textSinceGrade = 0;
    return next.kind === "probe"
      ? `${lead} Next, probe this claim in writing before any teaching: one fresh case that needs it (ask, kind "probe", no choices, with a modelSolution).\n${formatClaims([lines.get(next.claimId)!])}`
      : `${lead} Next claim:\n${formatClaims([lines.get(next.claimId)!])}\nStart teaching it.`;
  }

  private toolPropose(ctx: JobCtx, input: ToolInput<"propose_premise">): string {
    const goalId = ctx.goalId!;
    if (!ctx.requirePropose) throw new ToolError("Lati hasn't asked for a missing premise yet. Repair and check again first.");
    if (ctx.called.has("propose_premise")) throw new ToolError("You already proposed a premise this turn.");
    if (input.claimId !== ctx.currentClaimId) throw new ToolError(`Propose a premise for the claim being taught (${ctx.currentClaimId}).`);
    const row = this.repo.goalClaims(goalId).find((r) => r.claimId === input.claimId)!;
    const dup = this.findDuplicate(input.statement, ctx.jobId);
    let premiseId: string;
    if (dup) {
      premiseId = dup;
    } else {
      const claim = this.repo.insertClaim({ name: input.name, statement: input.statement, jobId: ctx.jobId });
      this.repo.addSource(claim.id, "chat", ctx.chat.id, ctx.chat.title, ctx.jobId);
      premiseId = claim.id;
    }
    this.repo.insertEdge(premiseId, input.claimId, ctx.jobId);
    const added = this.repo.addGoalClaim(goalId, premiseId, "remediation", row.depth + 1, ctx.jobId, input.claimId);
    if (added) this.repo.logGoalChange(goalId, premiseId, "added", ctx.jobId);
    else throw new ToolError("That claim is already part of this goal. Propose a different missing idea.");
    const known = this.repo.knownSet([premiseId], ctx.jobId).has(premiseId);
    if (known) {
      return "That premise is already known. It still counts as a proposal. Re-explain the original claim building on it, then check again.";
    }
    ctx.currentClaimId = premiseId;
    const claim = this.repo.claim(premiseId)!;
    return `Added. Teach it now, then Lati returns to the original claim:\n${formatClaims([{ id: claim.id, name: claim.name, statement: claim.statement, status: "unknown" }])}`;
  }

  // ─── After commit ──────────────────────────────────────────────────────

  private afterCommit(ctx: JobCtx): void {
    const now = new Date();
    for (const [cardId, update] of ctx.cardUpdates) {
      this.repo.updateCard(ctx.chat.id, cardId, (c) => ({ ...c, verdict: update.verdict, feedback: update.feedback }));
    }
    if (ctx.kind === "teach" && ctx.goalId) this.repo.updateGoal(ctx.goalId, { currentClaimId: ctx.currentClaimId });
    for (const [claimId, touch] of ctx.touchedClaims) {
      const current = this.repo.schedule(claimId);
      if (touch.kind === "problem") {
        // Practising early is welcome, but only a due review moves the interval up; a miss always resets it.
        const due = !current || current.dueAt <= now.toISOString();
        if (!touch.good || due) {
          const next = current ? nextSchedule(current, touch.good === true, now) : firstSchedule(now);
          this.repo.setSchedule(claimId, next.step, next.dueAt);
        }
      } else if (!current && this.repo.knownSet([claimId]).has(claimId)) {
        const first = firstSchedule(now);
        this.repo.setSchedule(claimId, first.step, first.dueAt);
      }
    }

    if (!ctx.goalId) return;
    const goal = this.repo.goal(ctx.goalId)!;
    if (ctx.kind === "draft" && ctx.draftSubmitted) {
      this.repo.updateGoal(goal.id, { stage: "measure" });
      // Nothing to ask (say every part is known already, and no target probe is due): straight to the plan.
      if (!ctx.askedCard && this.plan(goal.id, null).done) this.finishMeasuring(goal.id, ctx.chat.id);
      // The draft usually asks the first question itself; if it didn't, Measure picks up.
      else if (!ctx.askedCard) ctx.continueAfter = true;
      return;
    }
    if (goal.stage === "measure" && (ctx.kind === "measure" || ctx.measureComplete)) {
      // Not while a question is still open.
      if (!this.openCard(ctx.chat.id) && this.plan(goal.id, null).done) this.finishMeasuring(goal.id, ctx.chat.id);
    }
    if (goal.stage === "teach") {
      const { states, edges } = this.goalState(goal.id, null);
      // A Teach job that commits with no card waiting (say the learner set its claim aside mid-job) needs a next step.
      if (ctx.kind === "teach" && !this.openCard(ctx.chat.id) && !goalDone(states)) ctx.continueAfter = true;
      if (goalDone(states)) {
        this.repo.updateGoal(goal.id, { stage: "done", currentClaimId: null });
        // Setting work aside isn't learning it: say what's still to crack, counted as the card counts it.
        const parked = setAsideCount(states, edges);
        const text = parked > 0 ? `Goal reached, with ${parked} still to crack.` : "Goal reached.";
        this.repo.insertMessage(ctx.chat.id, "system", [{ type: "notice", tone: "progress", text }]);
      }
    }
  }
}

export class ToolError extends Error {}
