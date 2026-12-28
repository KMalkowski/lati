import { z } from "zod";

export const EvidenceType = z.enum([
  "taught",
  "checked_correct",
  "checked_wrong",
  "recalled",
  "missed",
  "self_reported",
]);
export type EvidenceType = z.infer<typeof EvidenceType>;

export * from "./confidence.ts";
export const Confidence = z.number().int().min(1).max(5);
export type Confidence = z.infer<typeof Confidence>;

export const Stage = z.enum(["draft", "measure", "teach", "paused", "done"]);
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
  cardKind?: string | null;
  targetId?: string | null;
  felt?: Felt | null;
  optIn?: string | null;
  note: string | null;
  createdAt: string;
}

export interface Goal {
  id: string;
  chatId: string;
  title: string;
  stage: Stage;
  currentClaimId: string | null;
  outline: GoalOutline | null;
  outlineRevision: number;
  checkDue: string | null;
  currentMilestoneId: string | null;
  capstoneClaimId: string | null;
  capstoneRubric: RubricItem[] | null;
  closedReason: "reached" | "wrapped" | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OutlineMilestone {
  key: string;
  name: string;
  statement: string;
  canDo: string;
  preview: string[];
  after: string[];
  /** A finite set of facts to recall. `only`: the milestone is nothing but those facts, with no idea to reason out. */
  facts?: { name: string; only: boolean };
  claimId?: string;
  dropped?: boolean;
}

export interface GoalOutline {
  subject: string;
  capstone: { name: string; statement: string; canDo: string } | null;
  milestones: OutlineMilestone[];
  insight?: string;
  reading?: string;
  question?: string;
  replies?: string[];
  brief?: string;
  startedAt: string | null;
  startedRevision?: number;
}

export interface RubricItem {
  id: string;
  criterion: string;
  met: boolean | null;
}

export const GoalClaimRole = z.enum(["target", "draft"]);
export type GoalClaimRole = z.infer<typeof GoalClaimRole>;

export interface Chat {
  id: string;
  kind: ChatKind;
  title: string;
  goalId: string | null;
  focus: string[] | null;
  createdAt: string;
  updatedAt: string;
}

export const CardKind = z.enum(["measure", "probe", "predict", "check", "problem"]);
export type CardKind = z.infer<typeof CardKind>;

export const Felt = z.enum(["easy", "hard"]);
export type Felt = z.infer<typeof Felt>;

export const CardAnswer = z.object({
  text: z.string().max(20_000),
  choice: z.string().max(3_100).nullable(),
  selections: z.array(z.string().max(500)).max(6).optional(),
  moveOn: z.boolean().optional(),
  confidence: Confidence.nullable(),
  reasoning: z.string().max(20_000),
  dontKnow: z.boolean(),
  reveal: z.boolean().optional(),
  felt: Felt.optional(),
});
export type CardAnswer = z.infer<typeof CardAnswer>;

// `knownAlready` is left out of the input schema, so a client can't send it.
export type StoredAnswer = CardAnswer & { knownAlready?: boolean };

export const Verdict = z.enum(["correct", "partial", "wrong"]);
export type Verdict = z.infer<typeof Verdict>;

export interface Card {
  id: string;
  learned?: { branch: string; name: string };
  kind: CardKind;
  claimIds: string[];
  question: string;
  choices: string[] | null;
  multiple?: boolean;
  shortAnswer?: boolean;
  answer: StoredAnswer | null;
  verdict: Verdict | null;
  feedback: string | null;
  modelSolution: string | null;
  material?: string;
  targetId?: string;
  rubric?: RubricItem[];
  framing?: string;
  diagnostic?: string;
  pausedForBackground?: boolean;
  background?: { path: string[]; reason?: string };
  // Server-only.
  knownTap?: { evidenceId: string; createdSchedule: boolean };
  // View-only, down to canUndoKnown.
  gradedByCriteria?: boolean;
  isTarget?: boolean;
  isFinalTask?: boolean;
  knownUndone?: boolean;
  canUndoKnown?: boolean;
}

/** Forward asks for the answer from the cue; back asks for the cue from the answer. */
export const FactDirection = z.enum(["forward", "back"]);
export type FactDirection = z.infer<typeof FactDirection>;

/** Typed answers show recall. Picking from options only shows recognition, so the two are counted apart. */
export type RecallForm = "typed" | "choice";

/** aided: right, but the tutor had written since the question came up. shown: a new fact the learner asked to see. */
export type RecallOutcome = "recalled" | "missed" | "aided" | "shown";

/** first: counts. again: soon after the answer was on screen. used: a lapse the tutor saw while the learner used it. */
export type RecallKind = "first" | "again" | "used";

export interface FactScore {
  recalled: number;
  attempts: number;
  recognized: number;
  choiceAttempts: number;
}

export interface Fact {
  id: string;
  ask: string;
  askBack: string | null;
  cue: string;
  answer: string;
  accept: string[];
  cueAccept: string[];
  /** Wrong answers for multiple choice, and wrong cues for the other way round. */
  lookalikes: string[];
  cueLookalikes: string[];
  note: string | null;
  /** Capitals and accents matter. */
  exact: boolean;
  createdAt: string;
}

export interface FactLine {
  id: string;
  ask: string;
  cue: string;
  answer: string;
  score: FactScore;
  state: "new" | "learning" | "held";
  due: boolean;
}

export interface FactProgress {
  total: number;
  tried: number;
  held: number;
  /** Held, but shown only by picking from options. */
  recognizedOnly: number;
  due: number;
  nextDue: string | null;
}

export interface FactSetView {
  id: string;
  name: string;
  source: string | null;
  both: boolean;
  facts: (FactLine & { claimIds: string[] })[];
}

export interface FactDetail {
  fact: Fact;
  state: FactLine["state"];
  directions: { direction: FactDirection; ask: string; from: string; to: string; score: FactScore; nextReview: string | null }[];
  history: {
    id: string;
    at: string;
    direction: FactDirection;
    kind: RecallKind;
    outcome: RecallOutcome;
    form: RecallForm;
    response: string | null;
    disputed: boolean;
  }[];
  ideas: Claim[];
  sets: { id: string; name: string; goal: string; chatId: string }[];
}

export interface RecallResult {
  attemptId: string;
  outcome: RecallOutcome;
  kind: RecallKind;
  form: RecallForm;
  response: string | null;
  answer: string;
  note: string | null;
  /** One or two letters off: still a miss, since Iran and Iraq are too. */
  close?: boolean;
  /** Their answer belongs to this other cue in the set. */
  confusedWith?: string;
  disputed?: "open" | "counted" | "stands";
}

export interface RecallItem {
  id: string;
  factId: string;
  direction: FactDirection;
  ask: string;
  cue: string;
  isNew: boolean;
  choices?: string[];
  askedAt?: string;
  result?: RecallResult;
  retry?: RecallResult;
}

export interface RecallRound {
  id: string;
  title: string;
  /** All the facts in the round. The view leaves out the ones not asked yet: a cue can give another one's answer away. */
  total: number;
  items: RecallItem[];
  queue: { itemId: string; retry: boolean }[];
  closed: "done" | "later" | null;
  // Server-only: the step this round put off.
  resume?: unknown;
}

export type MessagePart =
  | { type: "text"; text: string; source?: string }
  | { type: "card"; card: Card }
  | { type: "notice"; tone: "info" | "progress" | "warning"; text: string; action?: "show-plan" }
  | { type: "outline"; revision: number; outline: GoalOutline }
  | { type: "milestone"; event: "reached" | "stuck" | "covered"; key: string }
  | { type: "recall"; round: RecallRound };

export interface Message {
  id: string;
  chatId: string;
  role: "user" | "tutor" | "system";
  parts: MessagePart[];
  createdAt: string;
}

export const JobKind = z.enum(["scope", "draft", "measure", "teach", "practice", "chat"]);
export type JobKind = z.infer<typeof JobKind>;

export const JobStatus = z.enum(["queued", "running", "done", "failed", "cancelled"]);
export type JobStatus = z.infer<typeof JobStatus>;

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
  preview?: { cardId: string; verdict: Verdict; feedback: string | null; learning?: Card["learned"] };
  id: string;
  chatId: string;
  kind: JobKind;
  status: JobStatus;
  activity: string | null;
  error: { class: FailureClass; message: string } | null;
}

export interface GoalView {
  goal: Goal;
  name: string;
  claimIds: string[];
  measure: { asked: number; more: number } | null;
  practicable: number;
  factIds: string[];
  outcome: GoalOutcome | null;
  tree: TreeView | null;
}

/** covered: every fact in a facts-only milestone was tried, and some still have to be recalled on another day. */
export type MilestoneState = "reached" | "current" | "ready" | "waiting" | "stuck" | "dropped" | "unreached" | "covered";

export interface MilestoneView {
  key: string;
  claimId: string | null;
  name: string;
  statement: string;
  canDo: string;
  preview: string[];
  after: string[];
  waitsOn: string[];
  state: MilestoneState;
  step: "expand" | "measure" | "teach" | null;
  ideas: number;
  known: number;
  factsPlanned: string | null;
  factsOnly: boolean;
  facts: FactProgress | null;
  factSets: FactSetView[];
  reachedAt: string | null;
  order: number;
}

export interface TreeIdea {
  id: string;
  name: string;
  statement: string;
  state: "known" | "placed" | "ready" | "now" | "locked" | "aside";
  from: string | null;
  backgroundFor?: string;
  milestone: boolean;
  premiseIds: string[];
  selfReported: boolean;
}

export interface TreeView {
  subject: string;
  capstone: {
    claimId: string;
    name: string;
    canDo: string;
    state: "locked" | "open" | "current" | "reached" | "unreached";
    misses: number;
  } | null;
  milestones: MilestoneView[];
  branches: Record<string, TreeIdea[]>;
  paused: boolean;
  reached: number;
  kept: number;
}

export interface GoalOutcome {
  closedReason: "reached" | "wrapped";
  milestones: { key: string; name: string; skill: string; reachedAt: string | null; factsOnly: boolean; facts: FactProgress | null }[];
  capstone: { name: string; skill: string; passed: boolean } | null;
  ideas: number;
  startedAt: string | null;
  closedAt: string | null;
}

export interface ChatView {
  chat: Chat;
  messages: Message[];
  goal: GoalView | null;
  job: JobState | null;
  queued: number;
  resume: "retry" | "continue" | null;
  openCardId: string | null;
  openRoundId: string | null;
  ended: boolean;
  undone: string[];
}

export interface ChatSummary {
  id: string;
  kind: ChatKind;
  title: string;
  goalId: string | null;
  stage: Stage | null;
  milestones?: { reached: number; kept: number; states: ("reached" | "current" | "open")[] } | null;
  updatedAt: string;
  running: boolean;
  unread: boolean;
}

export interface GraphNodeView {
  id: string;
  name: string;
  statement: string;
  status: ClaimStatus;
  due: boolean;
  links: number;
  topicId: string | null;
  inGoal: boolean;
  target: boolean;
  /** A facts-only milestone: it names a set of facts, not an idea to understand. */
  factsOnly: boolean;
}

export interface GraphFactView extends FactLine {
  collectionId: string;
  claimIds: string[];
}

/** Facts that belong together, drawn as one node on the map. */
export interface GraphCollectionView {
  id: string;
  name: string;
  topicId: string | null;
}

export interface GraphTopicView {
  id: string;
  name: string;
  kind: "goal" | "session" | "other";
  subtopics: string[];
  claims: number;
  known: number;
  due: number;
  dueKnown: number;
  practicable: number;
  parked: number;
  facts: number;
  factsHeld: number;
  factsDue: number;
}

export interface GraphView {
  topics: GraphTopicView[];
  nodes: GraphNodeView[];
  edges: { id: string; premiseId: string; claimId: string; pending: boolean }[];
  facts: GraphFactView[];
  collections: GraphCollectionView[];
  focusTopicId: string | null;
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
  practicable: boolean;
  facts: FactLine[];
  factsOnly: boolean;
}

export const ProviderId = z.enum(["claude", "antigravity"]);
export type ProviderId = z.infer<typeof ProviderId>;

export interface ProviderStatus {
  id: ProviderId;
  name: string;
  installed: boolean;
  version: string | null;
  path: string | null;
  authenticated: boolean | null;
  /** Installed and signed in, as far as can be told: the tutor can use it. */
  ready: boolean;
  message: string | null;
  via?: "account" | "proxy" | null;
  proxyUrl?: string | null;
  models?: { value: string; name: string }[];
  checkedAt?: string | null;
  signIn?: "idle" | "signIn" | "check" | "signOut";
}

export interface PromptView {
  id: PromptId;
  title: string;
  description: string;
  body: string;
  defaultBody: string;
  edited: boolean;
  defaultChanged: boolean;
}

export const PromptId = z.enum(["core", "draft", "measure", "teach", "practice"]);
export type PromptId = z.infer<typeof PromptId>;

export const TutorModel = z.enum(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
export type TutorModel = z.infer<typeof TutorModel>;

export const Effort = z.enum(["auto", "low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof Effort>;

export const ThoughtLevel = z.enum(["auto", "low", "medium", "high", "xhigh"]);
export type ThoughtLevel = z.infer<typeof ThoughtLevel>;

export const ClaudeConnection = z.enum(["auto", "account", "proxy"]);
export type ClaudeConnection = z.infer<typeof ClaudeConnection>;

/** How questions in a thread are asked: mixed (tutor decides) or multiple choice only. */
export const QuestionFormat = z.enum(["mixed", "choices"]);
export type QuestionFormat = z.infer<typeof QuestionFormat>;

/** How detailed tutor explanations are: standard or brief. */
export const ExplanationLength = z.enum(["standard", "brief"]);
export type ExplanationLength = z.infer<typeof ExplanationLength>;

export const StudyPreferences = z.object({
  questionFormat: QuestionFormat,
  explanationLength: ExplanationLength,
  target: z.number().int().min(1).max(10),
});
export type StudyPreferences = z.infer<typeof StudyPreferences>;

export const Settings = z.object({
  provider: ProviderId,
  antigravityTutorModel: z.string().nullable(),
  antigravityQuickModel: z.string().nullable(),
  antigravityTutorThinking: ThoughtLevel,
  antigravityQuickThinking: ThoughtLevel,
  tutorModel: TutorModel,
  tutorEffort: Effort,
  quickModel: TutorModel,
  quickEffort: Effort,
  claudeConnection: ClaudeConnection,
  claudeProxyUrl: z.string().nullable(),
  claudeProxyTokenSet: z.boolean(),
  /** Default question format for new goals and practice sessions. */
  defaultQuestionFormat: QuestionFormat,
  /** Default explanation length for new goals and practice sessions. */
  defaultExplanationLength: ExplanationLength,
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
  available: number;
  fresh: number;
  nextDue: string | null;
  facts: { due: number; fresh: number; total: number };
}

export const CardEvent = z.enum(["exposed", "answerable", "first_input", "submitted", "left", "returned", "verdict_rendered"]);
export type CardEvent = z.infer<typeof CardEvent>;

// Keeps arbitrary strings out of SQL and file paths.
const Id = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "Invalid id");
const Slug = z.string().regex(/^[a-z0-9-]{1,40}$/, "Invalid key");

export interface StudyNote {
  messageId: string;
  saved: boolean;
  note: string;
}

export interface StudySummary {
  answered: number;
  wins: string[];
  revisit: string[];
  lastWin: string | null;
  next: string;
  target: number;
  questionFormat: QuestionFormat;
  explanationLength: ExplanationLength;
  facts: { answered: number; recalled: number };
}

export interface LibraryEntry extends StudyNote {
  title: string;
  chatId: string;
  createdAt: string;
  lesson: string;
  cards: Pick<Card, "question" | "material" | "answer" | "verdict" | "feedback" | "modelSolution">[];
}

export interface DeviceStatus {
  enabled: boolean;
  url: string | null;
  error: string | null;
  invite: { code: string; expires: number } | null;
  clients: { id: string; name: string; connected: boolean; created: number }[];
}

/** One visual the tutor offered: the message it is in, and the idea it would show, word for word. */
const VisualOffer = z.object({ chatId: Id, messageId: Id, idea: z.string().min(1).max(600) });

export const RpcInputs = {
  "devices.control": z.discriminatedUnion("action", [
    z.object({ action: z.literal("status") }),
    z.object({ action: z.literal("start") }),
    z.object({ action: z.literal("stop") }),
    z.object({ action: z.literal("invite") }),
    z.object({ action: z.literal("cancel") }),
    z.object({ action: z.literal("revoke"), id: z.string().uuid() }),
  ]),
  "study.summary": z.object({ chatId: Id }),
  "study.finish": z.object({ chatId: Id }),
  "study.target": z.object({ chatId: Id, target: z.number().int().min(1).max(10) }),
  "study.preferences": z.object({
    chatId: Id,
    questionFormat: QuestionFormat.optional(),
    explanationLength: ExplanationLength.optional(),
    target: z.number().int().min(1).max(10).optional(),
    /** When true, retires an unanswered open card and queues a fresh one in the updated format. */
    replaceOpenCard: z.boolean().optional(),
  }),
  "study.defaults": z.object({
    defaultQuestionFormat: QuestionFormat.optional(),
    defaultExplanationLength: ExplanationLength.optional(),
  }),
  "study.review": z.object({}),
  "study.library": z.object({}),
  "study.notes": z.object({ chatId: Id }),
  "study.annotate": z.object({ messageId: Id, saved: z.boolean(), note: z.string().max(8_000) }),
  "study.material": z.object({}),
  "app.bootstrap": z.object({}),
  "providers.refresh": z.object({}),
  "providers.testProxy": z.object({}),
  "chats.list": z.object({}),
  "chats.get": z.object({ chatId: Id }),
  "chats.createGoal": z.object({
    text: z.string().trim().min(1).max(4_000),
    material: z.string().trim().max(16_000).optional(),
  }),
  "chats.createFree": z.object({}),
  "chats.createPractice": z.object({
    claimIds: z.array(Id).max(2_000).optional(),
    topicId: z.string().max(2_000).optional(),
    factIds: z.array(Id).max(2_000).optional(),
    title: z.string().trim().max(120).optional(),
  }),
  /** `text` null: "I don't know", or "Show me" on a new fact. */
  "recall.answer": z.object({ chatId: Id, roundId: Id, itemId: Id, retry: z.boolean(), text: z.string().trim().min(1).max(500).nullable() }),
  "recall.later": z.object({ chatId: Id, roundId: Id }),
  "recall.dispute": z.object({ chatId: Id, roundId: Id, itemId: Id }),
  "facts.get": z.object({ factId: Id }),
  "facts.delete": z.object({ factId: Id }),
  "chats.send": z.object({
    chatId: Id,
    text: z.string().trim().min(1).max(20_000),
    shaping: z.object({ revision: z.number().int().min(0), leftOut: z.array(Slug).max(30) }).optional(),
  }),
  "chats.note": z.object({ chatId: Id, text: z.string().trim().min(1).max(20_000) }),
  "chats.answerCard": z.object({ chatId: Id, cardId: Id, answer: CardAnswer }),
  "chats.nextProblem": z.object({ chatId: Id }),
  "chats.cancel": z.object({ chatId: Id }),
  "chats.retry": z.object({ chatId: Id }),
  "chats.rename": z.object({ chatId: Id, title: z.string().trim().min(1).max(200) }),
  "chats.delete": z.object({ chatIds: z.array(Id).min(1).max(5_000) }),
  "chats.read": z.object({ chatId: Id }),
  "asides.get": z.object({ chatId: Id, cardId: Id }),
  "cards.event": z.object({ chatId: Id, cardId: Id, event: CardEvent, duringFinishing: z.boolean().optional() }),
  "cards.background": z.object({ chatId: Id, cardId: Id, text: z.string().trim().max(1_000).default("") }),
  "cards.know": z.object({ chatId: Id, cardId: Id }),
  "cards.unknow": z.object({ chatId: Id, cardId: Id }),
  "asides.send": z.object({ chatId: Id, cardId: Id, text: z.string().trim().min(1).max(4_000) }),
  "visuals.get": VisualOffer,
  "visuals.make": VisualOffer,
  "goals.planAction": z.object({
    goalId: Id,
    claimId: Id,
    action: z.enum(["know", "unknow", "park", "unpark"]),
  }),
  "goals.skipMeasure": z.object({ goalId: Id }),
  "goals.startOutline": z.object({
    goalId: Id,
    revision: z.number().int().min(0),
    questionFormat: QuestionFormat.optional(),
    keep: z.array(Slug).min(1).max(30),
  }),
  "goals.milestone": z.object({ goalId: Id, key: Slug, action: z.enum(["start", "retry", "drop"]) }),
  "goals.startCapstone": z.object({ goalId: Id }),
  "goals.addMilestones": z.object({ goalId: Id, text: z.string().trim().min(1).max(2_000) }),
  "goals.wrapUp": z.object({ goalId: Id }),
  "goals.keepGoing": z.object({ goalId: Id }),
  "graph.get": z.object({ goalId: Id.nullable(), claimId: Id.nullable().optional() }),
  "graph.claim": z.object({ claimId: Id }),
  "graph.planDelete": z.union([z.object({ claimId: Id }), z.object({ topicId: z.string().min(1).max(500) })]),
  "graph.delete": z.union([z.object({ claimId: Id, token: z.string().max(200) }), z.object({ topicId: z.string().min(1).max(500), token: z.string().max(200) })]),
  "graph.search": z.object({
    query: z.string().max(500),
    limit: z.number().int().min(1).max(200).optional(),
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
    claudeProxyToken: z.string().max(500).nullable().optional(),
    defaultQuestionFormat: QuestionFormat.optional(),
    defaultExplanationLength: ExplanationLength.optional(),
  }),
  "data.export": z.object({}),
  // Main writes the clipboard: the renderer is denied every web permission.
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
  "devices.control": DeviceStatus;
  "study.summary": StudySummary;
  "study.finish": StudySummary;
  "study.target": StudySummary;
  "study.preferences": StudySummary;
  "study.defaults": Settings;
  "study.review": { chatId: string };
  "study.library": LibraryEntry[];
  "study.notes": StudyNote[];
  "study.annotate": StudyNote;
  "study.material": { name: string; text: string; truncated: boolean } | null;
  "app.bootstrap": Bootstrap;
  "providers.refresh": ProviderStatus[];
  "providers.testProxy": { model: string };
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
  "recall.answer": RecallResult;
  "recall.later": { ok: true };
  "recall.dispute": { ok: true };
  "facts.get": FactDetail;
  "facts.delete": { ok: true };
  "chats.send": { ok: true };
  "chats.note": { ok: true };
  "chats.answerCard": { ok: true };
  "chats.nextProblem": { ok: true };
  "chats.cancel": { ok: true };
  "chats.retry": { ok: true };
  "chats.rename": { ok: true };
  "chats.delete": { ok: true };
  "chats.read": { ok: true };
  "asides.get": AsideView;
  "cards.event": { cue: boolean };
  "cards.background": { ok: true };
  "cards.know": { ok: true };
  "cards.unknow": { ok: true };
  "asides.send": { ok: true };
  "visuals.get": VisualView;
  "visuals.make": { ok: true };
  "goals.planAction": { ok: true };
  "goals.skipMeasure": { ok: true };
  "goals.startOutline": { ok: true };
  "goals.milestone": { ok: true };
  "goals.startCapstone": { ok: true };
  "goals.addMilestones": { ok: true };
  "goals.wrapUp": { ok: true };
  "goals.keepGoing": { ok: true };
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

export interface DeletePlan {
  claimIds: string[];
  names: string[];
  kept: number;
  dependents: number;
  orphans: number;
  orphanGoals: string[];
  chats: { id: string; title: string; open: boolean }[];
  goals: { id: string; title: string; lostTarget: boolean }[];
  /** Facts nothing else uses, deleted with it. */
  facts: number;
  blocked: string | null;
  token: string;
}

export type RpcResult<M extends RpcMethod> =
  | { ok: true; value: RpcOutputs[M] }
  | { ok: false; error: string };

export interface AsideMessage {
  id: string;
  role: "user" | "helper" | "error";
  text: string;
  createdAt: string;
}

export interface AsideView {
  messages: AsideMessage[];
  running: boolean;
  streaming: string;
}

export type ServerEvent =
  | { type: "chat.changed"; chatId: string }
  | { type: "chat.delta"; chatId: string; messageId: string; partIndex: number; text: string }
  | { type: "chats.changed" }
  | { type: "aside.changed"; chatId: string; cardId: string }
  | { type: "aside.delta"; chatId: string; cardId: string; text: string }
  | { type: "visual.changed"; chatId: string; messageId: string }
  | { type: "graph.changed" }
  | { type: "providers.changed" };

export const IPC_INVOKE = "lati:invoke";
export const IPC_EVENT = "lati:event";

export interface LatiBridge {
  invoke<M extends RpcMethod>(method: M, input: RpcInput<M>): Promise<RpcResult<M>>;
  onEvent(listener: (event: ServerEvent) => void): () => void;
  platform: string;
  /** False on a signed-in device: it learns, and leaves settings, deleting and imports to the computer running Lati. */
  owner: boolean;
}

/** Where the visual a tutor offered stands: not asked for, being written, ready to show, or given up on. */
export interface VisualView {
  state: "none" | "making" | "ready" | "failed";
  html: string | null;
  error: string | null;
}

/** Something wrong with a tutor-written visual, in words its writer can act on. A fatal one means it must not be shown. */
export interface VisualProblem {
  text: string;
  fatal: boolean;
}
