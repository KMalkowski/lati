import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type {
  AsideView,
  Card,
  CardAnswer,
  CardEvent,
  CardKind,
  Chat,
  Effort,
  Evidence,
  Goal,
  GoalOutline,
  JobKind,
  JobState,
  Message,
  MessagePart,
  PromptId,
  RubricItem,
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
  asideJob,
  chatJob,
  formatPath,
  choiceKey,
  HELPER_PROMPT,
  bracket,
  decideAfterCheck,
  depthsFromTargets,
  capstoneCriteria,
  evidenceForVerdict,
  expandJob,
  firstSchedule,
  formatClaims,
  formatZodError,
  goalDone,
  isKnown,
  measureJob,
  milestoneRubric,
  missingToolFollowUp,
  normalizeStatement,
  nextSchedule,
  outlineJob,
  orderLoop,
  outlineProblem,
  parseToolInput,
  planOrder,
  practiceJob,
  startable,
  teachJob,
  TRADEOFF_ID,
  type AnsweredCard,
  type OpenCardInfo,
  type ClaimLine,
  type GoalClaimState,
  type ToolInput,
  type ToolName,
  setAsideCount,
} from "@lati/learning-core";
import { ProviderFailure, USAGE_LIMIT, type ProviderEvent, type ProviderService, type ToolResult, type TurnTool } from "@lati/providers";
import { Cause, Effect, Exit, Fiber, Option, Schedule, Stream } from "effect";
import { autoTitle, newId, nowIso, transaction } from "./db.ts";
import { deriveGoal, measureAsked, measureCards, measurePlan, teachingStart, type DerivedGoal, type MeasurePlan } from "./goal-state.ts";
import type { Prompts } from "./prompts.ts";
import { isTreeGoal, LoopError, type GoalClaimRow, type Repo } from "./repo.ts";

/** A settings effort as the provider takes it: "auto" sends nothing (Claude Code's default for the model). */
export function effortOf(effort: Effort): { effort?: Exclude<Effort, "auto"> } {
  return effort === "auto" ? {} : { effort };
}

/** The model (and effort) a turn runs with, for the chosen provider. Antigravity's effort is its thinking level. */
export function turnModel(settings: Settings, role: "tutor" | "quick"): { model: string | null; effort?: Exclude<Effort, "auto"> } {
  if (settings.provider === "antigravity") {
    const thinking = role === "tutor" ? settings.antigravityTutorThinking : settings.antigravityQuickThinking;
    return { model: role === "tutor" ? settings.antigravityTutorModel : settings.antigravityQuickModel, ...(thinking === "auto" ? {} : { effort: thinking }) };
  }
  return role === "tutor" ? { model: settings.tutorModel, ...effortOf(settings.tutorEffort) } : { model: settings.quickModel, ...effortOf(settings.quickEffort) };
}

/** Longest a quick-helper answer may take. */
const ASIDE_LIMIT = "3 minutes";

/** Most quick questions kept per card (each one resends the small chat so far). */
const MAX_ASIDE_HISTORY = 20;

/** Most new ideas one milestone's branch drafts at once. */
export const MAX_BRANCH_IDEAS = 25;

/** Error marker on queued jobs that Stop dropped before they ran. */
export const NOT_SENT = "not sent";

/** The activity line once a turn's card is shown and it only has to end. */
export const FINISHING = "Finishing up";

/** No provider events for this long interrupts the turn (spec: stall watchdog). */
export const STALL_MS = 3 * 60 * 1000;
/**
 * Antigravity's quiet allowance: agy sends Gemini's thinking only as occasional summaries, so a long think (High
 * thinking on a hard question) is silent for minutes (chat 01M9BPC452G6FVZ7V4GWTQ1CW6: over 3).
 */
export const SLOW_STALL_MS = 15 * 60 * 1000;
/** Antigravity's wall-clock limit for one turn, with room for several long thinks. */
export const SLOW_TURN_LIMIT_MS = 60 * 60 * 1000;
/** Antigravity's limit for one quick question. */
const SLOW_ASIDE_LIMIT = "15 minutes";
/** A turn that keeps retrying longer than this is stopped (T3's PROVIDER_RETRY_BUDGET_MS). */
export const RETRY_BUDGET_MS = 10 * 60 * 1000;
/** Hard wall-clock limit for one provider turn. */
export const TURN_LIMIT_MS = 20 * 60 * 1000;

export type JobInput =
  | { type: "start" }
  /** `fresh`: start a new provider session (a redraft: the old one remembers the deleted draft's claims). */
  /**
   * `shaping`: sent while shaping an outline, from the card of that revision; `leftOut`, the milestones unticked on it.
   * Read only while that revision is still the current one.
   */
  | { type: "message"; text: string; messageId?: string; fresh?: boolean; shaping?: { revision: number; leftOut: string[] } }
  | { type: "answer"; cardId: string }
  /** Measure: `after` says why the last card closed without a grade ("I don't know", or "I know this already" on `fromCard`). */
  | { type: "next"; after?: "dontKnow" | "known"; fromCard?: string }
  /** `fromCard`: queued by "I know this already" on that card (Undo finds it). `note`: why the last card closed. */
  | { type: "continue"; fromCard?: string; note?: "hard" | "known" }
  /** A tree goal: draft this milestone's branch (moot once it's no longer the current one, or already drafted). */
  | { type: "expand"; milestoneId: string }
  /** A tree goal after Start: add milestones, in the learner's words (to the outline as it stands when it runs). */
  | { type: "outline"; text: string };

type OutlineInput = ToolInput<"set_outline">;

/** A change to the path the learner asked for, worked out against the goal as it stands. */
interface PathChange {
  milestones: GoalOutline["milestones"];
  dropped: { claimId: string; name: string }[];
  /** The learner leaves the current milestone (dropped, or another was asked for). */
  leaves: boolean;
  /** The milestone that starts now. */
  next: { claimId: string; name: string } | null;
}

/** A Teach step: a written probe (and why) or the predict → explain → check cycle. */
type TeachStep = { kind: "probe" | "teach"; claimId: string; reason?: "ladder" | "measured" | "easy"; source?: string };

/** Lines Lati writes on a card itself (never the tutor). */
const FRAMING = {
  measure: "This finds where you are. Misses here are expected and useful.",
  easy: "You marked the last one too easy, so this one starts with a question.",
  smaller: "Smaller steps for this one.",
  ladder: "Checking a step underneath first.",
} as const;

/** The resume cue shows for a card left this long. */
const RESUME_AFTER_MS = 30 * 60 * 1000;

interface ChatRuntime {
  /**
   * The job being run. `turn`: the fiber running its tutor turns, interrupted to stop it. `stopping`: why it was
   * interrupted: Stop (or quitting, or the chat deleted), or the learner moved on (skipped measuring, changed the
   * scope; no notice, no Retry).
   */
  running: {
    jobId: string;
    state: JobState;
    turn: Fiber.Fiber<void, ProviderFailure> | null;
    stopping: "stopped" | "superseded" | null;
    input: JobInput;
    /** The card this job showed (its pending writes vouch for it until the job commits). */
    askedCardId: string | null;
  } | null;
  /** Waiting inputs; each is already a "queued" row in the jobs table, so restarts keep them. */
  queue: { input: JobInput; jobId: string }[];
  /** Runs the queue, one job at a time; null while there's nothing to run. Its fiber is set once forked. */
  worker: { fiber: Fiber.Fiber<void> | null } | null;
}

/** A turn's live state: text still streaming, when the provider last said anything, and since when it's retrying. */
interface TurnState {
  streaming: string;
  /** Streamed text the renderer hasn't been sent yet. */
  unsent: boolean;
  lastEventAt: number;
  retryingSince: number | null;
}

/**
 * Streaming text goes to the renderer at most this often (it re-renders Markdown and math on each update); what's
 * pending when a block completes is dropped, since the block itself follows.
 */
const DELTA_EVERY = "50 millis";

/** When the watchdogs give up on a turn, and how often they look. */
export interface Timing {
  stallMs: number;
  retryBudgetMs: number;
  turnLimitMs: number;
  /** The same two for Antigravity. */
  slowStallMs: number;
  slowTurnLimitMs: number;
  tickMs: number;
}
const TIMING: Timing = { stallMs: STALL_MS, retryBudgetMs: RETRY_BUDGET_MS, turnLimitMs: TURN_LIMIT_MS, slowStallMs: SLOW_STALL_MS, slowTurnLimitMs: SLOW_TURN_LIMIT_MS, tickMs: 5_000 };

const minutes = (ms: number) => {
  const n = Math.round(ms / 60_000);
  return n === 1 ? "1 minute" : `${n} minutes`;
};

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
  cardUpdates: Map<string, { verdict: Card["verdict"]; feedback: string | null; rubric?: RubricItem[] }>;
  /** Characters of tutor text since the last grade: a check needs teaching (or repair) above it. */
  textSinceGrade: number;
  touchedClaims: Map<string, { kind: CardKind | null; good: boolean | null }>;
  messageId: string | null;
  parts: MessagePart[];
  /** Outline: what this turn wrote (saved, and shown as a card, when the job commits). */
  pendingOutline: OutlineInput | null;
  /** The path change the learner asked for (applied when the job commits), and whether it leaves the current milestone. */
  planChange: { input: ToolInput<"change_plan">; leaves: boolean } | null;
  /** Steps to queue once the job has committed. */
  nextInputs: JobInput[];
  /** An outline turn started by the goal itself (the learner has said nothing more): its outline must ask its question. */
  fromStart: boolean;
  /** Teach: the milestone ran out of attempts (or a borrowed idea couldn't be held): it's stuck when the job commits. */
  stuck: boolean;
  /** The claim whose grade made it stuck: if that grade is undone at commit, it isn't. */
  stuckBy: string | null;
  /** Teach: the final task's criteria after this grade (met ones stay met), saved when the job commits. */
  capstoneRubric: RubricItem[] | null;
  /** Text held back instead of shown: an outline turn's (shown only if it wrote no outline) or a draft's notes before the tree. */
  holdText: boolean;
  heldText: string[];
  /** Teach: this step only asks a target's check (it was taught in the step before). */
  checkStep: boolean;
  /** Teach: the claim whose check wasn't held in this job. Its repair goes straight to a new check, with no prediction. */
  repairOf: string | null;
  /** Teach: why this step is a probe (a ladder probe, an untested idea after Measure, or "too easy"). */
  stepReason: "ladder" | "measured" | "easy" | null;
  /** Teach, a "too easy" step: the evidence row (a held check or probe marked too easy) it spends. */
  optInSource: string | null;
  /** The "too easy" probe this job showed, and the evidence row it spent (written to that row when the job commits). */
  optInProbe: { source: string; cardId: string } | null;
  /** Evidence rows this job wrote for held checks or probes marked "too easy": their outcome is settled at commit. */
  optInSources: string[];
  /** Why the last card closed without a grade (from a `continue` input): "I don't know" marked too hard, or known. */
  continueNote: "hard" | "known" | null;
  /** The first streamed text was logged (instruments). */
  firstText: boolean;
  /** Which provider turn of this job is running (1 = the first; later ones are follow-ups for a missing tool). */
  turn: number;
  /** Teach, after a grade: the lesson is on screen and Lati is asking for its check (a prediction now would reverse the cycle). */
  askingCheck: boolean;
}

export interface EngineDeps {
  repo: Repo;
  provider: ProviderService;
  prompts: Prompts;
  sessionsDir: string;
  emit: (event: ServerEvent) => void;
  /** The user's environment; resolves once the login-shell PATH is known. */
  env: () => Effect.Effect<Record<string, string | undefined>>;
  /** The watchdogs' limits (tests make them short). */
  timing?: Partial<Timing>;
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
      rt = { running: null, queue: [], worker: null };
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
    if (this.practiceEnded(chatId)) return null;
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
    const chat = transaction(this.repo.db, () => {
      const created = this.repo.insertChat("goal", autoTitle(text));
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

  send(chatId: string, text: string, shaping?: { revision: number; leftOut: string[] }): void {
    const chat = this.mustChat(chatId);
    // While a goal is being shaped, a message says which outline it was written against (none yet: revision 0) and
    // what was unticked on it; the tutor reads its question and unticks only while that outline is still the current one.
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    const withShaping = goal && !goal.outline?.startedAt && goal.stage === "draft" ? (shaping ?? { revision: goal.outlineRevision, leftOut: [] }) : undefined;
    // The message and its queued job are written together, so a quit can't strand one without the other.
    transaction(this.repo.db, () => {
      const message = this.repo.insertMessage(chatId, "user", [{ type: "text", text }]);
      if (chat.kind === "free" && chat.title === "New chat") {
        this.repo.renameChat(chatId, text.length > 60 ? `${text.slice(0, 57)}…` : text);
      }
      const jobId = this.enqueue(chatId, { type: "message", text, messageId: message.id, ...(withShaping ? { shaping: withShaping } : {}) });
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
    if ((answer as { knownAlready?: unknown }).knownAlready !== undefined) throw new Error("Use \"I know this already\" for that.");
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
      const goal = this.repo.goal(goalId);
      const stage = goal?.stage;
      // "Too easy" means nothing on "I don't know"; "too hard" with it is the clearest sign of being lost.
      const felt = answer.felt === "hard" ? ("hard" as const) : undefined;
      const stored = { ...answer, felt };
      transaction(this.repo.db, () => {
        this.repo.updateCard(chatId, cardId, (c) => ({ ...c, answer: stored, verdict: "wrong", feedback: null }));
        for (const claimId of card.claimIds) {
          this.repo.insertEvidence({
            claimId,
            type: "checked_wrong",
            confidence: null,
            chatId,
            goalId,
            cardKind: card.kind,
            written: null,
            // A click's milestone; a Teach probe's too (its attempt's window counts it).
            targetId: card.kind === "measure" ? (card.targetId ?? null) : stage === "teach" && goal && isTreeGoal(goal) ? goal.currentMilestoneId : null,
            felt: felt ?? null,
            note: "I don't know",
            jobId: null,
          });
        }
        if (stage === "measure") {
          if (!this.plan(goalId, null).done) this.enqueue(chatId, { type: "next", after: "dontKnow" });
          else if (this.finishMeasuring(goalId, chatId)) this.enqueue(chatId, { type: "continue" });
        } else this.enqueue(chatId, felt ? { type: "continue", note: "hard" } : { type: "continue" });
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
      const jobId = this.enqueue(chatId, { type: "answer", cardId });
      this.repo.insertJobEvent(chatId, jobId, "answer_accepted");
    });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  // ─── Pace: "I know this already", and instruments ───────────────────────

  /** What the renderer needs to know about a card that it can't work out itself. */
  cardFlags(chatId: string, card: Card): { isTarget: boolean; isFinalTask: boolean; canUndoKnown: boolean } {
    const goalId = this.repo.chat(chatId)?.goalId ?? null;
    const goal = goalId ? this.repo.goal(goalId) : null;
    if (!goal) return { isTarget: false, isFinalTask: false, canUndoKnown: false };
    const isTarget = card.claimIds.some((id) => this.isTarget(goal.id, id));
    const isFinalTask = goal.capstoneClaimId !== null && card.claimIds.includes(goal.capstoneClaimId);
    return { isTarget, isFinalTask, canUndoKnown: this.undoRefusal(goal, card) === null };
  }

  /** Why Undo isn't offered on this card (null: it is). */
  private undoRefusal(goal: Goal, card: Card): string | null {
    if (!card.answer?.knownAlready || !card.knownTap) return "This card wasn't marked known.";
    const row = this.repo.evidenceRow(card.knownTap.evidenceId);
    if (!row || row.revokedAt) return "That's already undone.";
    if (goal.stage === "done") return "This goal is closed.";
    // Only while its milestone is still the current one: elsewhere the Plan's own "Undo I know this" applies.
    if (isTreeGoal(goal) && row.targetId !== goal.currentMilestoneId) return "Undo this from the plan.";
    return null;
  }

  /**
   * "I know this already" on the open card: the learner's own call, no proof asked. The idea becomes known (Practice
   * checks it soon), the card closes without a grade, and the step moves on, all in one transaction.
   */
  knowFromCard(chatId: string, cardId: string): void {
    const chat = this.mustChat(chatId);
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    if (!goal) throw new Error("Only a goal's questions can be marked known.");
    if (!this.idle(chatId)) throw new Error("Wait for the tutor to finish.");
    const open = this.openCard(chatId);
    if (!open || open.id !== cardId) throw new Error("That card is closed.");
    if (open.kind === "problem") throw new Error("A practice problem can't be marked known.");
    if (open.claimIds.length !== 1) throw new Error("This card is about several ideas.");
    if (goal.stage !== "measure" && goal.stage !== "teach") throw new Error("This goal isn't asking questions right now.");
    const claimId = open.claimIds[0]!;
    if (this.isTarget(goal.id, claimId)) throw new Error("A milestone is reached by answering its check.");
    transaction(this.repo.db, () => {
      const evidenceId = this.repo.insertEvidence({
        claimId,
        type: "self_reported",
        confidence: null,
        chatId,
        goalId: goal.id,
        cardKind: null,
        targetId: isTreeGoal(goal) ? goal.currentMilestoneId : null,
        origin: "card",
        note: "I know this already",
        jobId: null,
      });
      let createdSchedule = false;
      if (!this.repo.schedule(claimId)) {
        const first = firstSchedule(new Date());
        this.repo.setSchedule(claimId, first.step, first.dueAt);
        createdSchedule = true;
      }
      this.repo.updateCard(chatId, cardId, (c) => ({
        ...c,
        answer: { text: "", choice: null, confidence: null, reasoning: "", dontKnow: false, knownAlready: true },
        verdict: null,
        feedback: null,
        knownTap: { evidenceId, createdSchedule },
      }));
      if (goal.stage === "measure") {
        if (!this.plan(goal.id, null).done) this.enqueue(chatId, { type: "next", after: "known", fromCard: cardId });
        else if (this.finishMeasuring(goal.id, chatId)) this.enqueue(chatId, { type: "continue", fromCard: cardId });
      } else {
        // The claim stays current, so a premise hands back to the idea it was proposed for.
        this.enqueue(chatId, { type: "continue", fromCard: cardId, note: "known" });
      }
    });
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /**
   * Undo "I know this already" on that card. The one tap stops counting (it stays on record). While the step it queued
   * hasn't finished, that step is replaced by one worked out from what's committed now; once it has, a card it made
   * stale is retired and the next step queued. The card itself stays closed.
   */
  unknowFromCard(chatId: string, cardId: string): void {
    const chat = this.mustChat(chatId);
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    const found = this.repo.findCard(chatId, cardId);
    if (!goal || !found) throw new Error("That card no longer exists.");
    const card = found.card;
    if (card.answer?.knownAlready && card.knownTap && !this.repo.evidenceStands(card.knownTap.evidenceId)) return;
    const refusal = this.undoRefusal(goal, card);
    if (refusal) throw new Error(refusal);
    const tap = card.knownTap!;
    const claimId = card.claimIds[0]!;
    const rt = this.rt(chatId);
    const followUp = (input: JobInput) => (input.type === "next" || input.type === "continue") && input.fromCard === cardId;
    const pending = rt.queue.some((q) => followUp(q.input)) || (rt.running !== null && followUp(rt.running.input));
    const failed = !pending && this.repo.unresolvedInput(chatId) !== null && followUp(this.repo.unresolvedInput(chatId) as JobInput);
    if (pending) this.supersede(chatId);
    transaction(this.repo.db, () => {
      this.repo.revokeEvidence(tap.evidenceId);
      if (tap.createdSchedule) this.repo.unscheduleIfUnverified(claimId);
      const now = this.repo.goal(goal.id)!;
      if (pending || failed) {
        // A failed or stopped follow-up isn't offered for Retry any more.
        if (failed) this.repo.retireFailedJobs(chatId);
        // Teach: no cursor, so plan order puts the claim back before anything that rests on it.
        if (now.stage === "teach") this.repo.updateGoal(now.id, { currentClaimId: null });
        if (now.stage === "measure" || now.stage === "teach") this.enqueue(chatId, { type: "continue" });
        return;
      }
      this.repairOpenCard(chatId);
    });
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
  }

  /**
   * After a tap is undone (here, or from the Plan): an open card that went stale with it is retired and the next step
   * queued. One a running job showed is left to that job's own commit, so nothing is queued twice.
   */
  repairOpenCard(chatId: string): void {
    const open = this.repo.openCard(chatId);
    if (!open || !this.isStaleCard(chatId, open)) return;
    const running = this.runtimes.get(chatId)?.running;
    if (running && (running.askedCardId === open.id || this.repo.messagesForJob(chatId, running.jobId).some((m) => m.parts.some((p) => p.type === "card" && p.card.id === open.id)))) return;
    this.repo.removeCard(chatId, open.id);
    const stage = this.stageOf(this.mustChat(chatId));
    if (!running && (stage === "measure" || stage === "teach")) this.enqueue(chatId, { type: "continue" });
  }

  /**
   * Instruments: what happened to a card on screen. Never read to decide a step, except the resume cue: on `returned`,
   * an unanswered check, seen before and untouched for 30 minutes, is eligible, and every other eligible return shows the
   * cue (so returns with and without it can be compared).
   */
  cardEvent(chatId: string, cardId: string, event: CardEvent, duringFinishing?: boolean): { cue: boolean } {
    const found = this.repo.findCard(chatId, cardId);
    if (!found) return { cue: false };
    if (event !== "returned") {
      this.repo.insertCardEvent(chatId, cardId, event, duringFinishing ? { duringFinishing: true } : null);
      return { cue: false };
    }
    const card = found.card;
    const events = this.repo.cardEvents(cardId);
    const lastAt = events.at(-1)?.at ?? null;
    const eligible =
      card.kind === "check" &&
      card.answer === null &&
      this.openCardId(chatId) === cardId &&
      events.some((e) => e.event === "exposed") &&
      lastAt !== null &&
      Date.now() - Date.parse(lastAt) >= RESUME_AFTER_MS;
    const cue = eligible && this.repo.countEligibleReturns() % 2 === 0;
    this.repo.insertCardEvent(chatId, cardId, "returned", { eligible, cue });
    return { cue };
  }

  /**
   * Measuring ends (nothing left open, the question budget spent, or skipped): the plan is next. If every target was
   * settled in writing along the way, the goal is reached right here. A tree goal's milestone goes straight on to
   * teaching (true: the caller queues it), or is reached here.
   */
  private finishMeasuring(goalId: string, chatId: string, text?: string): boolean {
    const d = deriveGoal(this.repo, goalId, null)!;
    if (isTreeGoal(d.goal) && d.milestone) {
      if (targetHeld(d.states)) {
        this.milestoneReached(d.goal, chatId);
        return false;
      }
      this.repo.setMilestone(goalId, d.milestone.id, { measuredAt: nowIso() });
      this.repo.insertMessage(chatId, "system", [{ type: "notice", tone: "progress", text: text ?? "That's where you are. Teaching starts from there." }]);
      return true;
    }
    if (goalDone(d.states)) {
      this.repo.updateGoal(goalId, { stage: "done", currentClaimId: null });
      this.repo.insertMessage(chatId, "system", [{ type: "notice", tone: "progress", text: "Goal reached." }]);
      return false;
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
    return false;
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
      const m = this.milestoneSpec(goalId, plan.probe);
      return `${plan.probeByReport ? "They reported knowing a part of this goal target, so it's worth a written probe." : "Their answers so far show they can likely reach this goal target."} Ask its written probe now: one fresh case that needs the idea itself, answered in their own words (ask, kind "probe", claimIds ["${plan.probe}"], no choices, with a modelSolution). Don't name the idea or hint at it.${m ? ` ${milestoneRubric(m)}` : ""}\n${formatClaims([line])}`;
    }
    if (plan.next) {
      return `Ask the next "Where you are" question about this claim alone (ask, kind "measure", claimIds ["${plan.next.claimId}"]):\n${formatClaims([lines.get(plan.next.claimId)!])}`;
    }
    return "Measuring is complete. Don't ask anything, and don't describe what comes next: Lati takes it from here.";
  }

  private isTarget(goalId: string, claimId: string): boolean {
    return this.repo.goalClaims(goalId).some((r) => r.claimId === claimId && r.role === "target");
  }

  /** A tree goal's milestone or final task: reached only by its own written answers. */
  private isTreeTarget(goalId: string, claimId: string): boolean {
    const goal = this.repo.goal(goalId);
    return !!goal && isTreeGoal(goal) && this.isTarget(goalId, claimId);
  }

  /** A tree goal's milestone (not the final task): its skill and preview lines, which its probe and check are graded on. */
  private milestoneSpec(goalId: string, claimId: string): { canDo: string; preview: string[] } | null {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal) || claimId === goal.capstoneClaimId) return null;
    const m = goal.outline!.milestones.find((x) => x.claimId === claimId);
    return m ? { canDo: m.canDo, preview: m.preview } : null;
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
      if (isTreeGoal(goal) && goal.currentMilestoneId) {
        this.repo.setMilestone(goal.id, goal.currentMilestoneId, { measureFrom: nowIso() });
        if (this.finishMeasuring(goal.id, goal.chatId, "Skipped the questions: this milestone starts from the basics.")) this.enqueue(goal.chatId, { type: "continue" });
        return;
      }
      this.repo.setGoalMeasureFrom(goal.id, nowIso());
      this.finishMeasuring(goal.id, goal.chatId, "Skipped the questions: your plan starts from the basics. Mark anything you already know.");
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /**
   * Before teaching: change the scope. The old draft (and what was measured against it) goes. A mapped goal goes back
   * to picking its areas (same subject, nothing picked, a new card), and `text`, if any, goes to the scope step; a goal
   * from before areas is mapped from scratch.
   */
  rescope(goalId: string, text: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal) throw new Error("Goal not found.");
    // A tree goal is reshaped in the chat before Start, and by adding or dropping milestones after.
    if (goal.outline) throw new Error("Change this goal's outline in the chat, or add and drop milestones in the plan.");
    if (goal.stage !== "measure" && goal.stage !== "plan") throw new Error("The scope can change only before teaching starts.");
    if (!text.trim()) throw new Error("Say what to change.");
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
      this.repo.updateGoal(goal.id, { checkDue: null });
      {
        const message = this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Change of scope: ${text}` }]);
        // A fresh tutor session when the redraft starts (a side question finishing first can't hand it the old one).
        const jobId = this.enqueue(goal.chatId, { type: "message", text: `Change of scope: ${text}`, messageId: message.id, fresh: true });
        this.repo.setMessageJob(message.id, jobId);
      }
    });
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /**
   * Ideas were deleted from the map (`touched`: chats whose waiting card went with them). Every open goal checks its
   * step: a card or a claim being taught that left the path (say, its only link to the target was deleted) goes, and
   * the step moves on. A practice session whose problem went gets the next one.
   */
  ideasDeleted(touched: readonly string[]): void {
    for (const chat of this.repo.listChats()) {
      if (this.rt(chat.id).running || this.queued(chat.id) > 0) continue;
      if (chat.kind === "practice") {
        // Only today's session on those ideas carries on; older ones just lost the dead card, quietly (no tutor
        // turn, no notice, and they keep their place in the sidebar).
        if (this.practiceEnded(chat.id)) {
          this.repo.retireFailedJobs(chat.id, "practice");
          continue;
        }
        const focus = this.repo.chat(chat.id)?.focus ?? null;
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        if (this.repo.practiceChatSince(midnight.toISOString(), focus)?.id !== chat.id) continue;
        if (touched.includes(chat.id) && !this.openCard(chat.id) && this.practiceClaims(chat.id).length > 0) this.enqueue(chat.id, { type: "next" });
        continue;
      }
      const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
      if (!goal || (goal.stage !== "measure" && goal.stage !== "teach")) continue;
      let moved = touched.includes(chat.id);
      const open = this.repo.openCard(chat.id);
      if (open && this.isStaleCard(chat.id, open)) {
        this.repo.removeCard(chat.id, open.id);
        moved = true;
      }
      const current = goal.currentClaimId;
      if (goal.stage === "teach" && current && !this.isProbeStep(goal.id, current, null)) {
        const { states, edges } = this.goalState(goal.id, null);
        if (!planOrder(states, edges).includes(current)) {
          this.repo.updateGoal(goal.id, { currentClaimId: null });
          moved = true;
        }
      }
      if (moved && !this.openCard(chat.id)) this.enqueue(chat.id, { type: "continue" });
    }
  }

  /**
   * The learner set aside, or marked known, the claim being taught. Its open
   * card is retired and the next claim starts. If a job is running, its next
   * card on that claim is refused (see toolAsk) and Continue picks up after.
   */
  claimRetired(chatId: string, claimId: string): void {
    const open = this.repo.openCard(chatId);
    const goalId = this.repo.chat(chatId)?.goalId;
    // A target set aside or marked known has no check due any more.
    if (goalId && this.repo.goal(goalId)?.checkDue === claimId) this.repo.updateGoal(goalId, { checkDue: null });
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
    if (card.kind === "probe") {
      // A probe the running job just showed: its own pending writes (say, the "too easy" grade it rests on) vouch for it.
      const running = this.runtimes.get(chatId)?.running;
      const own = running && running.askedCardId === card.id ? running.jobId : null;
      return !this.isProbeStep(goalId, card.claimIds[0]!, own, card.id);
    }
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
    // Its ideas were deleted: there's no next problem to ask for.
    if (this.practiceEnded(chatId)) return;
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
      // Marked now, so a quit before the step unwinds still doesn't bring it back as a Retry.
      this.repo.updateJob(rt.running.jobId, { error: "superseded" });
      this.stopTurn(rt.running, "superseded");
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
    if (rt.running) this.stopTurn(rt.running, "stopped");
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
    if (rt.running) this.stopTurn(rt.running, "stopped");
    else this.runtimes.delete(chatId);
  }

  /** This job was told to stop (or the learner moved on): its interrupt may not have landed yet. */
  private isStopping(ctx: JobCtx): boolean {
    const running = this.runtimes.get(ctx.chat.id)?.running;
    return running?.jobId === ctx.jobId && running.stopping !== null;
  }

  /**
   * Interrupts a job's turn (closing its Claude Code process). Moving on wins over a plain Stop. The interrupt runs
   * after the caller returns (Effect would otherwise unwind the job, and start the next, inside the caller's own
   * call), so whatever the caller does next (say, dropping waiting side questions) comes first.
   */
  private stopTurn(running: NonNullable<ChatRuntime["running"]>, why: "stopped" | "superseded"): void {
    if (running.stopping !== "superseded") running.stopping = why;
    const turn = running.turn;
    if (turn) Effect.runFork(Effect.yieldNow.pipe(Effect.andThen(Fiber.interrupt(turn))));
  }

  private shuttingDown = false;

  /** Jobs being retired right now (the learner moved on): if that throws, the crash path keeps them retired. */
  private retiring = new Set<string>();

  /** Set once Lati closes for good (the database goes): a called-off quit can't resume after that. */
  private closed = false;

  /** Lati is closing for good: nothing resumes after this. */
  close(): void {
    this.closed = true;
  }

  // ─── Quick questions ("Ask") ─────────────────────────────────────────────
  // A card's own small chat, answered by the quick model. It runs beside the tutor, never in its queue, and never
  // touches the lesson: the learner's questions only travel with the card's answer.

  /** Answers being written, by card: the fiber and the text so far. */
  private asideRuns = new Map<string, { fiber: Fiber.Fiber<void>; text: string }>();

  aside(chatId: string, cardId: string): AsideView {
    const run = this.asideRuns.get(cardId);
    return { messages: this.repo.asides(chatId, cardId), running: run !== undefined, streaming: run?.text ?? "" };
  }

  askAside(chatId: string, cardId: string, question: string): void {
    if (this.closed || this.shuttingDown) throw new Error("Lati is closing.");
    const chat = this.mustChat(chatId);
    const found = this.repo.findCard(chatId, cardId);
    if (!found) throw new Error("That card no longer exists.");
    if (this.asideRuns.has(cardId)) throw new Error("Wait for the answer to your last question.");
    const history = this.repo.asides(chatId, cardId);
    if (history.filter((m) => m.role === "user").length >= MAX_ASIDE_HISTORY) throw new Error("That's a lot of questions on one card: ask the tutor in the chat instead.");
    const { card } = found;
    const open = card.answer === null || (card.kind === "problem" && card.verdict === null);
    const prompt = asideJob({
      card: this.openCardInfo(chat, card),
      lesson: this.lessonBefore(chatId, found.message, cardId),
      answered:
        !open && card.answer
          ? {
              answer: card.answer.knownAlready
                ? "(they said they already know this idea, so it was skipped)"
                : card.answer.dontKnow
                  ? "I don't know"
                  : [card.answer.choice, card.answer.text, card.answer.reasoning].filter((x) => x && x.trim()).join(" · ") || "(no text)",
              verdict: card.verdict,
              feedback: card.feedback,
              // The answer key only once it's graded: an answer still waiting for its grade mustn't be told it.
              solution: card.verdict !== null ? card.modelSolution : null,
            }
          : null,
      history: history.flatMap((m) => (m.role === "error" ? [] : [{ role: m.role, text: m.text }])),
      question,
    });
    this.repo.insertAside(chatId, cardId, "user", question);
    const changed = () => this.deps.emit({ type: "aside.changed", chatId, cardId });
    const settings = this.deps.settings();
    const blocks: string[] = [];
    let current = "";
    let unsent = false;
    const shown = () => [...blocks, current].filter((t) => t.trim()).join("\n\n");
    const work = Effect.gen({ self: this }, function* () {
      const cwd = path.join(this.deps.sessionsDir, chatId);
      mkdirSync(cwd, { recursive: true });
      const env = yield* this.deps.env();
      const sendDelta = Effect.sync(() => {
        const run = this.asideRuns.get(cardId);
        if (!unsent || !run) return;
        unsent = false;
        run.text = shown();
        this.deps.emit({ type: "aside.delta", chatId, cardId, text: run.text });
      });
      yield* Effect.forkScoped(sendDelta.pipe(Effect.repeat(Schedule.spaced(DELTA_EVERY))));
      yield* this.deps.provider
        .runTurn({ cwd, resumeSessionId: null, systemPrompt: HELPER_PROMPT, prompt, ...turnModel(settings, "quick"), tools: [], env, noWeb: true, ephemeral: true })
        .pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (event.type === "text-delta") {
                current += event.text;
                unsent = true;
              } else if (event.type === "text") {
                blocks.push(event.text);
                current = "";
                unsent = true;
              } else if (event.type === "barrier") {
                event.ack();
              }
            }),
          ),
        );
    });
    const program = Effect.scoped(work).pipe(
      Effect.timeoutOrElse({ duration: settings.provider === "antigravity" ? SLOW_ASIDE_LIMIT : ASIDE_LIMIT, orElse: () => Effect.fail(new ProviderFailure({ failure: "stalled", message: "The helper took too long to answer. Ask again." })) }),
      Effect.exit,
      Effect.flatMap((exit) =>
        Effect.sync(() => {
          this.asideRuns.delete(cardId);
          // Interrupted: Lati is quitting, so nothing more is written.
          if (Exit.hasInterrupts(exit)) return;
          // The chat may have been deleted meanwhile (its asides went with it).
          if (!this.repo.chat(chatId)) return;
          const text = shown().trim();
          if (Exit.isSuccess(exit) && text) this.repo.insertAside(chatId, cardId, "helper", text);
          else if (Exit.isSuccess(exit)) this.repo.insertAside(chatId, cardId, "error", "The helper didn't answer. Ask again.");
          else {
            const failure = Option.getOrUndefined(Exit.findErrorOption(exit));
            this.repo.insertAside(chatId, cardId, "error", failure?.message?.trim() || "The helper hit an error. Ask again.");
          }
          changed();
        }),
      ),
    );
    // Registered before it starts, so a second question can't slip in; it runs on a later tick, outside the caller.
    const fiber = Effect.runFork(Effect.yieldNow.pipe(Effect.andThen(program)));
    this.asideRuns.set(cardId, { fiber, text: "" });
    changed();
  }

  /** The tutor's text that led up to a card: its own message's text before it, or the tutor message before that. */
  private lessonBefore(chatId: string, message: Message, cardId: string): string {
    const before: string[] = [];
    for (const part of message.parts) {
      if (part.type === "card" && part.card.id === cardId) break;
      if (part.type === "text") before.push(part.text);
    }
    if (before.join("").trim()) return before.join("\n\n");
    const messages = this.repo.visibleMessages(chatId);
    const at = messages.findIndex((m) => m.id === message.id);
    for (let i = at - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.role !== "tutor") continue;
      return m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");
    }
    return "";
  }

  /** If a quit was called off after shutdown(), start draining again. */
  resume(): void {
    if (!this.shuttingDown || this.closed) return;
    this.shuttingDown = false;
    for (const chatId of this.runtimes.keys()) this.startWorker(chatId);
  }

  /** A turn or an Ask running: quitting stops them first. */
  anyRunning(): boolean {
    return [...this.runtimes.values()].some((rt) => rt.running) || this.asideRuns.size > 0;
  }

  /** Anything running or queued anywhere, Asks included: the provider can't be switched or signed out under it. */
  anyBusy(): boolean {
    return [...this.runtimes.values()].some((rt) => rt.running || rt.queue.length > 0) || this.asideRuns.size > 0;
  }

  /**
   * On quit: stops running turns and waits (up to `timeoutMs`) for every worker to finish the job it's on, recording it as
   * stopped. Queued jobs stay for the next launch. True when every worker finished in time.
   */
  async shutdown(timeoutMs = 2000): Promise<boolean> {
    this.shuttingDown = true;
    for (const rt of this.runtimes.values()) if (rt.running) this.stopTurn(rt.running, "stopped");
    // Quick-helper answers stop too (deferred, like a turn's interrupt: finalizers run outside this call).
    const asides = [...this.asideRuns.values()].map((run) => run.fiber);
    for (const fiber of asides) Effect.runFork(Effect.yieldNow.pipe(Effect.andThen(Fiber.interrupt(fiber))));
    const workers = [...this.runtimes.values()].flatMap((rt) => (rt.worker?.fiber ? [rt.worker.fiber] : [])).concat(asides);
    const done = await Effect.runPromise(Fiber.awaitAll(workers).pipe(Effect.timeoutOption(timeoutMs)));
    return Option.isSome(done);
  }

  retry(chatId: string): void {
    const next = this.resumable(chatId);
    if (!next) return;
    transaction(this.repo.db, () => {
      const jobId = this.enqueue(chatId, next.input);
      // A retried message belongs to the retry: what it settles counts once that job is done.
      if (next.input.type === "message" && next.input.messageId) this.repo.setMessageJob(next.input.messageId, jobId);
    });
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
    for (const chatId of this.runtimes.keys()) this.startWorker(chatId);
  }

  /**
   * Goals finished before clicks stopped counting as known, whose targets were never reached in writing (or by "I know
   * this") at the time: they go back to "Where you are", from scratch. Goals finished properly stay done, even if
   * Practice later shows something slipping. Idempotent: a reopened goal isn't done.
   */
  private reopenClickClosedGoals(): void {
    for (const goalId of this.repo.goalIds()) {
      const goal = this.repo.goal(goalId);
      // A tree goal closes only in writing (its final task) or by Wrap up: it's never reopened.
      if (!goal || goal.stage !== "done" || goal.outline || !this.repo.chat(goal.chatId)) continue;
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
    this.startWorker(chatId);
    return jobId;
  }

  /**
   * The chat's worker: runs its queue, one job at a time, until it's empty (or Lati is quitting). It starts after a
   * yield, so outside any transaction the caller holds. Each job is taken off the queue and set up in one synchronous
   * step, so the chat is never seen as idle in between.
   */
  private startWorker(chatId: string): void {
    const rt = this.runtimes.get(chatId);
    if (!rt || rt.worker || rt.queue.length === 0 || this.shuttingDown) return;
    // The worker's own mark, set before it can run: a worker that ends at once (nothing to run) clears only its mark,
    // never a newer worker's.
    const mark: { fiber: Fiber.Fiber<void> | null } = { fiber: null };
    rt.worker = mark;
    const fiber = Effect.runFork(
      Effect.gen({ self: this }, function* () {
        while (rt.queue.length > 0 && !this.shuttingDown && this.runtimes.get(chatId) === rt) {
          // Each job starts on a later tick: outside any transaction the caller holds, and never inside the call that
          // ended the job before it.
          yield* Effect.yieldNow;
          if (rt.queue.length === 0 || this.shuttingDown || this.runtimes.get(chatId) !== rt) break;
          const next = rt.queue.shift()!;
          yield* Effect.suspend(() => {
            const job = this.prepareJob(chatId, next);
            return job ? this.runJob(chatId, job) : Effect.void;
          }).pipe(Effect.catchCause((cause) => Effect.sync(() => this.jobCrashed(chatId, next.jobId, cause))));
        }
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (rt.worker !== mark) return;
            rt.worker = null;
            // Something queued while it was finishing.
            this.startWorker(chatId);
          }),
        ),
      ),
    );
    mark.fiber = fiber;
  }

  /** The chat was deleted while a job ran: forget it, and its tutor's folder (it may have written there while stopping). */
  private forgetDeleted(chatId: string): void {
    this.runtimes.delete(chatId);
    try {
      rmSync(path.join(this.deps.sessionsDir, chatId), { recursive: true, force: true });
    } catch (error) {
      console.warn("[lati] couldn't remove a deleted chat's folder", error);
    }
  }

  /**
   * A job that broke Lati's own code (not a provider failure): logged, closed as failed with a notice, and the chat
   * freed, so it doesn't sit "running" until a restart.
   */
  private jobCrashed(chatId: string, jobId: string, cause: Cause.Cause<unknown>): void {
    console.error("[lati] job crashed", Cause.pretty(cause));
    const wasRetiring = this.retiring.delete(jobId);
    const rt = this.runtimes.get(chatId);
    if (rt?.running?.jobId === jobId) rt.running = null;
    // Deleted meanwhile: the same cleanup as a job that ends after its chat went.
    if (!this.repo.chat(chatId)) {
      this.forgetDeleted(chatId);
      return;
    }
    // The learner had moved on from it, and retiring it failed: it's still retired, never offered for Retry.
    if (wasRetiring) {
      try {
        transaction(this.repo.db, () => {
          this.repo.discardJob(jobId, "cancelled", "superseded");
          this.repo.setProviderSession(chatId, null);
        });
      } catch (error) {
        console.error("[lati] couldn't record a retired step", error);
      }
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId });
      return;
    }
    // Already settled (committed, stopped or failed, and the error came after, say in a notification): it stands as
    // recorded, with its own notice.
    const status = this.repo.jobStatus(jobId);
    if (status !== "running" && status !== "queued") {
      this.deps.emit({ type: "graph.changed" });
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId });
      return;
    }
    try {
      transaction(this.repo.db, () => {
        this.repo.discardJob(jobId, "failed", "Lati hit an error running this step.");
        this.stripJobCards(chatId, jobId);
        this.repo.setProviderSession(chatId, null);
        this.repo.insertMessage(chatId, "system", [{ type: "notice", tone: "warning", text: "Lati hit an error running this step. Retry it." }]);
      });
    } catch (error) {
      console.error("[lati] couldn't record a crashed job", error);
    }
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId });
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
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    if (goal && isTreeGoal(goal)) {
      // Started: messages are side questions, except "add milestones"; each milestone drafts its branch, measures and
      // teaches in turn (its step is the goal's stage as read); paused and done run nothing.
      if (input.type === "outline") return goal.stage === "done" ? null : "scope";
      if (input.type === "message") return "chat";
      switch (goal.stage) {
        case "draft":
          return input.type === "expand" || input.type === "continue" ? "draft" : null;
        case "measure":
          return input.type === "expand" ? null : "measure";
        case "teach":
          return input.type === "expand" ? null : "teach";
        default:
          return null;
      }
    }
    const stage = goal?.stage ?? null;
    switch (stage) {
      case "draft":
        // Before Start: the outline is written, and the learner's messages shape it (or are answered).
        return input.type === "start" || input.type === "message" || input.type === "continue" ? "scope" : null;
      case "measure":
        return input.type === "message" ? "chat" : "measure";
      case "teach":
        return input.type === "message" ? "chat" : "teach";
      case "plan":
        return input.type === "message" ? "chat" : null;
      case "done":
        return input.type === "message" ? "chat" : null;
      default:
        return null;
    }
  }

  /**
   * Takes a queued input up: works out its job (or closes it quietly when there's nothing to run any more), and marks
   * it running. Synchronous, so nothing can slip in between.
   */
  private prepareJob(chatId: string, { input, jobId }: { input: JobInput; jobId: string }): { ctx: JobCtx; input: JobInput; systemPrompt: string } | null {
    const chat = this.repo.chat(chatId);
    if (!chat) return null;
    // Nothing to run for this input (any more): close its queued row quietly.
    const skip = () => {
      this.repo.updateJob(jobId, { status: "done" });
      return null;
    };
    const kind = this.jobKindFor(chat, input);
    if (!kind) return skip();
    // A milestone that's no longer the current one (switched, dropped) or already drafted; an outline that changed.
    const goalNow = chat.goalId ? this.repo.goal(chat.goalId) : null;
    if (input.type === "expand" && (goalNow?.currentMilestoneId !== input.milestoneId || this.milestoneRow(goalNow.id, input.milestoneId)?.expanded)) return skip();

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
        return null;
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
    rt.running = { jobId, state: { id: jobId, chatId, kind, status: "running", activity: "Thinking", error: null }, turn: null, stopping: null, input, askedCardId: null };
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
      touchedClaims: new Map(),
      messageId: null,
      parts: [],
      pendingOutline: null,
      planChange: null,
      nextInputs: [],
      fromStart: input.type === "start",
      stuck: false,
      stuckBy: null,
      capstoneRubric: null,
      // An outline turn's text shows only if it wrote no outline (an answer or a question); a draft's notes before the tree never.
      holdText: kind === "scope" || kind === "draft",
      heldText: [],
      checkStep: false,
      repairOf: null,
      stepReason: null,
      optInSource: null,
      optInProbe: null,
      optInSources: [],
      continueNote: input.type === "continue" ? (input.note ?? null) : null,
      firstText: false,
      turn: 1,
      askingCheck: false,
    };

    if (kind === "teach" && chat.goalId) {
      const step = this.currentTeachStep(chat.goalId, answered);
      ctx.currentClaimId = step?.claimId ?? null;
      ctx.stepKind = step?.kind ?? "teach";
      ctx.stepReason = step?.reason ?? null;
      ctx.optInSource = step?.source ?? null;
      // A target taught in the step before: this step only asks its check (its text is dropped).
      const due = this.repo.goal(chat.goalId)?.checkDue ?? null;
      if (!answered && due && due === ctx.currentClaimId && ctx.stepKind === "teach") {
        ctx.checkStep = true;
        ctx.holdText = true;
      }
    }

    return { ctx, input, systemPrompt };
  }

  /**
   * Runs a prepared job: its tutor turns (with follow-ups for a missing tool) in a fiber of their own, which Stop or
   * moving on interrupts, then commits what the job wrote or discards it.
   */
  private runJob(chatId: string, job: { ctx: JobCtx; input: JobInput; systemPrompt: string }): Effect.Effect<void> {
    const { ctx, input, systemPrompt } = job;
    const turns = Effect.gen({ self: this }, function* () {
      // A throw here is a defect: finishJob reports its message.
      let prompt = this.jobText(ctx, input);
      for (let turn = 1; turn <= MAX_TURNS_PER_JOB; turn++) {
        // Stopped (the interrupt lands on a later tick): no follow-up turn starts meanwhile.
        if (this.isStopping(ctx)) return yield* Effect.interrupt;
        ctx.turn = turn;
        this.repo.updateJob(ctx.jobId, { turns: turn });
        yield* this.turn(ctx, systemPrompt, prompt);
        const missing = this.missingTools(ctx);
        if (missing.length === 0) return;
        if (turn === MAX_TURNS_PER_JOB) {
          return yield* new ProviderFailure({
            failure: "validation_error",
            message: `The tutor didn't finish this step (it never called ${missing.join(", ")}). Retry, or rephrase in chat.`,
          });
        }
        prompt = missingToolFollowUp(missing.join(" and "), this.followUpNotes(ctx, missing));
      }
    });
    return Effect.gen({ self: this }, function* () {
      const running = this.rt(chatId).running!;
      const fiber = yield* Effect.forkChild(turns);
      running.turn = fiber;
      // A Stop that came while the job was being set up.
      if (running.stopping) yield* Fiber.interrupt(fiber);
      const exit = yield* Fiber.await(fiber);
      this.finishJob(chatId, ctx, exit);
    });
  }

  /** After the turns: the job's writes are committed, or discarded (stopped, moved on from, or failed). */
  private finishJob(chatId: string, ctx: JobCtx, exit: Exit.Exit<void, ProviderFailure>): void {
    const rt = this.rt(chatId);
    const jobId = ctx.jobId;
    const kind = ctx.kind;
    let failure: string | null = null;
    // The step's work is done: its card is shown and nothing else is owed (a card ends the turn; text after it is
    // dropped). Kept, grade and card alike, if only the turn's ending failed or was stopped; the next step starts a
    // fresh session, since this one stopped mid-turn.
    let salvaged = false;
    const finished = ctx.askedCard && this.missingTools(ctx).length === 0;
    // A defect is a bug in Lati: never kept.
    const isDefect = Exit.isFailure(exit) && !Exit.hasInterrupts(exit) && Option.isNone(Exit.findErrorOption(exit));
    const running = rt.running;
    rt.running = null;
    const stopped = running?.stopping ?? null;
    if (Exit.isFailure(exit) && Exit.hasInterrupts(exit) && !stopped) {
      // Interrupted, but not by Stop or moving on: nothing to commit, and Retry runs it again.
      failure = "This step was cut short. Retry it.";
    } else if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit)) {
      const error = Exit.findErrorOption(exit);
      if (Option.isSome(error)) failure = error.value.message || "This step failed. Retry it.";
      else {
        const defect = Cause.squash(exit.cause);
        failure = (defect instanceof Error ? defect.message : String(defect)) || "This step failed. Retry it.";
      }
      // The provider failed after the step's work was done: say the API went quiet on the request that only ends the
      // turn. The step is kept (below).
      if (!isDefect && !stopped && finished) {
        console.warn("[lati] the tutor's turn failed after its card was shown; keeping the step", failure);
        failure = null;
        salvaged = true;
      }
    }
    // Stopped (or Lati quit) while the turn was only ending: kept too, so Stop on a hung "Finishing up" loses nothing.
    // Stop wins over an error the provider sent meanwhile.
    if (stopped === "stopped" && finished && !isDefect) {
      failure = null;
      salvaged = true;
    }
    if (!this.repo.chat(chatId)) {
      this.repo.discardJob(jobId, "cancelled", null);
      this.forgetDeleted(chatId);
      return;
    }
    // An outline turn that wrote no outline answered the learner (or asked them something): show it. Saved here, and
    // announced with everything else at the end (a renderer error can't turn this step into a failure); dropped when
    // the learner moved on.
    if (failure === null && stopped !== "superseded" && kind === "scope" && !ctx.pendingOutline) {
      for (const text of ctx.heldText) this.appendPart(ctx, { type: "text", text }, false);
    }
    // Each way out is one transaction: the job is fully settled, or (if it throws) still running, for jobCrashed.
    const discard = (status: "cancelled" | "failed", message: string | null, notice: MessagePart) =>
      transaction(this.repo.db, () => {
        this.repo.discardJob(jobId, status, message);
        // Cards from a discarded job point at writes that no longer exist; the
        // provider session also remembers them, so the next job starts fresh.
        this.stripJobCards(chatId, jobId);
        this.repo.setProviderSession(chatId, null);
        this.repo.insertMessage(chatId, "system", [notice]);
      });
    // Stop/quit wins over any error the CLI sent while shutting down (the watchdogs fail the turn, they don't stop it).
    if (stopped === "superseded") {
      this.retiring.add(jobId);
      const retire = (withMessages: boolean) =>
        transaction(this.repo.db, () => {
          this.repo.discardJob(jobId, "cancelled", "superseded");
          // The learner moved on: what this step half-wrote goes too, cards and text alike.
          if (withMessages) for (const m of this.repo.messagesForJob(chatId, jobId)) this.repo.deleteMessage(m.id);
          this.repo.setProviderSession(chatId, null);
        });
      try {
        retire(true);
      } catch (error) {
        // Its leftovers wouldn't go: it's still retired (never offered for Retry), and they're logged.
        console.error("[lati] couldn't remove a retired step's messages", error);
        retire(false);
        // Its cards point at writes that are gone: strip them if that works (its text is hidden from view and recap).
        try {
          this.stripJobCards(chatId, jobId);
        } catch (stripError) {
          console.error("[lati] couldn't strip a retired step's cards", stripError);
        }
      }
      this.retiring.delete(jobId);
    } else if (stopped === "stopped" && !salvaged) {
      discard("cancelled", null, {
        type: "notice",
        tone: "info",
        text: this.shuttingDown ? "Stopped when Lati quit. Retry to run this step again." : "Stopped. Retry to run this step again.",
      });
    } else if (failure !== null) {
      discard("failed", asErrorText(failure), { type: "notice", tone: "warning", text: failure });
    } else {
      try {
        this.repo.commitJob(
          jobId,
          () => {
            // Only a turn that broke off leaves its session mid-turn (one that ended as Stop came keeps it).
            if (salvaged && !Exit.isSuccess(exit)) this.repo.setProviderSession(chatId, null);
            this.afterCommit(ctx);
          },
          () => this.checkBeforeCommit(ctx),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : `Couldn't save this step: ${String(error)}`;
        discard("failed", asErrorText(message), { type: "notice", tone: "warning", text: message });
      }
      // Saved: what follows (the next step queued) can't undo it. A step kept on Stop queues nothing (say its card was
      // set aside meanwhile): the learner stopped, and Continue is there for them.
      if (this.repo.jobStatus(jobId) === "done" && ctx.askedCard) this.repo.insertJobEvent(chatId, jobId, "card_answerable");
      if (this.repo.jobStatus(jobId) === "done" && stopped !== "stopped") {
        for (const input of ctx.nextInputs) this.enqueue(chatId, input);
        if (ctx.continueAfter) this.enqueue(chatId, { type: "continue" });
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
    // A practice session with nothing to ask gets no tutor turn: its ideas were deleted (the chat says so), or none
    // is practicable right now (say, an "I know this" was undone).
    if (kind === "practice" && this.practiceEnded(chat.id)) {
      this.repo.retireFailedJobs(chat.id, "practice");
      return true;
    }
    if (kind === "practice" && this.practiceClaims(chat.id).length === 0) {
      const text = "Nothing here to practice right now: an idea comes to Practice once you've learned it.";
      if (!this.repo.messages(chat.id).some((m) => m.parts.some((p) => p.type === "notice" && p.text === text))) this.notice(chat.id, "info", text);
      return true;
    }
    if (!chat.goalId || (kind !== "measure" && kind !== "teach")) return false;
    const { states, edges } = this.goalState(chat.goalId, null);
    if (kind === "measure" && this.plan(chat.goalId, null).done) {
      if (this.finishMeasuring(chat.goalId, chat.id)) this.enqueue(chat.id, { type: "continue" });
      this.deps.emit({ type: "chats.changed" });
      this.deps.emit({ type: "chat.changed", chatId: chat.id });
      return true;
    }
    if (kind === "teach" && planOrder(states, edges).length === 0) {
      const goal = this.repo.goal(chat.goalId)!;
      if (isTreeGoal(goal)) {
        // The milestone (or the final task) holds already: reached. Anything else (it was set aside) just pauses.
        if (targetHeld(states)) this.milestoneReached(goal, chat.id);
        else {
          // Not reachable by the rules (milestones are never set aside, only dropped): logged, and the goal pauses.
          console.warn("[lati] a tree goal's milestone had nothing left to teach without being reached", goal.id);
          this.repo.updateGoal(goal.id, { currentMilestoneId: null, currentClaimId: null, checkDue: null });
        }
        this.deps.emit({ type: "chats.changed" });
        this.deps.emit({ type: "chat.changed", chatId: chat.id });
        return true;
      }
      this.repo.updateGoal(chat.goalId, { stage: "done", currentClaimId: null });
      const aside = setAsideCount(states, edges);
      this.notice(chat.id, "progress", aside > 0 ? `Goal reached, with ${aside} still to crack.` : "Goal reached: you already hold everything it needs.");
      return true;
    }
    return false;
  }

  /**
   * A practice session limited to ideas that have all been deleted from the map: it's over. The chat shows that from
   * this flag (no message, so an old session keeps its place in the sidebar); there's no next problem and no Retry.
   */
  practiceEnded(chatId: string): boolean {
    const chat = this.repo.chat(chatId);
    return chat?.kind === "practice" && !!chat.focus && chat.focus.length > 0 && chat.focus.every((id) => !this.repo.claim(id));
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
    // Drafting ends by asking the first "Where you are" question, so it follows Measure's rules too. Mapping the
    // subject is the first part of drafting.
    if (kind === "draft") return ["core", "draft", "measure"];
    if (kind === "scope") return ["core", "draft"];
    return ["core", kind as PromptId];
  }

  /**
   * Teach, turn 1 after a graded check or probe: the lesson's turn. Its check waits for the next turn, so it can't be
   * asked before the lesson is on screen (the tutor's habit after a grade is to go straight to the next card).
   */
  private lessonTurn(ctx: JobCtx): boolean {
    return ctx.kind === "teach" && ctx.turn === 1 && !ctx.checkStep && (ctx.answered?.kind === "check" || ctx.answered?.kind === "probe");
  }

  /** What a follow-up turn adds to "call it now": the claim, and after a post-grade lesson, how to ask its check. */
  private followUpNotes(ctx: JobCtx, missing: string[]): string[] {
    ctx.askingCheck = false;
    if (ctx.kind !== "teach" || !ctx.goalId || !ctx.currentClaimId) return [];
    // Before its grade, the step may still move to another claim: the grade's reply names it.
    if (missing.includes("grade")) return [];
    const line = this.goalState(ctx.goalId, ctx.jobId).lines.get(ctx.currentClaimId);
    const claim = !line
      ? ""
      : ctx.checkStep
        ? `The target to check (ask kind "check", no choices; put the facts the task needs in \`material\`):\n${formatClaims([line])}`
        : ctx.stepKind === "probe"
          ? `The claim to probe (ask kind "probe", with no teaching first):\n${formatClaims([line])}`
          : `The claim being taught:\n${formatClaims([line])}`;
    const postGrade = ctx.answered?.kind === "check" || ctx.answered?.kind === "probe";
    if (postGrade && !ctx.checkStep && ctx.stepKind === "teach" && missing.length === 1 && missing[0] === "ask" && ctx.textSinceGrade >= 40) {
      ctx.askingCheck = true;
      return [
        claim,
        `Your lesson is on screen. Ask the check on ["${ctx.currentClaimId}"] now, with at most one line above it; don't repeat the lesson. Put any table, list or excerpt the question uses in \`material\`. If Lati moves you to a new claim, teach it first.`,
      ];
    }
    return [claim];
  }

  private missingTools(ctx: JobCtx): string[] {
    // They asked to leave this milestone: nothing more is owed on it, not even a grade.
    if (ctx.planChange?.leaves) return [];
    const missing: string[] = [];
    const answeredNeedsGrade = ctx.answered && ctx.answered.kind !== "predict" && ctx.kind !== "practice";
    if (answeredNeedsGrade && !ctx.called.has("grade")) missing.push("grade");
    switch (ctx.kind) {
      case "scope":
        // An answer (no tool) is a fine end: the outline card stays as it is.
        break;
      case "draft":
        // Asking the first measure question in the same turn saves a turn, but isn't required: without it, Measure
        // picks up after the commit (a follow-up could fail the job and lose a good draft). The areas were picked,
        // so this step can't end on a question.
        if (!ctx.draftSubmitted) missing.push("add_draft_tree");
        break;
      case "measure":
        if (!ctx.measureComplete && !ctx.askedCard) missing.push("ask");
        break;
      case "teach":
        if (ctx.requirePropose && !ctx.called.has("propose_premise")) missing.push("propose_premise");
        // After a prediction the turn ends on a check, unless the step moved on (its claim was retired meanwhile).
        if (ctx.answered?.kind === "predict" && ctx.askedCard && ctx.askedKind !== "check" && !ctx.goalReached && ctx.currentClaimId === ctx.answered.claimIds[0] && !this.isTarget(ctx.goalId!, ctx.currentClaimId)) {
          missing.push("ask (a check)");
        }
        // A target is taught in one step and checked in the next: its lesson may end with no card.
        if (!ctx.goalReached && !ctx.stuck && !ctx.askedCard && !this.targetLessonDone(ctx)) missing.push("ask");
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

  /**
   * One provider turn. Its events stream in (text, activity, the session); it fails with a `ProviderFailure` from the
   * provider, or from a watchdog: no events for STALL_MS, Claude retrying for longer than RETRY_BUDGET_MS, or the
   * turn running past TURN_LIMIT_MS. A lost session is run once more from a recap. Stop interrupts it, which closes the
   * provider's process.
   */
  private turn(ctx: JobCtx, systemPrompt: string, prompt: string): Effect.Effect<void, ProviderFailure> {
    const chatId = ctx.chat.id;
    const all = { ...TIMING, ...this.deps.timing };
    const slow = this.deps.settings().provider === "antigravity";
    const timing = { ...all, stallMs: slow ? all.slowStallMs : all.stallMs, turnLimitMs: slow ? all.slowTurnLimitMs : all.turnLimitMs };
    const live: TurnState = { streaming: "", unsent: false, lastEventAt: Date.now(), retryingSince: null };
    // Where this turn's text starts, so a provider error's text can be taken back.
    const partsBefore = ctx.parts.length;
    const heldBefore = ctx.heldText.length;
    // Everything the turn does, setup included (a hung environment or Keychain lookup is caught by the watchdog too).
    const work = Effect.gen({ self: this }, function* () {
      const cwd = path.join(this.deps.sessionsDir, chatId);
      mkdirSync(cwd, { recursive: true });
      const tools = this.toolsFor(ctx);
      const env = yield* this.deps.env();
      // Sends streaming text to the renderer, for as long as this turn runs.
      const sendDelta = Effect.sync(() => {
        if (!live.unsent || ctx.askedCard || !ctx.messageId) return;
        live.unsent = false;
        this.deps.emit({ type: "chat.delta", chatId, messageId: ctx.messageId, partIndex: ctx.parts.length, text: live.streaming });
      });
      yield* Effect.forkScoped(sendDelta.pipe(Effect.repeat(Schedule.spaced(DELTA_EVERY))));
      // Never launches Claude for a job told to stop (setup can finish in the gap before the interrupt lands).
      const shouldStart = () => !this.isStopping(ctx);
      const launch = (resume: string | null, text: string) =>
        shouldStart()
          ? this.deps.provider.runTurn({ cwd, resumeSessionId: resume, systemPrompt, prompt: text, ...turnModel(this.deps.settings(), "tutor"), tools, env, shouldStart })
          : Stream.fromEffect(Effect.interrupt);
      const run = (resume: string | null, text: string) =>
        launch(resume, text).pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                live.lastEventAt = Date.now();
                // Everything before a barrier has been handled: the provider may go on (even while stopping, so it's
                // never left waiting).
                if (event.type === "barrier") return event.ack();
                // Events that arrive between Stop and its interrupt are dropped.
                if (!this.isStopping(ctx)) this.onProviderEvent(ctx, event, live);
              }),
            ),
          );
      const session = this.repo.providerSession(chatId);
      // A fresh session (first turn, lost session, or after a discarded job) gets a recap of the chat.
      yield* run(session, session ? prompt : this.withRecap(ctx, prompt)).pipe(
        Effect.catchIf(
          // Not once the step's work is done (its card shown, nothing owed): it's kept as it stands, not run again.
          (failure) => failure.sessionLost === true && !(ctx.askedCard && this.missingTools(ctx).length === 0),
          () =>
            Effect.suspend(() => {
              // Stopped meanwhile: no fresh session is opened.
              if (this.isStopping(ctx)) return Effect.interrupt;
              // The provider just answered (that the session is gone): the fresh attempt starts its own stall clock.
              live.lastEventAt = Date.now();
              this.repo.setProviderSession(chatId, null);
              return run(null, this.withRecap(ctx, prompt));
            }),
        ),
      );
    });
    const watchdog = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(timing.tickMs);
        if (Date.now() - live.lastEventAt > timing.stallMs) {
          return yield* new ProviderFailure({ failure: "stalled", message: `The tutor stopped responding for ${minutes(timing.stallMs)}. Retry, or check the provider in Settings.` });
        }
        if (live.retryingSince !== null && Date.now() - live.retryingSince > timing.retryBudgetMs) {
          return yield* new ProviderFailure({ failure: "provider_error", message: "The provider kept retrying for 10 minutes, so this step was stopped. Retry later." });
        }
      }
    });
    return Effect.raceFirst(Effect.scoped(work), watchdog).pipe(
      Effect.timeoutOrElse({
        duration: timing.turnLimitMs,
        orElse: () => Effect.fail(new ProviderFailure({ failure: "stalled", message: `This step ran for ${minutes(timing.turnLimitMs)} without finishing, so it was stopped. Retry it.` })),
      }),
      // However the turn ended: text still streaming is kept (held, or shown), unless the learner moved on, or the
      // provider says it was its own error text (then what this turn showed goes).
      Effect.onExit((exit) =>
        Effect.sync(() => {
          const superseded = this.runtimes.get(chatId)?.running?.stopping === "superseded";
          const failed = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined;
          if (failed?.discardText) return this.discardTurnText(ctx, live, partsBefore, heldBefore);
          if (live.streaming.trim() && !ctx.askedCard && !superseded && this.repo.chat(chatId)) {
            if (ctx.holdText) ctx.heldText.push(live.streaming);
            else this.appendPart(ctx, { type: "text", text: live.streaming });
          }
        }),
      ),
    );
  }

  /**
   * The turn failed with the provider's own error text (Antigravity reports upstream errors as a chat message): what it
   * streamed and the text parts it added go, and so does its message if nothing else is in it.
   */
  private discardTurnText(ctx: JobCtx, live: TurnState, partsBefore: number, heldBefore: number): void {
    live.streaming = "";
    live.unsent = false;
    ctx.heldText.splice(heldBefore);
    if (!ctx.messageId || !this.repo.chat(ctx.chat.id)) return;
    const kept = ctx.parts.filter((part, i) => i < partsBefore || part.type !== "text");
    if (kept.length === ctx.parts.length) {
      // Only streamed text was showing: clear it.
      this.deps.emit({ type: "chat.delta", chatId: ctx.chat.id, messageId: ctx.messageId, partIndex: ctx.parts.length, text: "" });
      if (ctx.parts.length === 0) this.dropEmptyMessage(ctx);
      return;
    }
    for (const part of ctx.parts.slice(partsBefore)) if (part.type === "text") ctx.textSinceGrade = Math.max(0, ctx.textSinceGrade - part.text.trim().length);
    ctx.parts.splice(0, ctx.parts.length, ...kept);
    if (ctx.parts.length === 0) this.dropEmptyMessage(ctx);
    else this.repo.updateMessageParts(ctx.messageId, ctx.parts);
    this.deps.emit({ type: "chat.changed", chatId: ctx.chat.id });
  }

  private dropEmptyMessage(ctx: JobCtx): void {
    if (!ctx.messageId) return;
    this.repo.deleteMessage(ctx.messageId);
    ctx.messageId = null;
    this.deps.emit({ type: "chat.changed", chatId: ctx.chat.id });
  }

  private onProviderEvent(ctx: JobCtx, event: ProviderEvent, s: TurnState): void {
    const chatId = ctx.chat.id;
    switch (event.type) {
      case "session":
        this.repo.setProviderSession(chatId, event.sessionId);
        return;
      case "text-delta": {
        s.retryingSince = null;
        // A card is the last thing in a turn; text after it is dropped. Held text isn't streamed.
        if (ctx.askedCard) return;
        if (ctx.holdText) {
          s.streaming += event.text;
          return;
        }
        s.streaming += event.text;
        this.ensureMessage(ctx);
        if (!ctx.firstText) {
          ctx.firstText = true;
          this.repo.insertJobEvent(chatId, ctx.jobId, "first_text");
        }
        this.setActivity(chatId, null);
        // The turn's ticker sends it (at most every DELTA_EVERY).
        s.unsent = true;
        return;
      }
      case "text":
        s.streaming = "";
        // The block is complete: no streaming update is pending, so the activity line can show again.
        s.unsent = false;
        if (ctx.askedCard) return;
        if (ctx.holdText) ctx.heldText.push(event.text);
        else this.appendPart(ctx, { type: "text", text: event.text });
        return;
      case "tool-call":
      case "heartbeat":
      case "barrier":
        return;
      case "activity":
        // The card is shown and the turn only has to end: it stays "Finishing up" (a tool's label can arrive after its
        // result), unless Claude reports its usage limit. Retries show through their own event.
        this.setActivity(chatId, ctx.askedCard && !event.label.startsWith(USAGE_LIMIT) ? FINISHING : event.label);
        return;
      case "retry":
        s.retryingSince ??= Date.now();
        this.setActivity(chatId, event.message);
        return;
      case "done":
        s.retryingSince = null;
        return;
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

  /** `notify`: tell the renderer now (false: the caller announces it later). */
  private appendPart(ctx: JobCtx, part: MessagePart, notify = true): void {
    const id = this.ensureMessage(ctx);
    ctx.parts.push(part);
    if (part.type === "text") ctx.textSinceGrade += part.text.trim().length;
    this.repo.updateMessageParts(id, ctx.parts);
    if (notify) this.deps.emit({ type: "chat.changed", chatId: ctx.chat.id });
  }

  private withRecap(ctx: JobCtx, prompt: string): string {
    const dropped = this.repo.droppedMessageIds(ctx.chat.id);
    // A follow-up turn keeps what this job already wrote (say, the lesson before its check), in full.
    const own = ctx.turn > 1 ? ctx.messageId : null;
    const history = this.repo.visibleMessages(ctx.chat.id).filter((m) => (m.id !== ctx.messageId || own !== null) && !dropped.has(m.id));
    if (!history.some((m) => m.role === "tutor")) return prompt;
    return `${this.recap(history, own)}\n\n${prompt}`;
  }

  private recap(messages: Message[], own: string | null = null): string {
    const lines: string[] = [];
    for (const m of messages.slice(-30)) {
      for (const p of m.parts) {
        if (p.type === "text") lines.push(`${m.role}: ${m.id === own ? p.text : p.text.slice(0, 1500)}`);
        if (p.type === "outline") {
          const o = p.outline;
          const words = [o.reading, o.question].filter(Boolean).join(" ");
          lines.push(`tutor outline: ${o.subject}: ${o.milestones.map((x) => x.name).join(", ")}.${words ? ` ${words}` : ""}`);
        }
        if (p.type === "card") {
          const a = p.card.answer;
          const said = !a
            ? ""
            : a.knownAlready
              ? ` — learner: said they already know this, so it was skipped${p.card.knownTap && !this.repo.evidenceStands(p.card.knownTap.evidenceId) ? " (then undid that)" : ""}`
              : ` — learner: ${a.text || a.choice || "(no text)"}`;
          const material = p.card.material ? ` [material: ${p.card.material.slice(0, 400)}]` : "";
          lines.push(`tutor card (${p.card.kind}): ${p.card.question.slice(0, 500)}${material}${said}`);
        }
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
  private nextTeachStep(goalId: string, jobId: string | null, after: string | null, openCardId?: string): TeachStep | null {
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
    if (ladder.length > 0) return { kind: "probe", claimId: ladder[0]!, reason: "ladder" };
    if (this.probesFirst(first, active ?? null, d)) return { kind: "probe", claimId: first, reason: "measured" };
    // "Too easy" on the last check: this new idea tests out first (a pass makes it known; a miss is taught).
    const source = this.optInSource(goalId, jobId, first, d, openCardId);
    if (source) return { kind: "probe", claimId: first, reason: "easy", source };
    return { kind: "teach", claimId: first };
  }

  /** The latest check or probe answered in this milestone attempt (a tree goal's), the running job's included. */
  private latestAttemptCheck(d: DerivedGoal): Evidence | null {
    if (!d.milestone) return null;
    const from = [d.milestone.measuredAt, d.milestone.attemptFrom].filter((x): x is string => !!x).toSorted().at(-1) ?? null;
    let latest: Evidence | null = null;
    for (const ev of d.evidence.values()) {
      for (const e of ev) {
        if ((e.cardKind !== "check" && e.cardKind !== "probe") || e.targetId !== d.milestone.id || (from !== null && e.createdAt <= from)) continue;
        if (!latest || e.createdAt > latest.createdAt || (e.createdAt === latest.createdAt && e.id > latest.id)) latest = e;
      }
    }
    return latest;
  }

  /**
   * A "too easy" mark that can still open a test-out probe on `claimId`, the very next new idea: the evidence row it
   * spends. The source is the latest check or probe in this attempt, held and marked too easy, on an idea that isn't a
   * target. Its outcome (the probe's card, or "lapsed") is written when its own job commits, so it's live only inside
   * that job (`jobId`), or afterwards for that probe alone while it's the open card (`openCardId`). The next idea must
   * be untested here: not a target, not known, and no verdict on it in this goal.
   */
  private optInSource(goalId: string, jobId: string | null, claimId: string, d: DerivedGoal, openCardId?: string): string | null {
    const e = this.latestAttemptCheck(d);
    if (!e || e.felt !== "easy" || !isKnown([{ ...e, cardKind: null }]) || this.isTarget(goalId, e.claimId)) return null;
    const s = d.states.find((x) => x.claimId === claimId);
    if (!s || s.target || s.known || s.parked || (d.evidence.get(claimId)?.length ?? 0) > 0) return null;
    if (e.optIn == null) return jobId !== null && this.repo.jobEvidence(jobId).some((x) => x.id === e.id) ? e.id : null;
    return openCardId !== undefined && e.optIn === openCardId ? e.id : null;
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

  /**
   * A Teach probe is valid only while it's the step right now (worked out afresh, as for a new job). `openCardId`: the
   * probe on screen, which a spent "too easy" mark still vouches for.
   */
  private isProbeStep(goalId: string, claimId: string, jobId: string | null, openCardId?: string): boolean {
    const step = this.nextTeachStep(goalId, jobId, null, openCardId);
    return step?.kind === "probe" && step.claimId === claimId;
  }

  /** The claim's rechecks are used up: Lati would ask for a missing premise next. */
  private rechecksUsed(goalId: string, claimId: string, d: DerivedGoal): boolean {
    const latest = d.evidence.get(claimId)?.at(-1);
    return this.repo.checkAttempts(goalId, claimId, d.milestone?.attemptFrom ?? null, d.milestone?.id ?? null) > MAX_RECHECKS && !!latest && latest.cardKind === "check" && !isKnown([latest]);
  }

  /**
   * An idea Measure never reached opens with a written probe, but only for a learner who showed competence: its
   * target's written probe was asked in Measure, and it was already untested when teaching started (an idea that only
   * came into reach as teaching went on is taught). Beginners and anyone who skipped never get a cold question.
   */
  private probesFirst(claimId: string, active: string | null, d: DerivedGoal): boolean {
    const s = d.states.find((x) => x.claimId === claimId);
    if (!s || s.target || s.known || (d.evidence.get(claimId)?.length ?? 0) > 0 || !d.goal.startDate) return false;
    // Just marked too hard: no cold question next.
    if (this.latestAttemptCheck(d)?.felt === "hard") return false;
    // The branch being worked on must be the one whose probe showed competence.
    if (!active || !this.branch(d, active).has(claimId)) return false;
    // Both as things stood when teaching started (a tree goal: when its milestone's questions ended): a target checked
    // in Teach since shows nothing, and an idea added since (a proposed premise) wasn't untested then.
    const from = d.milestone ? d.milestone.measuredAt : teachingStart(this.repo, d.goal);
    if (!from) return false;
    const atStart = deriveGoal(this.repo, d.goal.id, null, from);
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
  private currentTeachStep(goalId: string, answered: Card | null): TeachStep | null {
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

  private toAnswered(chatId: string, card: Card | null): AnsweredCard | null {
    if (!card?.answer) return null;
    // What they asked the quick helper about this card before answering.
    const asked = this.repo
      .asides(chatId, card.id)
      .filter((m) => m.role === "user")
      .map((m) => m.text);
    return {
      id: card.id,
      kind: card.kind,
      question: card.question,
      choices: card.choices,
      answer: card.answer,
      answerKey: card.modelSolution,
      ...(card.material ? { material: card.material } : {}),
      ...(card.rubric ? { rubric: card.rubric } : {}),
      ...(asked.length > 0 ? { asked } : {}),
    };
  }

  /** An open card, as side questions and the quick helper see it. */
  private openCardInfo(chat: Chat, card: Card): OpenCardInfo {
    const target = card.kind === "check" && chat.goalId !== null && this.isTarget(chat.goalId, card.claimIds[0]!);
    return { kind: card.kind, question: card.question, choices: card.choices, ...(card.material ? { material: card.material } : {}), target };
  }

  /** Did a learner message after this revision's outline card (other than `except`) get its answer? */
  private repliedAfterOutline(chatId: string, revision: number, except: string | undefined): boolean {
    const messages = this.repo.visibleMessages(chatId);
    const at = messages.findIndex((m) => m.role === "tutor" && m.parts.some((p) => p.type === "outline" && p.revision === revision));
    if (at < 0) return false;
    const unsettled = this.repo.unsettledMessageIds(chatId);
    return messages.slice(at + 1).some((m) => m.role === "user" && m.id !== except && !unsettled.has(m.id));
  }

  /** The goal as later jobs see it: its first message, plus what shaping settled (fixed at Start). */
  private goalBrief(goal: Goal): string {
    return goal.outline?.brief ?? goal.title;
  }

  /**
   * What was said while shaping a goal's outline, up to Start: the tutor's readings and questions, the learner's replies
   * and the tutor's answers, oldest first, the latest kept within a budget. Only steps that finished count: not a reply
   * (or a half-written answer) that was stopped, failed or never sent. The goal's first message is its title; a goal
   * from before trees, redone as an outline, counts from its rescope.
   */
  private shapingBrief(goal: Goal): string {
    const unsettled = this.repo.unsettledMessageIds(goal.chatId);
    const messages = this.repo.visibleMessages(goal.chatId);
    const firstId = messages.find((m) => m.role === "user")?.id;
    const from = goal.measureFrom ?? "";
    const clip = (t: string) => (t.length > 300 ? `${t.slice(0, 299)}…` : t);
    const lines: string[] = [];
    for (const m of messages) {
      if (m.createdAt < from || m.id === firstId || m.role === "system" || unsettled.has(m.id)) continue;
      for (const p of m.parts) {
        const text = p.type === "text" ? p.text.trim() : "";
        if (text) lines.push(`${m.role === "user" ? "They" : "You"}: ${clip(text)}`);
        if (p.type === "outline" && m.role === "tutor") {
          const words = [p.outline.reading, p.outline.question].filter(Boolean).join(" ");
          if (words) lines.push(`You: ${clip(words)}`);
        }
      }
    }
    // The latest lines that fit the budget, in one unbroken run (each is clipped, so the last few always fit).
    const kept: string[] = [];
    let budget = 900;
    for (const line of lines.toReversed()) {
      if (line.length > budget) break;
      kept.unshift(line);
      budget -= line.length;
    }
    return kept.length > 0 ? `${goal.title}\nWhile shaping it, before Start:\n${kept.join("\n")}` : goal.title;
  }

  private jobText(ctx: JobCtx, input: JobInput): string {
    const chat = ctx.chat;
    const goal = chat.goalId ? this.repo.goal(chat.goalId) : null;
    const answered = this.toAnswered(chat.id, ctx.answered);
    switch (ctx.kind) {
      case "scope": {
        const outline = goal!.outline;
        // What the card they replied to said and showed, while it's still the current one.
        const shaping = input.type === "message" && outline && !outline.startedAt ? input.shaping : undefined;
        const current = !!shaping && shaping.revision === goal!.outlineRevision;
        const leftOut = current ? outline!.milestones.filter((m) => shaping!.leftOut.includes(m.key)).map((m) => m.name) : [];
        // Its question counts until a reply to that card got its answer.
        const questionAnswered = current && outline?.question ? this.repliedAfterOutline(chat.id, goal!.outlineRevision, input.type === "message" ? input.messageId : undefined) : false;
        return outlineJob({
          goal: input.type === "outline" ? this.goalBrief(goal!) : goal!.title,
          outline,
          message: input.type === "message" || input.type === "outline" ? input.text : null,
          adding: input.type === "outline",
          told: current ? (outline?.reading ?? null) : null,
          asked: current && !questionAnswered ? (outline?.question ?? null) : null,
          leftOut,
        });
      }
      case "draft": {
        // A tree goal's current milestone: its branch.
        const id = goal!.currentMilestoneId!;
        const m = goal!.outline!.milestones.find((x) => x.claimId === id)!;
        const rows = this.repo.goalClaims(goal!.id);
        // Other branches' ideas to reuse; never a milestone or the final claim (a branch can't rest on one).
        const existing = rows.filter((r) => r.branch !== id && r.role !== "target").map((r) => r.claimId);
        const status = this.repo.status(existing, goal!.id, ctx.jobId);
        const lines = this.repo.claims(existing).slice(0, 80).map((c) => ({ id: c.id, name: c.name, statement: c.statement, status: status.get(c.id) ?? "unknown" }));
        return expandJob({
          goal: this.goalBrief(goal!),
          subject: goal!.outline!.subject,
          milestone: { id, name: m.name, statement: m.statement, canDo: m.canDo, preview: m.preview },
          others: goal!.outline!.milestones.filter((x) => !x.dropped && x.claimId !== id).map((x) => `${x.name} (${x.canDo})`),
          existing: lines,
        });
      }
      case "measure": {
        const { lines } = this.goalState(goal!.id, null);
        const skippedLast = input.type === "next" && input.after !== "known";
        const knownCard = input.type === "next" && input.after === "known" && input.fromCard ? this.repo.findCard(chat.id, input.fromCard)?.card : null;
        const knownLast = knownCard ? lines.get(knownCard.claimIds[0]!)?.name : undefined;
        return measureJob({ goal: this.goalBrief(goal!), claims: [...lines.values()], answered, path: this.pathFor(ctx), skippedLast, knownLast, next: answered ? "" : this.measureNext(goal!.id, null, lines) });
      }
      case "teach": {
        const { lines } = this.goalState(goal!.id, null);
        const currentId = ctx.currentClaimId;
        if (!currentId) return teachJob({ goal: this.goalBrief(goal!), current: [...lines.values()][0]!, premises: [], attempt: 1, answered, note: "Every claim is known or parked. Wrap up briefly." });
        const current = lines.get(currentId)!;
        const premises = (current.premiseIds ?? []).map((id) => lines.get(id)!).filter(Boolean);
        const attemptFrom = isTreeGoal(goal!) && goal!.currentMilestoneId ? (this.milestoneRow(goal!.id, goal!.currentMilestoneId)?.attemptFrom ?? null) : null;
        const attempt = this.repo.checkAttempts(goal!.id, currentId, attemptFrom, isTreeGoal(goal!) ? goal!.currentMilestoneId : null) + 1;
        const target = this.isTarget(goal!.id, currentId);
        const milestone = this.milestoneSpec(goal!.id, currentId) ?? undefined;
        const capstone = ctx.checkStep && currentId === goal!.capstoneClaimId ? this.capstoneTaskSpec(goal!) : undefined;
        let note: string | null = null;
        if (ctx.continueNote === "hard") note = "They said \"I don't know\" and marked it too hard: keep the explanation small, one worked example, one move at a time.";
        else if (ctx.continueNote === "known" && input.type === "continue" && input.fromCard) {
          const known = this.repo.findCard(chat.id, input.fromCard)?.card;
          const name = known ? lines.get(known.claimIds[0]!)?.name : undefined;
          if (name) note = `They marked ${name} as already known; go on.`;
        }
        if (ctx.stepReason === "easy" && !answered) note = [note, "They marked the last one too easy, so this idea tests out first."].filter(Boolean).join(" ");
        return teachJob({ goal: this.goalBrief(goal!), current, premises, attempt, answered, note, mode: ctx.checkStep ? "check" : ctx.stepKind, target, milestone, capstone, path: this.pathFor(ctx) });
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
        return chatJob({ stage, message: input.type === "message" ? input.text : "", openCard: open ? this.openCardInfo(chat, open) : null, path: this.pathFor(ctx) });
      }
    }
  }

  // ─── Tools ─────────────────────────────────────────────────────────────

  private toolsFor(ctx: JobCtx): TurnTool[] {
    const canChangePlan = this.pathFor(ctx) !== null;
    return TOOLS_BY_JOB[ctx.kind].filter((name) => name !== "change_plan" || canChangePlan).map((name) => ({
      name,
      description: TOOL_DESCRIPTIONS[name],
      shape: ToolInputs[name],
      handler: async (raw: unknown): Promise<ToolResult> => {
        // A call that arrives after the job ended must not write rows nobody will commit or discard.
        const live = this.runtimes.get(ctx.chat.id)?.running;
        if (live?.jobId !== ctx.jobId || live.stopping !== null) {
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
    if (ctx.planChange?.leaves && (name === "ask" || name === "grade" || name === "propose_premise")) {
      throw new ToolError("The plan just changed and this milestone is left behind: say what changed in a sentence and end your turn.");
    }
    switch (name) {
      case "change_plan":
        return this.toolChangePlan(ctx, input as ToolInput<"change_plan">);
      case "search_claims":
        return this.toolSearch(ctx, input as ToolInput<"search_claims">);
      case "get_claim":
        return this.toolGetClaim(ctx, input as ToolInput<"get_claim">);
      case "set_outline":
        return this.toolSetOutline(ctx, input as ToolInput<"set_outline">);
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
      if (!parked.has(claimId) && (this.isTreeTarget(ctx.goalId, claimId) || !this.repo.selfReportedSet([claimId], null).has(claimId))) continue;
      this.repo.deleteJobEvidence(ctx.jobId, claimId);
      const undone = this.repo.undoJobDecisions(ctx.jobId, claimId);
      if (ctx.stuckBy === claimId) {
        ctx.stuck = false;
        ctx.stuckBy = null;
      }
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
    // A "too easy" probe whose grade was just undone (marked known or set aside meanwhile) goes with it; the step after
    // is queued once this commits (a Teach job left with no card continues).
    if (ctx.optInProbe && !this.repo.evidenceRow(ctx.optInProbe.source)) {
      const probe = this.repo.findCard(ctx.chat.id, ctx.optInProbe.cardId)?.card;
      if (probe) {
        this.repo.removeCard(ctx.chat.id, probe.id);
        if (ctx.currentClaimId && probe.claimIds.includes(ctx.currentClaimId)) ctx.currentClaimId = null;
      }
      ctx.optInProbe = null;
    }
  }

  private findDuplicate(statement: string, jobId: string): string | null {
    return this.repo.claimIdByNorm(normalizeStatement(statement), jobId);
  }

  /**
   * A tree goal's milestone branch, in one call. The milestone is the only target (already a claim). The scope rule:
   * every new link ends at the milestone or at an idea new in this tree, so a reused idea (another branch's, or one from
   * the learner's graph) never gains premises from this goal. Each new row records this branch, and whether it made the
   * claim.
   */
  private toolDraft(ctx: JobCtx, input: ToolInput<"add_draft_tree">): string {
    const goalId = ctx.goalId!;
    const goal = this.repo.goal(goalId)!;
    const milestoneId = goal.currentMilestoneId;
    if (!isTreeGoal(goal) || !milestoneId) throw new ToolError("There's no milestone to build now.");
    if (ctx.draftSubmitted || this.milestoneRow(goalId, milestoneId)?.expanded) throw new ToolError("This milestone's branch was already submitted.");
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
    const targetKeys = input.targets;
    for (const k of targetKeys) if (!keys.has(k)) throw new ToolError(`Target "${k}" isn't one of the claim keys.`);
    const milestoneKey = input.claims.find((c) => "existingId" in c && c.existingId === milestoneId)?.key;
    if (!milestoneKey) throw new ToolError(`Include the milestone itself: { key: "milestone", existingId: "${milestoneId}" }.`);
    if (targetKeys.length !== 1 || targetKeys[0] !== milestoneKey) throw new ToolError(`The milestone is the only target: targets ["${milestoneKey}"].`);
    for (const e of input.edges) {
      if (!keys.has(e.premise)) throw new ToolError(`Edge premise "${e.premise}" isn't one of the claim keys.`);
      if (!keys.has(e.claim)) throw new ToolError(`Edge claim "${e.claim}" isn't one of the claim keys.`);
    }
    const fresh = input.claims.filter((c) => "statement" in c);
    if (fresh.length > MAX_BRANCH_IDEAS) throw new ToolError(`At most ${MAX_BRANCH_IDEAS} new ideas in one milestone (this has ${fresh.length}). Keep what the milestone needs; leave the rest to other milestones.`);
    const freshKeys = new Set(fresh.map((c) => c.key));
    // The scope rule.
    const under = input.edges.filter((e) => e.claim !== milestoneKey && !freshKeys.has(e.claim)).map((e) => e.claim);
    if (under.length > 0) throw new ToolError(`These are existing ideas: in this branch they can only be premises, never rest on anything new: ${[...new Set(under)].join(", ")}.`);

    // Resolve keys to claim ids, reusing existing claims.
    const idByKey = new Map<string, string>();
    let reused = 0;
    for (const c of input.claims) {
      if ("existingId" in c) {
        if (!this.repo.claimVisible(c.existingId, ctx.jobId)) throw new ToolError(`No existing claim with id ${c.existingId} (key "${c.key}").`);
        // Milestones only follow each other in order: a branch never rests on another milestone (or the final claim).
        if (c.existingId !== milestoneId && (c.existingId === goal.capstoneClaimId || goal.outline!.milestones.some((m) => m.claimId === c.existingId))) {
          throw new ToolError(`"${c.key}" is another milestone of this goal (or its final claim): a branch never rests on one. Use the ideas under it instead.`);
        }
        idByKey.set(c.key, c.existingId);
        if (c.existingId !== milestoneId) reused++;
      } else {
        const dup = this.findDuplicate(c.statement, ctx.jobId);
        if (dup) throw new ToolError(`Claim "${c.key}" already exists as ${dup}. Reuse it with existingId.`);
      }
    }
    const allEdges = this.repo.allEdges(ctx.jobId);
    for (const c of fresh) {
      const claim = this.repo.insertClaim({ name: c.name, statement: c.statement, jobId: ctx.jobId });
      this.repo.addSource(claim.id, "chat", ctx.chat.id, ctx.chat.title, ctx.jobId);
      idByKey.set(c.key, claim.id);
    }
    let linked = 0;
    for (const e of input.edges) {
      if (this.repo.insertEdge(idByKey.get(e.premise)!, idByKey.get(e.claim)!, ctx.jobId, null, allEdges)) linked++;
    }
    const ids = [...new Set(idByKey.values())];
    const depths = depthsFromTargets([milestoneId], ids, this.repo.allEdges(ctx.jobId));
    const unreachable = input.claims.filter((c) => !depths.has(idByKey.get(c.key)!)).map((c) => c.key);
    if (unreachable.length > 0) throw new ToolError(`These claims aren't connected under the milestone: ${unreachable.join(", ")}. Link them or leave them out.`);
    const tooDeep = input.claims.filter((c) => depths.get(idByKey.get(c.key)!)! > MAX_DEPTH).map((c) => c.key);
    if (tooDeep.length > 0) throw new ToolError(`These claims are more than ${MAX_DEPTH} levels below the milestone: ${tooDeep.join(", ")}.`);
    const created = new Set(fresh.map((c) => idByKey.get(c.key)!));
    for (const id of ids) {
      if (id === milestoneId) continue;
      // A claim already in the goal (another branch's) keeps its branch: here it's that branch's idea.
      if (this.repo.addGoalClaim(goalId, id, "draft", depths.get(id) ?? 0, ctx.jobId)) this.repo.setBranch(goalId, id, milestoneId, created.has(id));
    }
    ctx.draftSubmitted = true;
    // Notes written before the tree (retries, tool errors) never reach the learner; what follows does.
    ctx.heldText = [];
    ctx.holdText = false;
    const { lines } = this.goalState(goalId, ctx.jobId);
    const saved = `Branch saved: ${ids.length - 1} ideas (${reused} reused), ${linked} links.`;
    if (this.plan(goalId, ctx.jobId).done) {
      return `${saved} In a sentence or two, say what this milestone is about, without listing the ideas it rests on. Nothing needs asking first; Lati takes it from here.`;
    }
    return `${saved} In a sentence or two, say what this milestone is about and that a few quick questions come first, without listing the ideas it rests on. Then: ${this.measureNext(goalId, ctx.jobId, lines)}`;
  }

  private toolAsk(ctx: JobCtx, input: ToolInput<"ask">): string {
    if (!CARD_KINDS_BY_JOB[ctx.kind].includes(input.kind)) {
      throw new ToolError(`A "${input.kind}" card isn't allowed right now. Allowed: ${CARD_KINDS_BY_JOB[ctx.kind].join(", ") || "none"}.`);
    }
    if (ctx.askedCard) throw new ToolError("You already showed a card this turn. End your turn and wait for the answer.");
    if (ctx.measureComplete) throw new ToolError("Measuring is complete. Don't ask another question.");
    if (ctx.goalReached) throw new ToolError("The goal is reached. Don't ask anything; wrap up.");
    if (ctx.stuck) throw new ToolError("This milestone pauses here. Don't ask anything.");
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
        ctx.stepReason = next.reason ?? null;
        ctx.optInSource = next.source ?? null;
        ctx.textSinceGrade = 0; // the next claim needs its own explanation before a check
        ctx.askingCheck = false;
        const line = this.repo.claim(next.claimId)!;
        throw new ToolError(
          `The learner just set this claim aside or marked it known. Move on to [${next.claimId}] ${line.name}: ${line.statement}${next.kind === "probe" ? ' (a written probe: ask kind "probe", no teaching first)' : ""}`,
        );
      }
    }
    // A repair goes straight to the next check (a prediction would skip it); a target's ends the turn with no card.
    if (input.kind === "predict" && ctx.repairOf !== null && ctx.repairOf === ctx.currentClaimId) {
      throw new ToolError(
        `This is a repair, so no prediction. Write the repair in your reply (your thinking isn't shown to the learner), then ${
          ctx.goalId && this.isTarget(ctx.goalId, ctx.currentClaimId)
            ? "end your turn with no card: Lati asks a new check next, in its own step."
            : this.lessonTurn(ctx)
              ? "end your turn: Lati asks you for the new check next."
              : "ask a new check."
        }`,
      );
    }
    // A goal's target: taught in one step, checked in its own next step (so the check can't mirror the lesson).
    if (ctx.checkStep && input.kind !== "check") {
      throw new ToolError(`This step only asks the target's check: kind "check" on ["${ctx.currentClaimId}"], no choices.`);
    }
    if (ctx.kind === "teach" && !ctx.checkStep && input.kind === "check" && ctx.goalId && ctx.currentClaimId && this.isTarget(ctx.goalId, ctx.currentClaimId)) {
      throw new ToolError("This is one of the goal's targets: end your turn after teaching (or repairing) it, with no card. Lati asks its check next, in its own step.");
    }
    // After a grade, the lesson comes in this turn and its check in the next, once the lesson is on screen.
    if (input.kind === "check" && this.lessonTurn(ctx)) {
      throw new ToolError(
        ctx.textSinceGrade >= 40
          ? "Your lesson is on screen: end your turn now. Lati asks you for the check next."
          : "Write the explanation in your reply now (your thinking isn't shown), then end your turn. Lati asks you for the check next.",
      );
    }
    if (input.kind === "predict" && ctx.askingCheck) {
      throw new ToolError("After a grade, a prediction can only open the step. Ask the check, and explain it in your reply first if you haven't.");
    }
    if (input.kind === "predict" && ctx.textSinceGrade === 0) {
      throw new ToolError("Set up the new case in your reply first (a sentence or two; text after a card is never shown), then ask the prediction.");
    }
    if (input.kind === "check" && ctx.textSinceGrade < 40 && !ctx.checkStep) {
      throw new ToolError("Teach before you check: write the explanation (or the repair) in your reply first (your thinking isn't shown to the learner), then ask the check.");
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
    let framing: string | undefined;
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
      if (want.kind === "measure") {
        targetId = plan.next!.targetId;
        // The first question of this measuring says misses are expected (it runs near 50% by design).
        const d = deriveGoal(this.repo, ctx.goalId!, ctx.jobId)!;
        if (measureAsked(this.repo, measureCards(this.repo, d.goal, d.milestone?.id ?? null)) === 0) framing = FRAMING.measure;
      }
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
    // A tree goal's milestone and final task are graded one criterion at a time (hidden from the learner until graded).
    let rubric: RubricItem[] | undefined;
    if ((input.kind === "probe" || input.kind === "check") && ctx.goalId) rubric = this.cardRubric(ctx.goalId, input.claimIds[0]!, input);
    const cardId = newId();
    // Pace, made visible by Lati: a "too easy" test-out says why it's a question; a step after "too hard" says it's smaller.
    if (ctx.kind === "teach" && ctx.goalId) {
      const markedHard = ctx.answered?.answer?.felt === "hard" || ctx.continueNote === "hard";
      if (input.kind === "probe" && ctx.stepReason === "easy" && ctx.optInSource) {
        framing = FRAMING.easy;
        ctx.optInProbe = { source: ctx.optInSource, cardId };
      } else if (input.kind === "probe" && ctx.stepReason === "ladder") {
        if (markedHard) framing = FRAMING.ladder;
      } else if (markedHard && !ctx.checkStep && !this.isTarget(ctx.goalId, input.claimIds[0]!)) {
        framing = FRAMING.smaller;
      }
    }
    const card: Card = {
      id: cardId,
      kind: input.kind,
      claimIds: input.claimIds,
      question: input.question,
      // Shuffled here: a model tends to put the right choice first.
      choices: input.choices ? shuffle(input.choices) : null,
      answer: null,
      verdict: null,
      feedback: null,
      modelSolution: input.modelSolution ?? null,
      ...(input.material ? { material: input.material } : {}),
      ...(targetId ? { targetId } : {}),
      ...(rubric ? { rubric } : {}),
      ...(framing ? { framing } : {}),
    };
    this.appendPart(ctx, { type: "card", card });
    ctx.askedCard = true;
    ctx.askedKind = input.kind;
    const running = this.runtimes.get(ctx.chat.id)?.running;
    if (running?.jobId === ctx.jobId) running.askedCardId = cardId;
    this.repo.insertJobEvent(ctx.chat.id, ctx.jobId, "card_visible");
    this.setActivity(ctx.chat.id, FINISHING);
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
      // A tree goal's milestone or final task isn't settled by "I know this" (from anywhere): its answer is graded.
      const selfReported = new Set([...this.repo.selfReportedSet(card.claimIds, null)].filter((id) => !this.isTreeTarget(ctx.goalId!, id)));
      if (card.claimIds.every((id) => parked.has(id) || selfReported.has(id))) {
        ctx.cardUpdates.set(card.id, { verdict: null, feedback: null });
        ctx.textSinceGrade = 0;
        ctx.askingCheck = false;
        if (card.kind === "measure" || (card.kind === "probe" && ctx.kind !== "teach")) return this.afterMeasureGrade(ctx);
        ctx.currentClaimId = card.claimIds[0]!;
        return this.nextClaimInstruction(ctx, "The learner has just set this claim aside or marked it known, so this answer isn't graded.");
      }
    }

    let results: { claimId: string; verdict: "correct" | "partial" | "wrong" }[];
    let graded: { card: "correct" | "partial" | "wrong"; evidence: "correct" | "partial" | "wrong"; rubric: RubricItem[] } | null = null;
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
    } else if (card.rubric) {
      // Graded one criterion at a time; code works out the verdict. The final task keeps what was met before.
      graded = this.gradeRubric(ctx, card, answer.dontKnow ? card.rubric.map((r) => ({ id: r.id, met: false })) : input.rubric);
      results = card.claimIds.map((claimId) => ({ claimId, verdict: graded!.evidence }));
    } else {
      if (!input.verdict) throw new ToolError("Give a verdict: correct, partial or wrong.");
      // A plain click (a pick, no reason) has no reasoning to be partly right: the pick decides.
      if (input.verdict === "partial" && card.choices && answer.choice && !answer.dontKnow && !answer.reasoning.trim() && !answer.text.trim()) {
        throw new ToolError("A plain click is correct or wrong: correct if it's the choice your modelSolution names, otherwise wrong.");
      }
      results = card.claimIds.map((claimId) => ({ claimId, verdict: answer.dontKnow ? "wrong" : input.verdict! }));
    }

    // A pick from choices is recorded as one: it never reaches a goal's target, and a click only places an idea.
    const written = !card.choices && !answer.dontKnow;
    // "Too easy" means nothing on "I don't know".
    const felt = answer.felt === "hard" || (answer.felt === "easy" && !answer.dontKnow) ? answer.felt : null;
    for (const r of results) {
      const type = evidenceForVerdict(card.kind, r.verdict);
      const evidenceId = this.repo.insertEvidence({
        claimId: r.claimId,
        type,
        // A written answer that meets every criterion counts, however unsure they said they were.
        confidence: graded && r.verdict === "correct" ? null : confidence,
        chatId: ctx.chat.id,
        goalId: ctx.goalId,
        cardKind: card.kind,
        written: answer.dontKnow ? null : written,
        // A click's milestone; in a tree goal, a check's or probe's too (each milestone has its own budget of checks).
        targetId: card.kind === "measure" ? (card.targetId ?? null) : (card.kind === "check" || card.kind === "probe") && ctx.goalId ? (this.repo.goal(ctx.goalId)?.currentMilestoneId ?? null) : null,
        felt,
        note: input.feedback ?? null,
        jobId: ctx.jobId,
      });
      ctx.touchedClaims.set(r.claimId, { kind: card.kind, good: r.verdict === "correct" && !isGuess(confidence) });
      // A held check or probe marked too easy: what it opens (a test-out probe, or nothing) is settled at commit.
      const held = r.verdict === "correct" && (graded !== null || !isGuess(confidence));
      if (felt === "easy" && held && ctx.kind === "teach" && (card.kind === "check" || card.kind === "probe")) ctx.optInSources.push(evidenceId);
    }
    this.repo.insertJobEvent(ctx.chat.id, ctx.jobId, "grade");
    const overall = graded ? graded.card : results.every((r) => r.verdict === "correct") ? "correct" : results.some((r) => r.verdict !== "wrong") ? "partial" : "wrong";
    ctx.cardUpdates.set(card.id, { verdict: overall, feedback: input.feedback ?? null, ...(graded ? { rubric: graded.rubric } : {}) });
    ctx.textSinceGrade = 0;
    ctx.askingCheck = false;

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
    const goal = this.repo.goal(goalId)!;
    const tree = isTreeGoal(goal) ? goal.currentMilestoneId : null;
    // The final task: never a premise, never set aside. What wasn't met is repaired, then a fresh task follows.
    if (tree && currentId === goal.capstoneClaimId && !this.goalState(goalId, ctx.jobId).states.find((x) => x.claimId === currentId)?.known) {
      const failed = (ctx.capstoneRubric ?? []).filter((r) => !r.met).map((r) => r.criterion);
      ctx.repairOf = currentId;
      return `Not every criterion is met yet. Still missing: ${failed.join("; ") || "(see your grade)"}. Repair exactly those skills now, briefly and building on their answer, then end your turn with no card: Lati sets a fresh task on them next, in its own step.`;
    }
    const since = tree ? (this.milestoneRow(goalId, tree)?.attemptFrom ?? null) : null;
    const decision = decideAfterCheck({
      known,
      checkAttempts: this.repo.checkAttempts(goalId, currentId, since, tree),
      proposals: this.repo.proposalsFor(goalId, currentId, since),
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
        ctx.stepReason = "ladder";
        ctx.optInSource = null;
        return `Still not held. Before a missing premise, Lati checks an idea it rests on that the learner only clicked through. Probe it in writing: one fresh case that needs it (ask, kind "probe", claimIds ["${ladder[0]}"], no choices, with a modelSolution). Don't teach it first.\n${formatClaims([lines.get(ladder[0]!)!])}`;
      }
    }
    if (tree && (decision.type === "propose_premise" || decision.type === "park")) {
      // The milestone itself out of attempts, or another branch's idea that can't be held here: the milestone is stuck
      // (nothing is set aside, so the idea's own branch finds it untouched). This branch's own reused idea gets no new
      // premise from this goal: it's set aside instead.
      const borrowed = row?.branch != null && row.branch !== tree;
      if ((currentId === tree && decision.type === "park") || borrowed) {
        ctx.stuck = true;
        ctx.stuckBy = currentId;
        return "Not held, even after the ideas under it. This milestone pauses here: say so in one calm sentence (they can try it again later, or drop it from the plan). Don't ask anything.";
      }
      if (decision.type === "propose_premise" && currentId !== tree && !row?.owned) {
        this.repo.logGoalChange(goalId, currentId, "parked", ctx.jobId);
        return this.nextClaimInstruction(ctx, "Not held, and this idea is set aside for now. Tell the learner in one calm sentence that you'll come back to it.");
      }
    }
    switch (decision.type) {
      case "advance":
        return this.nextClaimInstruction(ctx, "Held.");
      case "recheck":
        ctx.repairOf = currentId;
        return `Not held yet (check ${decision.attempt - 1} of ${MAX_RECHECKS + 1} before Lati asks for a missing premise). Repair what their reasoning shows, in your reply (your thinking isn't shown to the learner), then ${
          this.isTarget(goalId, currentId)
            ? "end your turn with no card: Lati asks a new check next, in its own step."
            : this.lessonTurn(ctx)
              ? "end your turn: Lati asks you for the new check next, in a different form."
              : "ask a new check in a different form."
        }`;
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
    const { states, lines, d } = this.goalState(goalId, ctx.jobId);
    if (d.milestone ? targetHeld(states) : goalDone(states)) {
      ctx.goalReached = true;
      if (d.milestone && d.milestone.id !== d.goal.capstoneClaimId) {
        return `${lead} The milestone is reached. Wrap up in two or three sentences: what they can now do and how it fits together. Don't ask anything, and don't say what comes next: Lati shows them.`;
      }
      return `${lead} The goal is reached. Wrap up in two or three sentences: what they now hold and how it fits together. Don't ask anything.`;
    }
    const next = this.nextTeachStep(goalId, ctx.jobId, ctx.currentClaimId);
    if (!next) {
      ctx.goalReached = true;
      return `${lead} Nothing is left to teach. Wrap up briefly.`;
    }
    ctx.currentClaimId = next.claimId;
    ctx.stepKind = next.kind;
    ctx.stepReason = next.reason ?? null;
    ctx.optInSource = next.source ?? null;
    ctx.textSinceGrade = 0;
    ctx.askingCheck = false;
    return next.kind === "probe"
      ? `${lead}${next.reason === "easy" ? " They marked that one too easy, so the next idea tests out first." : ""} Next, probe this claim in writing before any teaching: one fresh case that needs it (ask, kind "probe", no choices, with a modelSolution).\n${formatClaims([lines.get(next.claimId)!])}`
      : `${lead} Next claim:\n${formatClaims([lines.get(next.claimId)!])}\nStart teaching it.${
          this.isTarget(goalId, next.claimId)
            ? " It's one of the goal's targets: teach it, then end your turn with no card; Lati asks its check next, in its own step."
            : this.lessonTurn(ctx)
              ? " Write the lesson, then end your turn (or open with a prediction): Lati asks you for the check next."
              : ""
        }`;
  }

  private toolPropose(ctx: JobCtx, input: ToolInput<"propose_premise">): string {
    const goalId = ctx.goalId!;
    if (!ctx.requirePropose) throw new ToolError("Lati hasn't asked for a missing premise yet. Repair and check again first.");
    if (ctx.called.has("propose_premise")) throw new ToolError("You already proposed a premise this turn.");
    if (input.claimId !== ctx.currentClaimId) throw new ToolError(`Propose a premise for the claim being taught (${ctx.currentClaimId}).`);
    const row = this.repo.goalClaims(goalId).find((r) => r.claimId === input.claimId)!;
    // The scope rule: only the milestone and the ideas its branch made get new premises from this goal.
    const goal = this.repo.goal(goalId)!;
    const tree = isTreeGoal(goal) ? goal.currentMilestoneId : null;
    if (tree && input.claimId !== tree && !(row.owned && row.branch === tree)) throw new ToolError("This idea isn't this milestone's own, so it gets no new premise here.");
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
    if (added && tree) this.repo.setBranch(goalId, premiseId, tree, !dup);
    if (added) this.repo.logGoalChange(goalId, premiseId, "added", ctx.jobId);
    else throw new ToolError("That claim is already part of this goal. Propose a different missing idea.");
    const known = this.repo.knownSet([premiseId], ctx.jobId).has(premiseId);
    // Either way the claim now taught needs its own visible lesson before any check.
    ctx.textSinceGrade = 0;
    ctx.askingCheck = false;
    const then = this.lessonTurn(ctx) ? "then end your turn: Lati asks you for the check next." : "then check again.";
    if (known) {
      if (this.isTarget(goalId, input.claimId)) {
        return "That premise is already known. It still counts as a proposal. Re-explain the original claim building on it, then end your turn with no card: Lati asks its check next, in its own step.";
      }
      return `That premise is already known. It still counts as a proposal. Re-explain the original claim building on it, ${then}`;
    }
    ctx.currentClaimId = premiseId;
    const claim = this.repo.claim(premiseId)!;
    return `Added. Teach it now, ${this.lessonTurn(ctx) ? "then end your turn: Lati asks you for its check next. After that, Lati returns to the original claim" : "then Lati returns to the original claim"}:\n${formatClaims([{ id: claim.id, name: claim.name, statement: claim.statement, status: "unknown" }])}`;
  }

  // ─── The learner changes the path ──────────────────────────────────────

  /**
   * The milestones as the tutor sees them, when the learner's words may ask to change them: a message, or something
   * written in a card, on a started goal that isn't closed. Null otherwise (and then `change_plan` isn't offered).
   */
  private pathFor(ctx: JobCtx): string | null {
    const goal = ctx.goalId ? this.repo.goal(ctx.goalId) : null;
    if (!goal || !isTreeGoal(goal) || goal.stage === "done") return null;
    const wrote = ctx.answered?.answer && !ctx.answered.answer.dontKnow && (ctx.answered.answer.text.trim() || ctx.answered.answer.reasoning.trim());
    if (ctx.kind !== "chat" && !((ctx.kind === "measure" || ctx.kind === "teach") && wrote)) return null;
    return formatPath(goal.outline!, goal.currentMilestoneId, this.treeState(goal).reached);
  }

  private toolChangePlan(ctx: JobCtx, input: ToolInput<"change_plan">): string {
    if (ctx.planChange) throw new ToolError("You already changed the plan this turn.");
    if (ctx.askedCard || ctx.cardUpdates.size > 0) throw new ToolError("This step already graded or asked something: change the plan before that, not after.");
    const change = this.pathChange(this.repo.goal(ctx.goalId!)!, input);
    ctx.planChange = { input, leaves: change.leaves };
    const said = [
      change.dropped.length > 0 ? `Dropped: ${change.dropped.map((m) => m.name).join(", ")}.` : "",
      input.add ? "What they want added is worked in next, in its own step." : "",
      change.next ? `${change.next.name} starts as soon as your turn ends.` : change.leaves ? "Nothing else is ready to start: they pick what's next in the plan." : "",
    ].filter(Boolean);
    return `${said.join(" ")} Tell them in a sentence or two what changed${change.leaves ? ", then end your turn. Don't teach or ask anything" : ""}.`;
  }

  /** Works a change out against the goal as it stands, or says why it can't be made. */
  private pathChange(goal: Goal, input: ToolInput<"change_plan">): PathChange {
    const drop = new Set(input.drop ?? []);
    if (drop.size === 0 && !input.start && !input.add) throw new ToolError("Say what to change: drop, start or add.");
    const { kept, reached } = this.treeState(goal);
    const byKey = new Map(kept.map((m) => [m.key, m]));
    const nameOf = (key: string) => goal.outline!.milestones.find((m) => m.key === key)!.name;
    const unknown = [...drop, ...(input.start ? [input.start] : [])].filter((k) => !byKey.has(k));
    if (unknown.length > 0) throw new ToolError(`Not on the plan: ${unknown.join(", ")}. Its milestones: ${kept.map((m) => m.key).join(", ")}. (Use add to bring a dropped one back.)`);
    if ((drop.size > 0 || input.start) && goal.currentMilestoneId && goal.currentMilestoneId === goal.capstoneClaimId) {
      throw new ToolError("The final task is under way: they can finish it, or wrap the goal up from the plan. Tell them so.");
    }
    for (const key of drop) if (reached.has(key)) throw new ToolError(`${nameOf(key)} is already reached, so it's behind them: leave it.`);
    if (kept.length > 0 && drop.size === kept.length && !input.add) throw new ToolError("That would drop every milestone. Ask them, in one sentence, what they want to learn instead.");
    if (input.start) {
      const m = byKey.get(input.start)!;
      if (drop.has(input.start)) throw new ToolError("A milestone can't be both dropped and started.");
      if (reached.has(input.start)) throw new ToolError(`${nameOf(input.start)} is already reached.`);
      if (m.row.stuck) throw new ToolError(`${nameOf(input.start)} is stuck: they can try it again, or drop it, from the plan. Tell them so.`);
      if (m.claimId === goal.currentMilestoneId) throw new ToolError(`They're already learning ${nameOf(input.start)}.`);
    }
    const milestones = goal.outline!.milestones.map((m) => {
      if (drop.has(m.key)) return { ...m, dropped: true };
      // What came after a dropped one stops waiting on it; one they asked for by name waits on nothing.
      return { ...m, after: m.after.filter((k) => !drop.has(k) && (m.key !== input.start || reached.has(k))) };
    });
    const dropped = kept.filter((m) => drop.has(m.key)).map((m) => ({ claimId: m.claimId, name: nameOf(m.key) }));
    const leaves = !!input.start || dropped.some((m) => m.claimId === goal.currentMilestoneId);
    let next: PathChange["next"] = null;
    if (leaves) {
      const { kept: left, ready } = this.treeState({ ...goal, outline: { ...goal.outline!, milestones } });
      const m = input.start ? byKey.get(input.start) : left.find((x) => ready.has(x.key) && !x.row.stuck);
      if (m) next = { claimId: m.claimId, name: nameOf(m.key) };
    }
    return { milestones, dropped, leaves, next };
  }

  /** Inside the job's commit: the path changes, the question of a milestone they left closes, and the next one starts. */
  private commitPlanChange(ctx: JobCtx, goal: Goal): void {
    const { input } = ctx.planChange!;
    const change = this.pathChange(goal, input);
    // Their words join the goal's brief, so the milestones still to come follow them too.
    const said = (ctx.answered ? [ctx.answered.answer!.text, ctx.answered.answer!.reasoning].filter((t) => t.trim()).join(" ") : this.repo
          .messagesForJob(ctx.chat.id, ctx.jobId)
          .filter((m) => m.role === "user")
          .flatMap((m) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])))
          .join(" ")).trim();
    const brief = said ? `${this.goalBrief(goal)}\nLater, changing the plan, they said: ${said.length > 300 ? `${said.slice(0, 299)}…` : said}` : this.goalBrief(goal);
    this.repo.updateGoal(goal.id, { outline: { ...goal.outline!, milestones: change.milestones, brief } });
    for (const m of change.dropped) {
      this.repo.logGoalChange(goal.id, m.claimId, "parked", null);
      this.repo.setMilestone(goal.id, m.claimId, { checkPending: false });
    }
    if (change.leaves) {
      const open = this.repo.openCard(ctx.chat.id);
      if (open) this.repo.removeCard(ctx.chat.id, open.id);
      this.repo.retireFailedJobs(ctx.chat.id);
      if (change.dropped.some((m) => m.claimId === goal.currentMilestoneId)) this.repo.updateGoal(goal.id, { currentMilestoneId: null, currentClaimId: null, checkDue: null });
    }
    const text = [change.dropped.length > 0 ? `Dropped from the plan: ${change.dropped.map((m) => m.name).join(", ")}.` : "", change.next ? `Next: ${change.next.name}.` : ""].filter(Boolean).join(" ");
    if (text) this.repo.insertMessage(ctx.chat.id, "system", [{ type: "notice", tone: "info", text, action: "show-plan" }]);
    if (input.add) ctx.nextInputs.push({ type: "outline", text: input.add });
    if (change.next) ctx.nextInputs.push(this.setMilestoneCurrent(goal.id, change.next.claimId));
  }

  // ─── Tree goals: the outline, milestones one at a time, the final task ──

  private milestoneRow(goalId: string, claimId: string): GoalClaimRow | null {
    return this.repo.goalClaims(goalId).find((r) => r.claimId === claimId) ?? null;
  }

  /** No step is running or waiting in this chat. */
  private idle(chatId: string): boolean {
    const rt = this.runtimes.get(chatId);
    return !rt?.running && (rt?.queue.length ?? 0) === 0;
  }

  /**
   * After Start: the outline as it would stand with this input. Kept milestones stay exactly as they were, except that
   * one not reached and not current takes back a dropped milestone coming back into its order (as the input says); new
   * and returning ones take the order the input gives them.
   */
  private mergedOrder(goal: Goal, input: OutlineInput): { key: string; after: string[] }[] {
    const old = goal.outline!;
    const kept = new Set(old.milestones.filter((m) => !m.dropped).map((m) => m.key));
    const returning = new Set(old.milestones.filter((m) => m.dropped && input.milestones.some((x) => x.key === m.key)).map((m) => m.key));
    const joining = input.milestones.filter((m) => !kept.has(m.key));
    const live = new Set([...kept, ...joining.map((m) => m.key)]);
    const reached = new Set(this.repo.goalClaims(goal.id).filter((r) => r.reachedAt).map((r) => r.claimId));
    const keptOrder = old.milestones
      .filter((m) => !m.dropped)
      .map((m) => {
        const frozen = !m.claimId || reached.has(m.claimId) || m.claimId === goal.currentMilestoneId;
        const said = input.milestones.find((x) => x.key === m.key)?.after ?? [];
        const back = frozen ? [] : said.filter((a) => returning.has(a) && !m.after.includes(a));
        return { key: m.key, after: [...m.after, ...back] };
      });
    return [...keptOrder, ...joining.map((m) => ({ key: m.key, after: m.after.filter((k) => live.has(k)) }))];
  }

  private toolSetOutline(ctx: JobCtx, input: OutlineInput): string {
    const goal = this.repo.goal(ctx.goalId!)!;
    if (ctx.pendingOutline) throw new ToolError("You already wrote the outline this turn. End your turn.");
    const started = goal.outline?.startedAt ? goal.outline : null;
    // After Start, every kept milestone must still be there (as it was); a dropped one comes back by its key.
    const kept = started ? new Set(started.milestones.filter((m) => !m.dropped).map((m) => m.key)) : null;
    const draft = { capstone: input.capstone ?? (started?.capstone ? { name: started.capstone.name } : null), milestones: input.milestones };
    const problem = outlineProblem(draft, kept ? [...kept] : null);
    if (problem) throw new ToolError(problem);
    // Each milestone (and the capstone) becomes its own claim: two can't say the same thing.
    const statements = new Map<string, string>();
    for (const m of [...input.milestones, ...(input.capstone ? [{ name: input.capstone.name, statement: input.capstone.statement }] : [])]) {
      const n = normalizeStatement(m.statement);
      if (statements.has(n)) throw new ToolError(`"${statements.get(n)}" and "${m.name}" say the same thing. Reword one.`);
      statements.set(n, m.name);
    }
    if (!started) {
      if (input.subject.length > 48) throw new ToolError("Shorten the subject to 48 characters or fewer: it names the goal everywhere.");
      if (!input.reading) throw new ToolError("Add reading: how you read their goal.");
      if (ctx.fromStart && !input.question) throw new ToolError("Ask your question about that assumption.");
      if (input.replies && !input.question) throw new ToolError("Replies answer a question; add the question or drop the replies.");
    }
    if (started) {
      const fresh = input.milestones.filter((m) => !kept!.has(m.key));
      if (fresh.length === 0) throw new ToolError("Nothing new to add: include at least one new milestone, or just answer.");
      // The order as it would be saved (kept milestones keep theirs) must have no loop either.
      const merged = this.mergedOrder(goal, input);
      const loop = orderLoop(merged);
      if (loop) {
        const name = (k: string) => input.milestones.find((m) => m.key === k)?.name ?? started.milestones.find((m) => m.key === k)?.name ?? k;
        throw new ToolError(`"${name(loop[0])}" can't come after "${name(loop[1])}": "${name(loop[1])}" already comes after "${name(loop[0])}" in the plan as it stands.`);
      }
      // A new one can't be an idea this goal already holds (a dropped one brought back keeps its own claim).
      const inGoal = new Set(this.repo.goalClaims(goal.id).map((r) => r.claimId));
      for (const m of fresh) {
        // A dropped one brought back keeps its own claim (one unticked before Start never had one).
        if (started.milestones.some((x) => x.key === m.key && x.claimId && inGoal.has(x.claimId))) continue;
        const twin = this.repo.committedClaimByNorm(normalizeStatement(m.statement));
        if (twin && inGoal.has(twin.id)) throw new ToolError(`"${m.name}" is already an idea in this goal ("${twin.name}"). Reword it as a step of its own, or leave it out.`);
      }
      if (!goal.capstoneClaimId && input.capstone) {
        const twin = this.repo.committedClaimByNorm(normalizeStatement(input.capstone.statement));
        if (twin && inGoal.has(twin.id)) throw new ToolError(`The capstone "${input.capstone.name}" is already an idea in this goal ("${twin.name}"). Reword it as what holds the whole subject together.`);
      }
    }
    ctx.pendingOutline = input;
    return started ? "Saved. Lati adds them to the plan. End your turn; write nothing more." : "Saved. Lati shows the learner the outline to shape and start. End your turn; write nothing more.";
  }

  /** An outline turn's outline, saved with the job (an aborted turn changes nothing). */
  private commitOutline(ctx: JobCtx, goal: Goal): void {
    const input = ctx.pendingOutline;
    if (!input) return;
    const revision = goal.outlineRevision + 1;
    if (!goal.outline?.startedAt) {
      const outline: GoalOutline = {
        subject: input.subject,
        capstone: input.milestones.length >= 2 ? input.capstone : null,
        milestones: input.milestones.map((m) => ({ key: m.key, name: m.name, statement: m.statement, canDo: m.canDo, preview: m.preview, after: m.after })),
        ...(input.reading ? { reading: input.reading } : {}),
        ...(input.question ? { question: input.question } : {}),
        ...(input.question && input.replies ? { replies: input.replies } : {}),
        startedAt: null,
      };
      this.repo.updateGoal(goal.id, { outline, outlineRevision: revision });
      this.repo.insertMessage(ctx.chat.id, "tutor", [{ type: "outline", revision, outline }]);
      // The subject names the goal, while the chat still has a title Lati gave it (read now: a rename during the turn stays).
      const title = this.repo.chat(ctx.chat.id)?.title;
      // (The sidebar hears of it with the rest of the step, once it's committed.)
      // A subject another goal already goes by stays off, so two goals never read the same in the sidebar.
      const earlier = this.repo.messages(ctx.chat.id).flatMap((m) => m.parts.flatMap((p) => (p.type === "outline" ? [p.outline.subject] : [])));
      if (title !== undefined && title !== outline.subject && (title === autoTitle(goal.title) || earlier.includes(title)) && !this.repo.goalChatTitled(outline.subject, ctx.chat.id)) {
        this.repo.renameChat(ctx.chat.id, outline.subject);
      }
      return;
    }
    // After Start: new milestones join, materialised now; a dropped one named again comes back; the rest stay as they were.
    const old = goal.outline;
    const kept = new Set(old.milestones.filter((m) => !m.dropped).map((m) => m.key));
    const joining = input.milestones.filter((m) => !kept.has(m.key));
    const live = new Set([...kept, ...joining.map((m) => m.key)]);
    const rows = new Set(this.repo.goalClaims(goal.id).map((r) => r.claimId));
    let order = Math.max(-1, ...this.repo.goalClaims(goal.id).map((r) => r.milestoneOrder ?? -1)) + 1;
    const milestones = old.milestones.map((m) => ({ ...m }));
    const orderOf = new Map(this.mergedOrder(goal, input).map((m) => [m.key, m.after]));
    for (const m of joining) {
      const after = orderOf.get(m.key) ?? m.after.filter((k) => live.has(k));
      const back = milestones.find((x) => x.key === m.key);
      if (back?.claimId && rows.has(back.claimId)) {
        Object.assign(back, { dropped: false, after });
        this.repo.logGoalChange(goal.id, back.claimId, "unparked", null);
        // Brought back, it starts a fresh attempt (whatever it was before it was dropped).
        this.repo.setMilestone(goal.id, back.claimId, { stuck: false, attemptFrom: nowIso(), checkPending: false });
        continue;
      }
      const claimId = this.materialise(goal, ctx.chat, m, order++);
      const entry = { key: m.key, name: m.name, statement: m.statement, canDo: m.canDo, preview: m.preview, after, claimId };
      if (back) Object.assign(back, entry, { dropped: false });
      else milestones.push(entry);
    }
    // A dropped milestone coming back also takes back its place in what kept ones (not reached, not current) come after.
    for (const m of milestones) if (kept.has(m.key)) m.after = orderOf.get(m.key) ?? m.after;
    let capstoneClaimId = goal.capstoneClaimId;
    let capstone = old.capstone;
    if (!capstoneClaimId && milestones.filter((m) => !m.dropped).length >= 2 && input.capstone) {
      capstone = input.capstone;
      capstoneClaimId = this.materialise(goal, ctx.chat, input.capstone, null);
    }
    this.repo.updateGoal(goal.id, { outline: { ...old, milestones, capstone }, outlineRevision: revision, capstoneClaimId });
    // A final task under way closes again: the new milestone has to be reached first. What was met stays met.
    if (goal.currentMilestoneId && goal.currentMilestoneId === goal.capstoneClaimId) {
      const open = this.repo.openCard(ctx.chat.id);
      if (open && open.claimIds.includes(goal.currentMilestoneId)) this.repo.removeCard(ctx.chat.id, open.id);
      this.repo.updateGoal(goal.id, { currentMilestoneId: null, currentClaimId: null, checkDue: null });
    }
    const names = joining.map((m) => m.name).join(", ");
    this.repo.insertMessage(ctx.chat.id, "system", [{ type: "notice", tone: "progress", text: `Added to the plan: ${names}.`, action: "show-plan" }]);
  }

  /** A milestone (or the final task) becomes a claim and a target row of the goal, its own branch's root. */
  private materialise(goal: Goal, chat: Chat, m: { name: string; statement: string; canDo: string }, order: number | null): string {
    const existing = this.repo.committedClaimByNorm(normalizeStatement(m.statement));
    const claimId = existing?.id ?? this.repo.insertClaim({ name: m.name, statement: m.statement, jobId: null }).id;
    if (!existing) this.repo.addSource(claimId, "chat", chat.id, chat.title, null);
    if (!this.repo.addGoalClaim(goal.id, claimId, "target", 0, null)) throw new Error(`"${m.name}" is already part of this goal. Reword one of them in the chat.`);
    this.repo.setBranch(goal.id, claimId, claimId, !existing);
    this.repo.setMilestone(goal.id, claimId, { milestoneOrder: order, canDo: m.canDo });
    return claimId;
  }

  /**
   * Start on the outline card: the ticked milestones become the goal's (what came after an unticked one stops waiting),
   * with a capstone when two or more are kept, and the first one that can start begins.
   */
  startOutline(goalId: string, revision: number, keep: readonly string[]): void {
    const goal = this.repo.goal(goalId);
    if (!goal?.outline) throw new Error("This goal has no outline yet.");
    if (goal.outline.startedAt) throw new Error("This goal has already started.");
    if (revision !== goal.outlineRevision) throw new Error("The outline changed: start from the newest one.");
    if (!this.idle(goal.chatId)) throw new Error("Wait for the tutor to finish, then start.");
    const keys = new Set(keep);
    const unknown = [...keys].filter((k) => !goal.outline!.milestones.some((m) => m.key === k));
    if (unknown.length > 0 || keys.size === 0) throw new Error("Tick at least one milestone.");
    transaction(this.repo.db, () => {
      const outline = goal.outline!;
      const milestones = outline.milestones.map((m) => (keys.has(m.key) ? { ...m, after: m.after.filter((k) => keys.has(k)) } : { ...m, dropped: true }));
      let order = 0;
      for (const m of milestones) if (!m.dropped) m.claimId = this.materialise(goal, this.mustChat(goal.chatId), m, order++);
      const capstone = keys.size >= 2 ? outline.capstone : null;
      const capstoneClaimId = capstone ? this.materialise(goal, this.mustChat(goal.chatId), { ...capstone }, null) : null;
      // What shaping settled, fixed now for every later job (written before the "Start:" message).
      const brief = this.shapingBrief(goal);
      const now = nowIso();
      this.repo.updateGoal(goal.id, { outline: { ...outline, capstone, milestones, startedAt: now, startedRevision: revision, brief }, capstoneClaimId, stage: "teach", startDate: now });
      const names = milestones.filter((m) => !m.dropped).map((m) => m.name);
      this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Start: ${names.join(", ")}.` }]);
      this.repo.retireFailedJobs(goal.chatId, "scope");
      const first = startable(milestones, new Set())[0]!;
      this.beginMilestone(goal.id, first.claimId!);
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** Make a milestone the current one and queue its step: its branch first (once), then wherever it left off. */
  private beginMilestone(goalId: string, claimId: string): void {
    this.enqueue(this.repo.goal(goalId)!.chatId, this.setMilestoneCurrent(goalId, claimId));
  }

  /** Make a milestone the current one; returns its first step, for the caller to queue. */
  private setMilestoneCurrent(goalId: string, claimId: string): JobInput {
    const goal = this.repo.goal(goalId)!;
    const row = this.milestoneRow(goalId, claimId)!;
    const now = nowIso();
    // A milestone left with its check due keeps it for when it resumes; one resuming gets its own back.
    const leaving = goal.currentMilestoneId;
    if (leaving && leaving !== claimId && goal.checkDue === leaving) this.repo.setMilestone(goalId, leaving, { checkPending: true });
    if (row.checkPending) this.repo.setMilestone(goalId, claimId, { checkPending: false });
    if (!row.measureFrom) this.repo.setMilestone(goalId, claimId, { measureFrom: now });
    if (!row.attemptFrom) this.repo.setMilestone(goalId, claimId, { attemptFrom: now });
    this.repo.updateGoal(goalId, { currentMilestoneId: claimId, currentClaimId: null, checkDue: row.checkPending || (goal.checkDue === claimId && leaving === claimId) ? claimId : null });
    return row.expanded ? { type: "continue" } : { type: "expand", milestoneId: claimId };
  }

  /** The milestones as they stand: kept ones with their rows, and which can start. */
  private treeState(goal: Goal): { kept: { key: string; claimId: string; after: string[]; row: GoalClaimRow }[]; reached: Set<string>; ready: Set<string> } {
    const rows = new Map(this.repo.goalClaims(goal.id).map((r) => [r.claimId, r]));
    const kept = goal
      .outline!.milestones.filter((m) => !m.dropped && m.claimId && rows.has(m.claimId))
      .map((m) => ({ key: m.key, claimId: m.claimId!, after: m.after, row: rows.get(m.claimId!)! }));
    const reached = new Set(kept.filter((m) => m.row.reachedAt).map((m) => m.key));
    const keptKeys = new Set(kept.map((m) => m.key));
    const ready = new Set(kept.filter((m) => !reached.has(m.key) && m.after.every((a) => !keptKeys.has(a) || reached.has(a))).map((m) => m.key));
    return { kept, reached, ready };
  }

  /** Start (or switch to) a milestone, try a stuck one again, or drop one. */
  milestoneAction(goalId: string, key: string, action: "start" | "retry" | "drop"): void {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal)) throw new Error("This goal has no milestones.");
    if (goal.stage === "done") throw new Error("This goal is closed. Keep going to reopen it.");
    const m = goal.outline!.milestones.find((x) => x.key === key);
    if (!m || m.dropped || !m.claimId) throw new Error("That milestone isn't part of this goal.");
    const row = this.milestoneRow(goal.id, m.claimId);
    if (!row) throw new Error("That milestone's idea was deleted from your map.");
    if (!this.idle(goal.chatId)) throw new Error("Wait for the tutor to finish first.");
    const { ready } = this.treeState(goal);
    if (action === "drop") {
      if (row.reachedAt) throw new Error("A reached milestone stays part of the goal.");
      if (goal.currentMilestoneId && goal.currentMilestoneId === goal.capstoneClaimId) throw new Error("Finish or wrap up the final task first.");
      transaction(this.repo.db, () => {
        // What came after it stops waiting on it.
        const milestones = goal.outline!.milestones.map((x) => (x.key === key ? { ...x, dropped: true } : { ...x, after: x.after.filter((a) => a !== key) }));
        this.repo.updateGoal(goal.id, { outline: { ...goal.outline!, milestones } });
        // Only the milestone's own claim is set aside: its ideas stay available to other branches.
        this.repo.logGoalChange(goal.id, m.claimId!, "parked", null);
        this.repo.setMilestone(goal.id, m.claimId!, { checkPending: false });
        if (goal.currentMilestoneId === m.claimId) {
          const open = this.repo.openCard(goal.chatId);
          if (open) this.repo.removeCard(goal.chatId, open.id);
          this.repo.updateGoal(goal.id, { currentMilestoneId: null, currentClaimId: null, checkDue: null });
          this.repo.retireFailedJobs(goal.chatId);
        }
        this.repo.insertMessage(goal.chatId, "system", [{ type: "notice", tone: "info", text: `Dropped "${m.name}" from the plan.` }]);
      });
    } else if (action === "retry") {
      if (!row.stuck) throw new Error("That milestone isn't stuck.");
      if (!ready.has(key)) throw new Error("That milestone comes after others that aren't reached yet.");
      if (goal.currentMilestoneId && goal.currentMilestoneId !== m.claimId && goal.currentMilestoneId === goal.capstoneClaimId) throw new Error("Finish or wrap up the final task first.");
      if (goal.currentMilestoneId !== m.claimId && this.openCard(goal.chatId)) throw new Error("Answer the open question first (or skip it), then switch.");
      transaction(this.repo.db, () => {
        // A fresh attempt: a new budget of checks and premises, and what its branch set aside during the last attempt
        // comes back (ideas set aside before it stay aside).
        const parked = this.repo.parkedSet(goal.id, null);
        const lastAttempt = new Set(this.repo.parkedSince(goal.id, row.attemptFrom));
        for (const r of this.repo.goalClaims(goal.id)) {
          if (r.branch === m.claimId && r.claimId !== m.claimId && parked.has(r.claimId) && lastAttempt.has(r.claimId)) this.repo.logGoalChange(goal.id, r.claimId, "unparked", null);
        }
        this.repo.setMilestone(goal.id, m.claimId!, { stuck: false, attemptFrom: nowIso(), checkPending: false });
        this.repo.retireFailedJobs(goal.chatId);
        this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Try again: ${m.name}.` }]);
        this.beginMilestone(goal.id, m.claimId!);
      });
    } else {
      if (row.reachedAt) throw new Error("That milestone is already reached.");
      if (row.stuck) throw new Error("That milestone is stuck: try it again, or drop it.");
      if (!ready.has(key)) throw new Error("That milestone comes after others that aren't reached yet.");
      if (goal.currentMilestoneId === m.claimId && goal.stage !== "paused") throw new Error("You're already learning it.");
      if (this.openCard(goal.chatId)) throw new Error("Answer the open question first (or skip it), then switch.");
      transaction(this.repo.db, () => {
        // A failed step of the milestone being left isn't something to retry any more.
        this.repo.retireFailedJobs(goal.chatId);
        this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Start: ${m.name}.` }]);
        this.beginMilestone(goal.id, m.claimId!);
      });
    }
    this.deps.emit({ type: "graph.changed" });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /**
   * A milestone was reached in writing: recorded once, and the goal pauses (nothing starts on its own). A goal with no
   * final task whose kept milestones are all reached is done.
   */
  private milestoneReached(goal: Goal, chatId: string): void {
    const id = goal.currentMilestoneId!;
    if (id === goal.capstoneClaimId) {
      this.closeTree(goal, chatId, "reached");
      return;
    }
    const row = this.milestoneRow(goal.id, id);
    if (row && !row.reachedAt) this.repo.setMilestone(goal.id, id, { reachedAt: nowIso() });
    this.repo.updateGoal(goal.id, { currentMilestoneId: null, currentClaimId: null, checkDue: null });
    const after = this.repo.goal(goal.id)!;
    const { kept, reached } = this.treeState(after);
    if (!after.capstoneClaimId && kept.length > 0 && reached.size === kept.length) {
      this.closeTree(after, chatId, "reached");
      return;
    }
    const key = goal.outline!.milestones.find((m) => m.claimId === id)?.key;
    if (key) this.repo.insertMessage(chatId, "tutor", [{ type: "milestone", event: "reached", key }]);
  }

  private closeTree(goal: Goal, chatId: string, reason: "reached" | "wrapped"): void {
    const now = nowIso();
    if (reason === "reached" && goal.capstoneClaimId) {
      const row = this.milestoneRow(goal.id, goal.capstoneClaimId);
      if (row && !row.reachedAt) this.repo.setMilestone(goal.id, goal.capstoneClaimId, { reachedAt: now });
    }
    this.repo.updateGoal(goal.id, { stage: "done", closedReason: reason, closedAt: now, currentMilestoneId: null, currentClaimId: null, checkDue: null });
    const { kept, reached } = this.treeState(goal);
    this.repo.insertMessage(chatId, "system", [
      { type: "notice", tone: "progress", text: reason === "reached" ? "Goal reached." : `Wrapped up here: ${reached.size} of ${kept.length} milestones reached.` },
    ]);
  }

  /** Every kept milestone reached (at least one): start the final task, a check step with no lesson. */
  startCapstone(goalId: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal) || !goal.capstoneClaimId) throw new Error("This goal has no final task.");
    if (goal.stage === "done") throw new Error("This goal is closed.");
    if (goal.currentMilestoneId === goal.capstoneClaimId) throw new Error("The final task is already under way.");
    if (!this.milestoneRow(goal.id, goal.capstoneClaimId)) throw new Error("The final task's idea was deleted from your map.");
    if (!this.idle(goal.chatId)) throw new Error("Wait for the tutor to finish first.");
    if (this.openCard(goal.chatId)) throw new Error("Answer the open question first.");
    const { kept, reached } = this.treeState(goal);
    if (reached.size === 0 || reached.size < kept.length) throw new Error("The final task opens once every milestone is reached.");
    transaction(this.repo.db, () => {
      // Its criteria: the milestones' skills (grouped past six), keeping what was met before; the tradeoff stays.
      const names = new Map(goal.outline!.milestones.map((m) => [m.key, m.canDo]));
      const old = new Map((goal.capstoneRubric ?? []).map((r) => [r.id, r]));
      // Credit is by milestone: a skill already shown stays shown (its criterion kept as it was); only the skills still
      // to show are grouped (past six) into new criteria.
      const metBefore = (goal.capstoneRubric ?? []).filter((r) => r.met && r.id.startsWith("m:"));
      const shown = new Set(metBefore.flatMap((r) => r.id.slice(2).split("+")));
      const keptKeys = new Set(kept.map((m) => m.key));
      const stillShown = metBefore.filter((r) => r.id.slice(2).split("+").every((k) => keptKeys.has(k)));
      const toShow = capstoneCriteria(kept.filter((m) => !shown.has(m.key)).map((m) => ({ key: m.key, canDo: names.get(m.key)! })));
      const rubric: RubricItem[] = [...stillShown, ...toShow.map((c) => ({ ...c, met: false }))];
      const tradeoff = old.get(TRADEOFF_ID);
      if (tradeoff) rubric.push(tradeoff);
      this.repo.updateGoal(goal.id, { capstoneRubric: rubric, currentMilestoneId: goal.capstoneClaimId, currentClaimId: goal.capstoneClaimId, checkDue: goal.capstoneClaimId });
      this.repo.setMilestone(goal.id, goal.capstoneClaimId!, { attemptFrom: nowIso() });
      this.repo.retireFailedJobs(goal.chatId);
      this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: "Start the final task." }]);
      this.enqueue(goal.chatId, { type: "continue" });
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** The final task's job: the criteria still to show (all of them the first time), and whether a tradeoff is needed. */
  private capstoneTaskSpec(goal: Goal): { criteria: string[]; needTradeoff: boolean } {
    const rubric = goal.capstoneRubric ?? [];
    const open = rubric.filter((r) => !r.met || r.id === TRADEOFF_ID);
    const skills = rubric.filter((r) => r.id !== TRADEOFF_ID).length;
    return { criteria: open.map((r) => r.criterion), needTradeoff: skills >= 2 && !rubric.some((r) => r.id === TRADEOFF_ID) };
  }

  /**
   * The criteria a probe or check card is graded on: a milestone's (written by the tutor for this case: its skill, then
   * one per preview line), or the final task's (Lati's: those not met yet, plus the tradeoff the tutor names once).
   */
  private cardRubric(goalId: string, claimId: string, input: ToolInput<"ask">): RubricItem[] | undefined {
    const goal = this.repo.goal(goalId)!;
    if (!isTreeGoal(goal)) return undefined;
    if (claimId === goal.capstoneClaimId) {
      const spec = this.capstoneTaskSpec(goal);
      const rubric = (goal.capstoneRubric ?? []).filter((r) => !r.met || r.id === TRADEOFF_ID).map((r) => ({ ...r, met: null }));
      if (spec.needTradeoff) {
        if (!input.tradeoff) throw new ToolError("Name the one concrete tradeoff between milestones this task makes them weigh, in `tradeoff`.");
        rubric.push({ id: TRADEOFF_ID, criterion: input.tradeoff, met: null });
      }
      return rubric;
    }
    const m = this.milestoneSpec(goalId, claimId);
    if (!m) return undefined;
    const want = m.preview.length + 1;
    if (!input.rubric || input.rubric.length !== want) {
      throw new ToolError(`Give exactly ${want} criteria in \`rubric\`, applied to your case: first "${m.canDo}", then one for each of: ${m.preview.join("; ")}.`);
    }
    return input.rubric.map((criterion, i) => ({ id: `c${i + 1}`, criterion, met: null }));
  }

  /**
   * A card with criteria, graded one at a time: exactly one result per id. The card's verdict is its own; on the final
   * task, what's met stays met, and the goal is reached once every criterion has been met.
   */
  private gradeRubric(
    ctx: JobCtx,
    card: Card,
    given: readonly { id: string; met: boolean }[] | undefined,
  ): { card: "correct" | "partial" | "wrong"; evidence: "correct" | "partial" | "wrong"; rubric: RubricItem[] } {
    const ids = card.rubric!.map((r) => r.id);
    if (!given) throw new ToolError(`Grade this card with rubric: one { id, met } for each of ${ids.join(", ")}.`);
    const got = given.map((r) => r.id);
    if (got.length !== ids.length || new Set(got).size !== got.length || got.some((id) => !ids.includes(id))) {
      throw new ToolError(`Give exactly one result per criterion: ${ids.join(", ")}.`);
    }
    const met = new Map(given.map((r) => [r.id, r.met]));
    const rubric = card.rubric!.map((r) => ({ ...r, met: met.get(r.id)! }));
    const verdict = (items: readonly { met: boolean | null }[]) => (items.every((r) => r.met) ? "correct" : items.some((r) => r.met) ? "partial" : "wrong");
    const goal = this.repo.goal(ctx.goalId!)!;
    if (card.claimIds[0] !== goal.capstoneClaimId) return { card: verdict(rubric), evidence: verdict(rubric), rubric };
    // Skills met stay met; the tradeoff is tested again each time, and counts as this task's answer showed it.
    const merged = (goal.capstoneRubric ?? []).map((r) => ({ ...r, met: r.id === TRADEOFF_ID && met.has(r.id) ? met.get(r.id)! : r.met || met.get(r.id) === true }));
    for (const r of rubric) if (!merged.some((x) => x.id === r.id)) merged.push(r);
    ctx.capstoneRubric = merged;
    return { card: verdict(rubric), evidence: verdict(merged), rubric };
  }

  /** Final tasks answered since it last started without every criterion met (a partial is stored as checked_wrong too). */
  capstoneMisses(goal: Goal): number {
    if (!goal.capstoneClaimId) return 0;
    const since = this.milestoneRow(goal.id, goal.capstoneClaimId)?.attemptFrom ?? null;
    return this.repo.evidence(goal.capstoneClaimId, null).filter((e) => e.goalId === goal.id && e.cardKind === "check" && e.type === "checked_wrong" && (!since || e.createdAt > since)).length;
  }

  /** After Start: add milestones, in the learner's words (the outline step writes them in). */
  addMilestones(goalId: string, text: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal)) throw new Error("This goal has no outline to add to.");
    if (goal.stage === "done") throw new Error("This goal is closed. Keep going to reopen it.");
    transaction(this.repo.db, () => {
      const message = this.repo.insertMessage(goal.chatId, "user", [{ type: "text", text: `Add to the plan: ${text}` }]);
      const jobId = this.enqueue(goal.chatId, { type: "outline", text });
      this.repo.setMessageJob(message.id, jobId);
    });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** Close a tree goal before its final task: what was reached stays reached. */
  wrapUp(goalId: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal)) throw new Error("Only a goal with milestones can be wrapped up.");
    if (goal.stage === "done") throw new Error("This goal is already closed.");
    this.supersede(goal.chatId);
    transaction(this.repo.db, () => {
      const open = this.repo.openCard(goal.chatId);
      if (open) this.repo.removeCard(goal.chatId, open.id);
      this.closeTree(goal, goal.chatId, "wrapped");
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** Reopen a wrapped-up goal, paused: the learner picks the milestone. */
  keepGoing(goalId: string): void {
    const goal = this.repo.goal(goalId);
    if (!goal || !isTreeGoal(goal) || goal.stage !== "done" || goal.closedReason !== "wrapped") throw new Error("Only a wrapped-up goal can be reopened.");
    transaction(this.repo.db, () => {
      this.repo.updateGoal(goal.id, { stage: "teach", closedReason: null, closedAt: null, currentMilestoneId: null, currentClaimId: null });
      this.repo.insertMessage(goal.chatId, "system", [{ type: "notice", tone: "info", text: "Back on. Pick the milestone to continue with.", action: "show-plan" }]);
    });
    this.deps.emit({ type: "chats.changed" });
    this.deps.emit({ type: "chat.changed", chatId: goal.chatId });
  }

  /** Text for a milestone stuck card's message and the commit: stuck, and the goal pauses on it. */
  private markStuck(goal: Goal, chatId: string): void {
    const id = goal.currentMilestoneId;
    if (!id || id === goal.capstoneClaimId) return;
    this.repo.setMilestone(goal.id, id, { stuck: true });
    this.repo.updateGoal(goal.id, { currentClaimId: null, checkDue: null });
    const key = goal.outline!.milestones.find((m) => m.claimId === id)?.key;
    if (key) this.repo.insertMessage(chatId, "tutor", [{ type: "milestone", event: "stuck", key }]);
  }

  /** A goal's target whose lesson this step wrote (no card): its check comes next, in its own step. */
  private targetLessonDone(ctx: JobCtx): boolean {
    return (
      ctx.kind === "teach" &&
      !ctx.checkStep &&
      ctx.stepKind === "teach" &&
      !!ctx.goalId &&
      !!ctx.currentClaimId &&
      (!ctx.requirePropose || ctx.called.has("propose_premise")) &&
      ctx.textSinceGrade >= 40 &&
      this.isTarget(ctx.goalId, ctx.currentClaimId)
    );
  }

  // ─── After commit ──────────────────────────────────────────────────────

  private afterCommit(ctx: JobCtx): void {
    const now = new Date();
    // A "too easy" mark's outcome, in the same commit as its grade: the test-out probe it opened, or nothing ("lapsed").
    for (const source of ctx.optInSources) {
      if (!this.repo.evidenceRow(source)) continue;
      this.repo.setEvidenceOptIn(source, ctx.optInProbe?.source === source ? ctx.optInProbe.cardId : "lapsed");
    }
    for (const [cardId, update] of ctx.cardUpdates) {
      this.repo.updateCard(ctx.chat.id, cardId, (c) => ({ ...c, verdict: update.verdict, feedback: update.feedback, ...(update.rubric ? { rubric: update.rubric } : {}) }));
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
    let goal = this.repo.goal(ctx.goalId)!;
    if (ctx.kind === "scope") {
      this.commitOutline(ctx, goal);
      return;
    }
    if (ctx.planChange) {
      this.commitPlanChange(ctx, goal);
      if (ctx.planChange.leaves) return;
      goal = this.repo.goal(goal.id)!;
    }
    if (ctx.capstoneRubric) this.repo.updateGoal(goal.id, { capstoneRubric: ctx.capstoneRubric });
    if (ctx.kind === "teach" && ctx.currentClaimId && this.isTarget(goal.id, ctx.currentClaimId)) {
      // Its check was asked: nothing due any more. Its lesson ended with no card: the check comes next, on its own.
      if (ctx.askedKind === "check") this.repo.updateGoal(goal.id, { checkDue: null });
      else if (this.targetLessonDone(ctx) && !this.openCard(ctx.chat.id)) this.repo.updateGoal(goal.id, { checkDue: ctx.currentClaimId });
    }
    if (ctx.kind === "draft" && ctx.draftSubmitted) {
      // A tree goal's milestone: its branch is drafted, and its questions come next.
      if (isTreeGoal(goal) && goal.currentMilestoneId) this.repo.setMilestone(goal.id, goal.currentMilestoneId, { expanded: true });
      else this.repo.updateGoal(goal.id, { stage: "measure" });
      // Nothing to ask (say every part is known already, and no target probe is due): straight to the plan.
      if (!ctx.askedCard && this.plan(goal.id, null).done) ctx.continueAfter = this.finishMeasuring(goal.id, ctx.chat.id);
      // The draft usually asks the first question itself; if it didn't, Measure picks up.
      else if (!ctx.askedCard) ctx.continueAfter = true;
      return;
    }
    if (goal.stage === "measure" && (ctx.kind === "measure" || ctx.measureComplete)) {
      // Not while a question is still open.
      if (!this.openCard(ctx.chat.id) && this.plan(goal.id, null).done && this.finishMeasuring(goal.id, ctx.chat.id)) ctx.continueAfter = true;
      return;
    }
    if (ctx.stuck && isTreeGoal(goal)) {
      this.markStuck(goal, ctx.chat.id);
      return;
    }
    goal = this.repo.goal(goal.id)!;
    if (goal.stage === "teach" && isTreeGoal(goal)) {
      const { states } = this.goalState(goal.id, null);
      if (targetHeld(states)) this.milestoneReached(goal, ctx.chat.id);
      // A Teach job that commits with no card waiting (say the learner set its claim aside mid-job) needs a next step.
      else if (ctx.kind === "teach" && !this.openCard(ctx.chat.id)) ctx.continueAfter = true;
      return;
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

/** The words Lati itself writes in a job's error column to mean something (moved on from, never sent, no Retry). */
const MARKERS = new Set(["superseded", "retired", "not sent"]);

/** A failure's text, as stored: never one of the markers (a provider could fail with any text). */
const asErrorText = (message: string) => (MARKERS.has(message.trim().toLowerCase()) ? `Failed: ${message}` : message);

/** A tree goal's milestone (or final task) is held: reached in writing, never just set aside. */
const targetHeld = (states: readonly { target: boolean; known: boolean }[]) => states.some((s) => s.target && s.known);

/** A copy in random order (Fisher–Yates). */
function shuffle<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
