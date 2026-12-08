import { z } from "zod";

// ─── Learning vocabulary (see docs/mvp-spec.md "Words we use") ─────────────

export const EvidenceType = z.enum([
  "taught",
  "explained_back",
  "checked_correct",
  "checked_wrong",
  "recalled",
  "missed",
  "self_reported",
]);
export type EvidenceType = z.infer<typeof EvidenceType>;

export * from "./confidence.ts";
/** How sure the learner is, from 1 (unsure) to 5 (sure). A right answer below CONFIDENT is a guess, not recall. */
export const Confidence = z.number().int().min(1).max(5);
export type Confidence = z.infer<typeof Confidence>;

/**
 * Stored: draft, measure, plan, teach, done. A tree goal stores only draft (shaping), teach (learning) and done; its
 * `stage` as read is its current step: the milestone's (draft while its branch is drafted, measure, teach), teach on
 * the final task, or "paused" between milestones (and while one is stuck).
 */
export const Stage = z.enum(["draft", "measure", "plan", "teach", "paused", "done"]);
export type Stage = z.infer<typeof Stage>;

export const ChatKind = z.enum(["goal", "practice", "free"]);
export type ChatKind = z.infer<typeof ChatKind>;

export const ClaimStatus = z.enum(["known", "unknown", "parked", "pending"]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export interface Claim {
  id: string;
  name: string;
  statement: string;
  aliases: string[];
  origin: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Edge {
  id: string;
  premiseId: string;
  claimId: string;
  createdAt: string;
}

export interface Evidence {
  id: string;
  claimId: string;
  type: EvidenceType;
  confidence: Confidence | null;
  chatId: string | null;
  goalId: string | null;
  /** The card that produced it: "measure" clicks place an idea in its goal and never make it known. */
  cardKind?: string | null;
  /** Answered in the learner's own words (false: picked from choices; null: recorded before this was kept). */
  written?: boolean | null;
  /** A tree goal's "Where you are" click: the milestone it was asked for. */
  targetId?: string | null;
  /** The learner's Pace mark on the answer behind it. */
  felt?: Felt | null;
  /** A held check marked "too easy": the test-out probe it opened (its card id), or "lapsed"; settled with the grade. */
  optIn?: string | null;
  /** "card": "I know this already" on a card (never reaches another goal's target); null: anything else. */
  origin?: string | null;
  note: string | null;
  createdAt: string;
}

export interface Goal {
  id: string;
  chatId: string;
  title: string;
  stage: Stage;
  currentClaimId: string | null;
  /** When teaching started: an ISO time (goals started before exact times were stored have a YYYY-MM-DD day). */
  startDate: string | null;
  endDate: string | null;
  /** The learner chose "No date" when creating it: the plan doesn't propose one. */
  noDate: boolean;
  /** "Where you are" counts its questions from here (reset when the scope changes); null: from the start. */
  measureFrom: string | null;
  /** A tree goal's outline: shaped in the chat, materialised at Start. Null for goals from before trees. */
  outline: GoalOutline | null;
  /** Bumped each time the outline is written again: older outline cards and steps are stale. */
  outlineRevision: number;
  /** A target whose check comes next, in its own step after the lesson. */
  checkDue: string | null;
  /** Tree goals: the milestone being learned; null while paused (and before Start); the capstone's id on the final task. */
  currentMilestoneId: string | null;
  /** Tree goals with two or more milestones: the final task's claim. */
  capstoneClaimId: string | null;
  /** Tree goals: the final task's criteria so far (met ones stay met). */
  capstoneRubric: RubricItem[] | null;
  /** Why a tree goal closed (reached, or wrapped up early), and when. */
  closedReason: "reached" | "wrapped" | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One big part of a tree goal's subject. */
export interface OutlineMilestone {
  /** A short slug, stable across revisions. */
  key: string;
  name: string;
  statement: string;
  /** What the learner will be able to do once it's reached. */
  canDo: string;
  /** Two or three lines on what it covers. */
  preview: string[];
  /** Keys of the milestones it comes after (order only: never links in the knowledge graph). */
  after: string[];
  /** Set at Start (and when one is added later): the milestone's claim. */
  claimId?: string;
  /** Unticked before Start, or dropped later: what comes after it stops waiting. */
  dropped?: boolean;
}

export interface GoalOutline {
  subject: string;
  /** What the learner can do at the end: the final task's claim. Null for a narrow goal (one milestone). */
  capstone: { name: string; statement: string; canDo: string } | null;
  milestones: OutlineMilestone[];
  /** The tutor's words with this outline: the assumption that shaped it, its question about that, and answers to tap. */
  reading?: string;
  question?: string;
  replies?: string[];
  /** Set at Start: the goal as later jobs see it (its first message, then what shaping settled). */
  brief?: string;
  /** When Start materialised it, and the revision of the card that was started (later additions don't post a card). */
  startedAt: string | null;
  startedRevision?: number;
}

/** A criterion of a written answer on a milestone or the final task. Hidden from the learner until graded. */
export interface RubricItem {
  id: string;
  criterion: string;
  met: boolean | null;
}

export const GoalClaimRole = z.enum(["target", "draft", "remediation"]);
export type GoalClaimRole = z.infer<typeof GoalClaimRole>;

export interface GoalClaim {
  goalId: string;
  claimId: string;
  role: GoalClaimRole;
  parked: boolean;
  checkAttempts: number;
  proposals: number;
  depth: number;
}

export interface Chat {
  id: string;
  kind: ChatKind;
  title: string;
  goalId: string | null;
  /** Practice only: the ideas this session is limited to (a topic, an idea, a goal); null for all of them. */
  focus: string[] | null;
  createdAt: string;
  updatedAt: string;
}

// ─── Cards: tutor messages the learner answers in place ───────────────────

export const CardKind = z.enum(["measure", "probe", "predict", "check", "problem"]);
export type CardKind = z.infer<typeof CardKind>;

/** The learner's own read of the pace, marked on a card ("Pace" menu): faster, or a smaller next step. */
export const Felt = z.enum(["easy", "hard"]);
export type Felt = z.infer<typeof Felt>;

export const CardAnswer = z.object({
  text: z.string().max(20_000),
  choice: z.string().max(2_000).nullable(),
  confidence: Confidence.nullable(),
  reasoning: z.string().max(20_000),
  /** "I don't know" (measure, check), "I'm stuck: a hint" (problem), "Just explain it" (predict). */
  dontKnow: z.boolean(),
  /** Problem only: stop and show the worked solution. Graded as a miss. */
  reveal: z.boolean().optional(),
  /** Marked in the Pace menu: "Too easy" or "Too hard". Never changes the grade. */
  felt: Felt.optional(),
});
export type CardAnswer = z.infer<typeof CardAnswer>;

/**
 * A stored answer. `knownAlready` is server-owned (set only by "I know this already"; the answer input schema leaves it
 * out, so a client can't send it).
 */
export type StoredAnswer = CardAnswer & { knownAlready?: boolean };

export const Verdict = z.enum(["correct", "partial", "wrong"]);
export type Verdict = z.infer<typeof Verdict>;

export interface Card {
  id: string;
  kind: CardKind;
  claimIds: string[];
  question: string;
  choices: string[] | null;
  answer: StoredAnswer | null;
  verdict: Verdict | null;
  feedback: string | null;
  /** Practice only: the tutor's committed solution, revealed after grading. */
  modelSolution: string | null;
  /** What the question uses, shown in the card above it: a table, list, code or excerpt (Markdown). */
  material?: string;
  /** Measure: the goal's target whose turn it was (the card counts towards it). */
  targetId?: string;
  /** Measure, from before clicks only placed ideas: picked right with no reason on a big idea. Shown, no longer set. */
  unconfirmed?: boolean;
  /** A tree goal's milestone or final task: what the answer must show, graded one criterion at a time. */
  rubric?: RubricItem[];
  /** A line written by Lati (not the tutor), shown above the question: "Misses here are expected…", "Smaller steps…". */
  framing?: string;
  /** Server-only: "I know this already" on this card wrote this evidence row (and maybe the claim's Practice slot). */
  knownTap?: { evidenceId: string; createdSchedule: boolean };
  /** View only: graded criterion by criterion (its criteria themselves are withheld until graded). */
  gradedByCriteria?: boolean;
  /** View only: the card is about a goal's target (a milestone, the final task, or an old goal's target). */
  isTarget?: boolean;
  /** View only: the claim's milestone is the final task. */
  isFinalTask?: boolean;
  /** View only, on a card closed by "I know this already": the tap was undone since. */
  knownUndone?: boolean;
  /** View only, on a card closed by "I know this already": Undo is offered here (same milestone, goal not done). */
  canUndoKnown?: boolean;
}

export type MessagePart =
  | { type: "text"; text: string }
  | { type: "card"; card: Card }
  | { type: "notice"; tone: "info" | "progress" | "warning"; text: string; action?: "show-plan" }
  /** A tree goal's outline to shape: interactive only while `revision` is the goal's and it hasn't started. */
  | { type: "outline"; revision: number; outline: GoalOutline }
  /** A milestone was reached, or got stuck: drawn from the live goal view. */
  | { type: "milestone"; event: "reached" | "stuck"; key: string }
  /** Retired: a subject's areas (goals from before trees). Not drawn. */
  | { type: "scope"; revision: number };

export interface Message {
  id: string;
  chatId: string;
  role: "user" | "tutor" | "system";
  parts: MessagePart[];
  createdAt: string;
}

// ─── Jobs ─────────────────────────────────────────────────────────────────

export const JobKind = z.enum(["scope", "draft", "measure", "teach", "practice", "chat"]);
export type JobKind = z.infer<typeof JobKind>;

export const JobStatus = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatus>;

/** T3 Code's failure classes. */
export const FailureClass = z.enum([
  "usage_limit",
  "provider_error",
  "transport_error",
  "permission_error",
  "validation_error",
  "stalled",
  "unknown",
]);
export type FailureClass = z.infer<typeof FailureClass>;

export interface JobState {
  id: string;
  chatId: string;
  kind: JobKind;
  status: JobStatus;
  /** Shown while running: "Thinking", "Searching the web", "Retrying (2/10)". */
  activity: string | null;
  error: { class: FailureClass; message: string } | null;
}

// ─── Views returned to the renderer ───────────────────────────────────────

export interface PlanItem {
  claim: Claim;
  status: ClaimStatus;
  role: GoalClaimRole;
  selfReported: boolean;
  /** False when only a known or parked claim rests on it, so it won't be taught. */
  needed: boolean;
  /** Still to crack: unknown and set aside, or needed only through something set aside. */
  setAside: boolean;
  /** Placed by a "Where you are" answer: teaching starts above it (not known, not taught). */
  placed?: boolean;
  /** Under a placed idea only: not on the plan. */
  covered?: boolean;
  /** A target: the area it covers and the skill it promises. */
  area?: string | null;
  canDo?: string | null;
  /** Ids of plan items this one rests on. */
  premiseIds: string[];
}

export interface BurndownDay {
  day: string;
  left: number | null;
  parked: number | null;
  target: number | null;
  found: number;
  /** Ideas that became known that day. */
  learned: number | null;
}

/** What's left to understand each day, against a target line falling to zero on the end date. */
export interface BurndownView {
  /** When teaching started and when this was computed (ISO), to place points in time. */
  startedAt: string;
  now: string;
  startCount: number;
  /** Set aside at the start. */
  startParked: number;
  days: BurndownDay[];
  /** Positive = ahead of the line. Null without an end date. */
  ahead: number | null;
  left: number;
  parked: number;
  /** Ideas learned today. */
  today: number;
  /** Ideas learned since teaching started. */
  learnedTotal: number;
  /** Checked ideas forgotten since teaching started. */
  forgottenTotal: number;
  /** Net progress for a pace: ideas known by checking now that weren't at the start, minus those that slipped. */
  netLearned: number;
  /** Found pieces at the moment the target stepped up for them (the target value just after, and how many). */
  foundMarks: { at: string; value: number; count: number }[];
  /** What's left at the start, at each moment it changed, and now: your line, exactly. */
  leftLine: { at: string; value: number }[];
  /** Still to crack at the start, at each moment it changed, and now: the band, exactly. */
  parkedLine: { at: string; value: number }[];
  /** A finished goal: ideas known when it was reached that Practice has since missed. */
  review: number;
  reviewIds: string[];
  /** A finished goal: when it was reached (the chart marks it). Null otherwise. */
  reachedAt: string | null;
  /** The target's exact vertices (straight between changes, a step at each); null without an end date. */
  targetLine: { at: string; value: number }[] | null;
  daysLeft: number | null;
  /** The end date has passed with ideas still left. */
  overdue: boolean;
}

export interface GoalView {
  goal: Goal;
  /** What the goal is called: its chat's title (a tree goal's subject, unless the learner renamed it). */
  name: string;
  /** Plan claims in teaching order (premises first). Includes known/parked for context. */
  plan: PlanItem[];
  counts: { known: number; unknown: number; parked: number; total: number };
  /** Once teaching has started. */
  burndown: BurndownView | null;
  /** While measuring: questions asked so far (the open one included), and roughly how many more at most. */
  measure: { asked: number; more: number } | null;
  /** Of the goal's ideas, how many Practice can pose problems on. */
  practicable: number;
  /** A finished goal: what it showed. */
  outcome: GoalOutcome | null;
  /** A tree goal once started: milestones, their branches, the final task. */
  tree: TreeView | null;
}

/** `unreached`: a closed goal's milestone that was never reached (nothing waits, nothing starts). */
export type MilestoneState = "reached" | "current" | "ready" | "waiting" | "stuck" | "dropped" | "unreached";

export interface MilestoneView {
  key: string;
  claimId: string | null;
  name: string;
  statement: string;
  canDo: string;
  preview: string[];
  /** Keys of the kept milestones it still comes after. */
  after: string[];
  /** Of those, the ones not reached yet (it waits on them). */
  waitsOn: string[];
  state: MilestoneState;
  /** The current milestone's step. */
  step: "expand" | "measure" | "teach" | null;
  /** Ideas its branch owns (the milestone itself not counted), and how many are known. */
  ideas: number;
  known: number;
  reachedAt: string | null;
  /** In the outline's order. */
  order: number;
}

/** An idea in a milestone's branch, as the Plan tab draws it. */
export interface TreeIdea {
  id: string;
  name: string;
  /** Empty while its milestone is being measured (so it can't give answers away). */
  statement: string;
  state: "known" | "placed" | "ready" | "now" | "locked" | "aside";
  /** The key of the milestone it belongs to, when that's another branch's idea (a dropped one too). */
  from: string | null;
  /** The branch's own root (its milestone). */
  milestone: boolean;
  premiseIds: string[];
  /** Not taught by "I know this": milestones and the final task are reached only in writing. */
  selfReported: boolean;
}

export interface TreeView {
  subject: string;
  capstone: {
    claimId: string;
    name: string;
    canDo: string;
    /** `unreached`: the goal closed without it. */
    state: "locked" | "open" | "current" | "reached" | "unreached";
    /** Final tasks answered without meeting every criterion (since the last fresh start). */
    misses: number;
  } | null;
  milestones: MilestoneView[];
  /** Each started milestone's branch, keyed by milestone key. */
  branches: Record<string, TreeIdea[]>;
  /** Nothing runs until the learner starts a milestone (or the final task). */
  paused: boolean;
  /** Milestones reached (kept ones), and kept in all. */
  reached: number;
  kept: number;
}

/** How a goal's target was shown, as of when the goal closed. */
export type SkillHow = "written" | "self" | "already" | "aside" | "quick";

export interface GoalOutcome {
  /** "reached", or every target set aside. */
  allAside: boolean;
  skills: { claimId: string; skill: string; how: SkillHow }[];
  /** A tree goal: how it closed, each milestone, and its ideas and span. */
  tree?: {
    closedReason: "reached" | "wrapped";
    milestones: { key: string; name: string; skill: string; reachedAt: string | null }[];
    capstone: { name: string; skill: string; passed: boolean } | null;
    ideas: number;
    startedAt: string | null;
    closedAt: string | null;
  };
}

export interface ChatView {
  chat: Chat;
  messages: Message[];
  goal: GoalView | null;
  job: JobState | null;
  queued: number;
  /** "retry": a step failed or was stopped; "continue": a stage is idle with no open card. */
  resume: "retry" | "continue" | null;
  /** The card the learner may answer now, decided by the server's rules. */
  openCardId: string | null;
  /** A practice session whose ideas were all deleted from the map: it's over (no next problem, no Retry). */
  ended: boolean;
  /** The learner's messages whose step was stopped or failed: they didn't get an answer. */
  undone: string[];
}

export interface ChatSummary {
  id: string;
  kind: ChatKind;
  title: string;
  goalId: string | null;
  stage: Stage | null;
  /**
   * A started tree goal: milestones reached, and kept in all, and each kept milestone's state in order (the sidebar
   * draws one segment each).
   */
  milestones?: { reached: number; kept: number; states: ("reached" | "current" | "open")[] } | null;
  updatedAt: string;
  running: boolean;
  /** Has a tutor reply the user hasn't opened yet. */
  unread: boolean;
}

export interface GraphNodeView {
  id: string;
  name: string;
  statement: string;
  status: ClaimStatus;
  /** Scheduled for review and due now (Practice's rule, known or not). */
  due: boolean;
  /** Links in the whole graph, including any to claims trimmed from this view by the size cap. */
  links: number;
  /** The island it is drawn in; null when no goal or session brought it in. */
  topicId: string | null;
  inGoal: boolean;
  target: boolean;
}

/** A learning path: a goal or LearnHarness session, with any subtopics that joined it. */
export interface GraphTopicView {
  id: string;
  name: string;
  kind: "goal" | "session" | "other";
  /** Names of the goals that joined this topic as subtopics. */
  subtopics: string[];
  claims: number;
  known: number;
  /** Due for review (Practice's rule: scheduled and due, known or not). */
  due: number;
  /** Known, and due for review. */
  dueKnown: number;
  /** Ideas Practice can pose problems on (scheduled, or learned and not practiced yet). */
  practicable: number;
  parked: number;
}

export interface GraphView {
  topics: GraphTopicView[];
  nodes: GraphNodeView[];
  edges: { id: string; premiseId: string; claimId: string; pending: boolean }[];
  /** The island to open for the requested goal: null when its claims span several islands. */
  focusTopicId: string | null;
  /** The requested goal, when the map was opened from its plan. */
  goal: { id: string; title: string; claims: number } | null;
  totalClaims: number;
  truncated: boolean;
}

export interface ClaimDetail {
  claim: Claim;
  status: ClaimStatus;
  premises: Claim[];
  dependents: Claim[];
  evidence: Evidence[];
  sources: { kind: string; ref: string; label: string }[];
  nextReview: string | null;
  /** Practice can pose problems on it: scheduled, or learned somewhere (taught, known) and not missed since. */
  practicable: boolean;
}

/** Providers Lati can drive: Claude Code, and Google's Antigravity CLI over ACP. */
export const ProviderId = z.enum(["claude", "antigravity"]);
export type ProviderId = z.infer<typeof ProviderId>;

export interface ProviderStatus {
  id: ProviderId;
  name: string;
  installed: boolean;
  version: string | null;
  path: string | null;
  authenticated: boolean | null;
  message: string | null;
  /** The route that works: your Claude account login or the configured proxy. */
  via?: "account" | "proxy" | null;
  /** The proxy's address, when that's the route. */
  proxyUrl?: string | null;
  /** Antigravity: the models the plan offers (from the last sign-in check). */
  models?: { value: string; name: string }[];
  /** Antigravity: when the sign-in was last checked. */
  checkedAt?: string | null;
  /** Antigravity: a sign-in step in progress. */
  signIn?: "idle" | "signIn" | "check" | "signOut";
}

export interface PromptView {
  id: PromptId;
  title: string;
  description: string;
  body: string;
  defaultBody: string;
  edited: boolean;
  /** The default changed since the user edited this prompt. */
  defaultChanged: boolean;
}

export const PromptId = z.enum(["core", "draft", "measure", "teach", "practice"]);
export type PromptId = z.infer<typeof PromptId>;

export const TutorModel = z.enum(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
export type TutorModel = z.infer<typeof TutorModel>;

/** How hard the model thinks. "auto" sends nothing and leaves it to Claude Code's default for the model. */
export const Effort = z.enum(["auto", "low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof Effort>;

/** Antigravity's thinking level (agy's `thought_level`). "auto" leaves agy's default (High). */
export const ThoughtLevel = z.enum(["auto", "low", "medium", "high", "xhigh"]);
export type ThoughtLevel = z.infer<typeof ThoughtLevel>;

/** How Lati reaches Claude: your Claude account login, a proxy (such as CLIProxyAPI), or account first then proxy. */
export const ClaudeConnection = z.enum(["auto", "account", "proxy"]);
export type ClaudeConnection = z.infer<typeof ClaudeConnection>;

export const Settings = z.object({
  /** Which agent runs the tutor. */
  provider: ProviderId,
  /** Antigravity's models; null is agy's default. */
  antigravityTutorModel: z.string().nullable(),
  antigravityQuickModel: z.string().nullable(),
  /** Antigravity's thinking levels, for the tutor and quick questions. */
  antigravityTutorThinking: ThoughtLevel,
  antigravityQuickThinking: ThoughtLevel,
  /** The tutor: drafting, measuring, teaching, practice and grading. */
  tutorModel: TutorModel,
  tutorEffort: Effort,
  /** Quick questions about a card ("Ask"): a separate, faster chat. */
  quickModel: TutorModel,
  quickEffort: Effort,
  claudeConnection: ClaudeConnection,
  /** Base URL of a Claude-compatible proxy, e.g. a CLIProxyAPI server. */
  claudeProxyUrl: z.string().nullable(),
  /** Whether a proxy token is saved (the token itself never leaves the main process). */
  claudeProxyTokenSet: z.boolean(),
});
export type Settings = z.infer<typeof Settings>;

export interface ImportResult {
  claims: number;
  mergedClaims: number;
  edges: number;
  skippedEdges: number;
  sessions: number;
  warnings: string[];
}

export interface PracticeSummary {
  due: number;
  /** Ideas Practice can draw on: scheduled ones, plus ones in the graph not practiced yet (taught or known). */
  available: number;
  /** Of those, ideas not practiced yet. */
  fresh: number;
  nextDue: string | null;
}

// ─── RPC surface (renderer → main). Inputs are validated in main. ─────────

/**
 * What the renderer logs about a card: in view (focused window, this chat shown), answerable, the first pick or
 * keystroke, submitted, left (blur, hidden, another chat), back again (`returned`: the reply says whether to show the
 * resume cue), and its verdict drawn.
 */
export const CardEvent = z.enum(["exposed", "answerable", "first_input", "submitted", "left", "returned", "verdict_rendered"]);
export type CardEvent = z.infer<typeof CardEvent>;

/** Row ids are ULIDs; validating them keeps arbitrary strings out of SQL and file paths. */
const Id = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "Invalid id");
/** A milestone's key. */
const Slug = z.string().regex(/^[a-z0-9-]{1,40}$/, "Invalid key");

export const RpcInputs = {
  "app.bootstrap": z.object({}),
  "providers.refresh": z.object({}),
  "chats.list": z.object({}),
  "chats.get": z.object({ chatId: Id }),
  "chats.createGoal": z.object({
    text: z.string().trim().min(1).max(4_000),
    endDate: z.string().date().nullable().optional(),
    /** "No date" on Home: don't propose one at the plan step either. */
    noDate: z.boolean().optional(),
  }),
  "chats.createFree": z.object({}),
  /** With claimIds: practice just those (a topic, an idea, a finished goal), titled after `title`. */
  "chats.createPractice": z.object({
    claimIds: z.array(Id).max(2_000).optional(),
    /** A knowledge-map island: practice every idea in it (worked out over the whole graph, not just what's drawn). */
    topicId: z.string().max(2_000).optional(),
    title: z.string().trim().max(120).optional(),
  }),
  /** `shaping`: sent while shaping an outline: the card's revision and the milestones unticked on it. */
  "chats.send": z.object({
    chatId: Id,
    text: z.string().trim().min(1).max(20_000),
    shaping: z.object({ revision: z.number().int().min(0), leftOut: z.array(Slug).max(30) }).optional(),
  }),
  "chats.answerCard": z.object({ chatId: Id, cardId: Id, answer: CardAnswer }),
  "chats.nextProblem": z.object({ chatId: Id }),
  "chats.cancel": z.object({ chatId: Id }),
  "chats.retry": z.object({ chatId: Id }),
  "chats.rename": z.object({ chatId: Id, title: z.string().trim().min(1).max(200) }),
  /** One chat, or a whole sidebar section ("Delete all finished"). */
  "chats.delete": z.object({ chatIds: z.array(Id).min(1).max(5_000) }),
  "chats.read": z.object({ chatId: Id }),
  /** Quick questions about one card, in their own small chat. */
  "asides.get": z.object({ chatId: Id, cardId: Id }),
  /** Instruments (never read to decide anything, except the resume cue): what happened to a card on screen. */
  "cards.event": z.object({ chatId: Id, cardId: Id, event: CardEvent, duringFinishing: z.boolean().optional() }),
  /** "I know this already": mark the open card's idea known, close the card, move on. */
  "cards.know": z.object({ chatId: Id, cardId: Id }),
  /** Undo "I know this already" on that card. */
  "cards.unknow": z.object({ chatId: Id, cardId: Id }),
  "asides.send": z.object({ chatId: Id, cardId: Id, text: z.string().trim().min(1).max(4_000) }),
  "goals.planAction": z.object({
    goalId: Id,
    claimId: Id,
    action: z.enum(["know", "unknow", "park", "unpark"]),
  }),
  "goals.start": z.object({ goalId: Id, endDate: z.string().date().nullable() }),
  /** Skip the remaining "Where you are" questions: what's unmeasured counts as to learn. */
  "goals.skipMeasure": z.object({ goalId: Id }),
  /** Before teaching (a goal from before trees): redraft it with a change of scope, in the learner's words. */
  "goals.rescope": z.object({ goalId: Id, text: z.string().trim().min(1).max(4_000) }),
  /** A tree goal's outline card: start with the ticked milestones. */
  "goals.startOutline": z.object({ goalId: Id, revision: z.number().int().min(0), keep: z.array(Slug).min(1).max(30) }),
  /** A tree goal's milestone: start it (or switch to it), try a stuck one again, or drop it. */
  "goals.milestone": z.object({ goalId: Id, key: Slug, action: z.enum(["start", "retry", "drop"]) }),
  /** Every kept milestone reached: start the final task. */
  "goals.startCapstone": z.object({ goalId: Id }),
  /** Add milestones after Start, in the learner's words. */
  "goals.addMilestones": z.object({ goalId: Id, text: z.string().trim().min(1).max(2_000) }),
  /** Close a tree goal early, or reopen a wrapped-up one. */
  "goals.wrapUp": z.object({ goalId: Id }),
  "goals.keepGoing": z.object({ goalId: Id }),
  "goals.setEndDate": z.object({ goalId: Id, endDate: z.string().date().nullable() }),
  "graph.get": z.object({ goalId: Id.nullable(), claimId: Id.nullable().optional() }),
  "graph.claim": z.object({ claimId: Id }),
  /** What deleting an idea or a whole topic (an island of the map) would take with it; nothing changes yet. */
  "graph.planDelete": z.union([z.object({ claimId: Id }), z.object({ topicId: z.string().min(1).max(500) })]),
  /** `token`: the plan's, so nothing is deleted that the dialog didn't show (the graph may change in between). */
  "graph.delete": z.union([z.object({ claimId: Id, token: z.string().max(200) }), z.object({ topicId: z.string().min(1).max(500), token: z.string().max(200) })]),
  "graph.search": z.object({
    query: z.string().max(500),
    limit: z.number().int().min(1).max(200).optional(),
    /** Ideas to leave out before the limit applies (say, the ones the map already draws). */
    exclude: z.array(Id).max(2_000).optional(),
  }),
  "import.learnHarness": z.object({ path: z.string().nullable() }),
  "prompts.list": z.object({}),
  "prompts.save": z.object({ id: PromptId, body: z.string().min(1).max(100_000) }),
  "prompts.reset": z.object({ id: PromptId }),
  "providers.signIn": z.object({}),
  "providers.submitSignInCode": z.object({ code: z.string().trim().min(1).max(16_384) }),
  "providers.cancelSignIn": z.object({}),
  "providers.signOut": z.object({}),
  "providers.checkSignIn": z.object({}),
  "settings.save": z.object({
    provider: ProviderId.optional(),
    antigravityTutorModel: z.string().max(200).nullable().optional(),
    antigravityQuickModel: z.string().max(200).nullable().optional(),
    antigravityTutorThinking: ThoughtLevel.optional(),
    antigravityQuickThinking: ThoughtLevel.optional(),
    tutorModel: TutorModel.optional(),
    tutorEffort: Effort.optional(),
    quickModel: TutorModel.optional(),
    quickEffort: Effort.optional(),
    claudeConnection: ClaudeConnection.optional(),
    claudeProxyUrl: z
      .string()
      .max(500)
      .regex(/^https?:\/\/\S+$/, "Use an http:// or https:// address.")
      .nullable()
      .optional(),
    /** A new proxy token; null removes the saved one. */
    claudeProxyToken: z.string().max(500).nullable().optional(),
  }),
  "data.export": z.object({}),
  /** The renderer can't reach the clipboard (every web permission is denied), so main writes it. */
  "app.copyText": z.object({ text: z.string().min(1).max(10_000) }),
} as const;

export type RpcMethod = keyof typeof RpcInputs;
export type RpcInput<M extends RpcMethod> = z.infer<(typeof RpcInputs)[M]>;

export interface Bootstrap {
  providers: ProviderStatus[];
  settings: Settings;
  chats: ChatSummary[];
  practice: PracticeSummary;
  claimCount: number;
  dataDir: string;
}

export interface RpcOutputs {
  "app.bootstrap": Bootstrap;
  "providers.refresh": ProviderStatus[];
  "providers.signIn": { url: string };
  "providers.submitSignInCode": ProviderStatus[];
  "providers.cancelSignIn": ProviderStatus[];
  "providers.signOut": ProviderStatus[];
  "providers.checkSignIn": ProviderStatus[];
  "chats.list": ChatSummary[];
  "chats.get": ChatView;
  "chats.createGoal": { chatId: string };
  "chats.createFree": { chatId: string };
  "chats.createPractice": { chatId: string };
  "chats.send": { ok: true };
  "chats.answerCard": { ok: true };
  "chats.nextProblem": { ok: true };
  "chats.cancel": { ok: true };
  "chats.retry": { ok: true };
  "chats.rename": { ok: true };
  "chats.delete": { ok: true };
  "chats.read": { ok: true };
  "asides.get": AsideView;
  /** `cue`: show "Picking up where you left off" above the card for this visit (only ever true on `returned`). */
  "cards.event": { cue: boolean };
  "cards.know": { ok: true };
  "cards.unknow": { ok: true };
  "asides.send": { ok: true };
  "goals.planAction": { ok: true };
  "goals.start": { ok: true };
  "goals.skipMeasure": { ok: true };
  "goals.rescope": { ok: true };
  "goals.startOutline": { ok: true };
  "goals.milestone": { ok: true };
  "goals.startCapstone": { ok: true };
  "goals.addMilestones": { ok: true };
  "goals.wrapUp": { ok: true };
  "goals.keepGoing": { ok: true };
  "goals.setEndDate": { ok: true };
  "graph.get": GraphView;
  "graph.claim": ClaimDetail;
  "graph.search": Claim[];
  "graph.planDelete": DeletePlan;
  "graph.delete": { ok: true };
  "import.learnHarness": ImportResult | null;
  "prompts.list": PromptView[];
  "prompts.save": PromptView;
  "prompts.reset": PromptView;
  "settings.save": Settings;
  "data.export": { path: string } | null;
  "app.copyText": { ok: true };
}

/** What a delete in the knowledge map takes with it. */
export interface DeletePlan {
  /** The ideas deleted, with their links and progress. */
  claimIds: string[];
  /** The first few of their names, to show. */
  names: string[];
  /** Ideas on the island that stay, because another topic uses them too. */
  kept: number;
  /** Ideas that stay and lose a link to what's deleted (either way round). */
  dependents: number;
  /** Ideas in open goals that only led to the deleted idea: they leave those goals' plans (not the graph). */
  orphans: number;
  /** The open goals they leave. */
  orphanGoals: string[];
  /** Goal chats deleted along with the topic; `open`: not finished yet. */
  chats: { id: string; title: string; open: boolean }[];
  /** Goals that carry on without the deleted ideas; `lostTarget`: a finished goal loses what it was for. */
  goals: { id: string; title: string; lostTarget: boolean }[];
  /** Why it can't be deleted right now, or null. */
  blocked: string | null;
  /** Names exactly this plan; the delete is refused if what it would take has changed since. */
  token: string;
}

export type RpcResult<M extends RpcMethod> =
  | { ok: true; value: RpcOutputs[M] }
  | { ok: false; error: string };

/** One message in a card's quick-question chat. "error": the helper couldn't answer (shown, never sent back to it). */
export interface AsideMessage {
  id: string;
  role: "user" | "helper" | "error";
  text: string;
  createdAt: string;
}

export interface AsideView {
  messages: AsideMessage[];
  /** A reply is being written; `streaming` is what's arrived so far. */
  running: boolean;
  streaming: string;
}

/** Push events (main → renderer). Payloads stay small; the renderer refetches. */
export type ServerEvent =
  | { type: "chat.changed"; chatId: string }
  /** Streaming text of the block that will become part `partIndex` of the message. */
  | { type: "chat.delta"; chatId: string; messageId: string; partIndex: number; text: string }
  | { type: "chats.changed" }
  | { type: "aside.changed"; chatId: string; cardId: string }
  | { type: "aside.delta"; chatId: string; cardId: string; text: string }
  | { type: "graph.changed" }
  | { type: "providers.changed" };

export const IPC_INVOKE = "lati:invoke";
export const IPC_EVENT = "lati:event";

export interface LatiBridge {
  invoke<M extends RpcMethod>(method: M, input: RpcInput<M>): Promise<RpcResult<M>>;
  onEvent(listener: (event: ServerEvent) => void): () => void;
  platform: string;
}
