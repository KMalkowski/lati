import {
  CONFIDENT,
  type AsideMessage,
  type Card,
  type Chat,
  type ChatKind,
  type ChatSummary,
  type Claim,
  type ClaimStatus,
  type Confidence,
  type Edge,
  type Evidence,
  type EvidenceType,
  type Goal,
  type GoalClaimRole,
  type GoalOutline,
  type RubricItem,
  type JobKind,
  type JobStatus,
  type Message,
  type MessagePart,
  type Settings,
  type Stage,
} from "@lati/contracts";
import { isKnown, isSelfReported, normalizeStatement, wouldCreateCycle } from "@lati/learning-core";
import { newId, nowIso, PENDING_TABLES, transaction, type Db } from "./db.ts";

/** Tables a goal's burndown replays by time. */
const HISTORY_TABLES = new Set<string>(["evidence", "edges", "goal_claims", "goal_log"]);

type Row = Record<string, unknown>;

const str = (v: unknown): string => v as string;
/** Labels the LearnHarness importer gives sessions it couldn't find a title for. */
export const UNTITLED_SESSION = "LearnHarness session";
export const UNTITLED_NOTES = "Imported notes";
const UNTITLED_SESSIONS = new Set([UNTITLED_SESSION, UNTITLED_NOTES]);
/** An imported session's topic key: sessions with the same title are one topic; untitled ones stay apart. */
const sessionKey = (r: Row) => (UNTITLED_SESSIONS.has(str(r.label)) ? `s:${str(r.label)}#${str(r.ref)}` : `s:${str(r.label)}`);
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toClaim(r: Row): Claim {
  return {
    id: str(r.id),
    name: str(r.name),
    statement: str(r.statement),
    aliases: JSON.parse(str(r.aliases)) as string[],
    origin: strOrNull(r.origin),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

function toEvidence(r: Row): Evidence {
  return {
    id: str(r.id),
    claimId: str(r.claim_id),
    type: str(r.type) as EvidenceType,
    confidence: r.confidence == null ? null : (Number(r.confidence) as Confidence),
    chatId: strOrNull(r.chat_id),
    goalId: strOrNull(r.goal_id),
    cardKind: strOrNull(r.card_kind),
    written: r.written == null ? null : Number(r.written) === 1,
    targetId: strOrNull(r.target_id),
    felt: (strOrNull(r.felt) as Evidence["felt"]) ?? null,
    optIn: strOrNull(r.opt_in),
    origin: strOrNull(r.origin),
    note: strOrNull(r.note),
    createdAt: str(r.created_at),
  };
}

function toGoal(r: Row): Goal {
  return {
    id: str(r.id),
    chatId: str(r.chat_id),
    title: str(r.title),
    stage: str(r.stage) as Stage,
    currentClaimId: strOrNull(r.current_claim_id),
    startDate: strOrNull(r.start_date),
    endDate: strOrNull(r.end_date),
    noDate: Number(r.no_date ?? 0) === 1,
    measureFrom: strOrNull(r.measure_from),
    outline: r.outline == null ? null : (JSON.parse(str(r.outline)) as GoalOutline),
    outlineRevision: Number(r.scope_revision ?? 0),
    checkDue: strOrNull(r.check_due),
    currentMilestoneId: strOrNull(r.current_milestone_id),
    capstoneClaimId: strOrNull(r.capstone_claim_id),
    capstoneRubric: r.capstone_rubric == null ? null : (JSON.parse(str(r.capstone_rubric)) as RubricItem[]),
    closedReason: r.closed_reason == null ? null : (str(r.closed_reason) as "reached" | "wrapped"),
    closedAt: strOrNull(r.closed_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

function toChat(r: Row): Chat {
  return {
    id: str(r.id),
    kind: str(r.kind) as ChatKind,
    title: str(r.title),
    goalId: strOrNull(r.goal_id),
    focus: r.focus == null ? null : (JSON.parse(str(r.focus)) as string[]),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: str(r.id),
    chatId: str(r.chat_id),
    role: str(r.role) as Message["role"],
    parts: JSON.parse(str(r.parts)) as MessagePart[],
    createdAt: str(r.created_at),
  };
}

/** SQL filter for pending rows: undefined = all; null = committed only; string = committed plus that job's. */
function scopeSql(column: string, jobId: string | null | undefined): [string, string[]] {
  if (jobId === undefined) return ["", []];
  if (jobId === null) return [` AND ${column} IS NULL`, []];
  return [` AND (${column} IS NULL OR ${column} = ?)`, [jobId]];
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

/** FTS5 query from free text: each word as a quoted prefix term, OR-ed. */
export function ftsQuery(text: string): string | null {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((w) => `"${w}"*`).join(" OR ");
}

export interface GoalClaimRow {
  claimId: string;
  role: GoalClaimRole;
  proposedFor: string | null;
  depth: number;
  pending: boolean;
  createdAt: string;
  /** Target rows: the area covered (goals from before trees) and the skill promised. */
  area: string | null;
  canDo: string | null;
  /** Tree goals: the milestone whose branch first brought the claim in, and whether that branch created it. */
  branch: string | null;
  owned: boolean;
  /** Milestone rows: their steps, each set once (an attempt restarts from `attemptFrom`). */
  milestoneOrder: number | null;
  expanded: boolean;
  measureFrom: string | null;
  measuredAt: string | null;
  reachedAt: string | null;
  stuck: boolean;
  attemptFrom: string | null;
  /** Its check was due when the learner switched away: asked when it resumes. */
  checkPending: boolean;
}

/** A tree goal's started outline: its stored stage is draft, teach or done, and `stage` reads as its step. */
export const isTreeGoal = (goal: Pick<Goal, "outline">): boolean => !!goal.outline?.startedAt;

export type MilestonePatch = Partial<Pick<GoalClaimRow, "expanded" | "measureFrom" | "measuredAt" | "reachedAt" | "stuck" | "attemptFrom" | "milestoneOrder" | "canDo" | "checkPending">>;

export class Repo {
  constructor(readonly db: Db) {}

  // ─── Claims & graph ────────────────────────────────────────────────────

  claim(id: string): Claim | null {
    const r = this.db.prepare("SELECT * FROM claims WHERE id = ?").get(id) as Row | undefined;
    return r ? toClaim(r) : null;
  }

  claims(ids: readonly string[]): Claim[] {
    if (ids.length === 0) return [];
    const rows = this.db.prepare(`SELECT * FROM claims WHERE id IN (${placeholders(ids.length)})`).all(...ids) as Row[];
    const byId = new Map(rows.map((r) => [str(r.id), toClaim(r)]));
    return ids.map((id) => byId.get(id)).filter((c): c is Claim => c !== undefined);
  }

  /** A claim with exactly this normalized statement, committed or written by `jobId`. */
  claimIdByNorm(norm: string, jobId: string): string | null {
    const r = this.db.prepare("SELECT id FROM claims WHERE norm = ? AND (job_id IS NULL OR job_id = ?) LIMIT 1").get(norm, jobId) as Row | undefined;
    return r ? str(r.id) : null;
  }

  /** Name of a committed claim that duplicates one this job wrote, if any. */
  committedTwinOfJobClaim(jobId: string): string | null {
    const r = this.db
      .prepare("SELECT d.name FROM claims c JOIN claims d ON d.norm = c.norm AND d.id <> c.id WHERE c.job_id = ? AND d.job_id IS NULL LIMIT 1")
      .get(jobId) as Row | undefined;
    return r ? str(r.name) : null;
  }

  claimsForJob(jobId: string): Claim[] {
    return (this.db.prepare("SELECT * FROM claims WHERE job_id = ?").all(jobId) as Row[]).map(toClaim);
  }

  claimCount(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM claims WHERE job_id IS NULL").get() as { n: number }).n;
  }

  /** Full-text search. With `jobId`, only committed claims and that job's own pending ones. */
  searchClaims(text: string, limit = 10, jobId?: string): Claim[] {
    const q = ftsQuery(text);
    if (!q) return [];
    const scoped = jobId !== undefined;
    const rows = this.db
      .prepare(
        `SELECT claims.* FROM claims_fts JOIN claims ON claims.rowid = claims_fts.rowid
         WHERE claims_fts MATCH ? ${scoped ? "AND (claims.job_id IS NULL OR claims.job_id = ?)" : ""}
         ORDER BY bm25(claims_fts) LIMIT ?`,
      )
      .all(...(scoped ? [q, jobId, limit] : [q, limit])) as Row[];
    return rows.map(toClaim);
  }

  /** A claim a job may use: committed, or written by that job. */
  claimVisible(id: string, jobId: string): Claim | null {
    const r = this.db.prepare("SELECT * FROM claims WHERE id = ? AND (job_id IS NULL OR job_id = ?)").get(id, jobId) as Row | undefined;
    return r ? toClaim(r) : null;
  }

  pendingClaimIds(): Set<string> {
    const rows = this.db.prepare("SELECT id FROM claims WHERE job_id IS NOT NULL").all() as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  insertClaim(input: { name: string; statement: string; aliases?: string[]; origin?: string | null; jobId: string | null; createdAt?: string }): Claim {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare(
        "INSERT INTO claims (id, name, statement, norm, aliases, origin, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.name,
        input.statement,
        normalizeStatement(input.statement),
        JSON.stringify(input.aliases ?? []),
        input.origin ?? null,
        input.jobId,
        input.createdAt ?? now,
        now,
      );
    return this.claim(id)!;
  }

  mergeAliases(claimId: string, aliases: readonly string[]): void {
    const claim = this.claim(claimId);
    if (!claim) return;
    const merged = [...new Set([...claim.aliases, ...aliases])];
    if (merged.length === claim.aliases.length) return;
    this.db.prepare("UPDATE claims SET aliases = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(merged), nowIso(), claimId);
  }

  committedClaimByNorm(norm: string): Claim | null {
    const r = this.db.prepare("SELECT * FROM claims WHERE norm = ? AND job_id IS NULL LIMIT 1").get(norm) as Row | undefined;
    return r ? toClaim(r) : null;
  }

  setOrigin(claimId: string, origin: string): void {
    this.db.prepare("UPDATE claims SET origin = ?, updated_at = ? WHERE id = ? AND origin IS NULL").run(origin, nowIso(), claimId);
  }

  claimByOrigin(origin: string): Claim | null {
    const r = this.db.prepare("SELECT * FROM claims WHERE origin = ?").get(origin) as Row | undefined;
    return r ? toClaim(r) : null;
  }

  /** `jobId`: undefined = all rows; null = committed only; string = committed plus that job's. */
  allEdges(jobId?: string | null): Edge[] {
    const [where, args] = scopeSql("job_id", jobId);
    return (this.db.prepare(`SELECT * FROM edges WHERE 1=1${where}`).all(...args) as Row[]).map((r) => ({
      id: str(r.id),
      premiseId: str(r.premise_id),
      claimId: str(r.claim_id),
      createdAt: str(r.created_at),
    }));
  }

  edgesWithPending(): { id: string; premiseId: string; claimId: string; pending: boolean }[] {
    return (this.db.prepare("SELECT id, premise_id, claim_id, job_id FROM edges").all() as Row[]).map((r) => ({
      id: str(r.id),
      premiseId: str(r.premise_id),
      claimId: str(r.claim_id),
      pending: r.job_id !== null,
    }));
  }

  /**
   * Adds premise → claim unless it exists. Throws on a loop. Returns false if
   * the edge already existed.
   */
  insertEdge(premiseId: string, claimId: string, jobId: string | null, origin: string | null = null, edges?: Edge[]): boolean {
    // Only an edge that is committed (or this job's own) counts as existing; another job's may still be discarded.
    const existing = this.db
      .prepare("SELECT job_id FROM edges WHERE premise_id = ? AND claim_id = ?")
      .get(premiseId, claimId) as Row | undefined;
    if (existing && (existing.job_id === null || existing.job_id === jobId)) return false;
    if (existing) throw new BusyEdgeError();
    if (wouldCreateCycle(edges ?? this.allEdges(jobId), premiseId, claimId)) {
      throw new LoopError(premiseId, claimId);
    }
    const now = nowIso();
    const id = newId();
    this.db
      .prepare("INSERT INTO edges (id, premise_id, claim_id, origin, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, premiseId, claimId, origin, jobId, now, now);
    edges?.push({ id, premiseId, claimId, createdAt: now });
    return true;
  }

  premisesOf(claimId: string, jobId?: string | null): Claim[] {
    const [e, ea] = scopeSql("edges.job_id", jobId);
    const [c, ca] = scopeSql("claims.job_id", jobId);
    const rows = this.db
      .prepare(`SELECT claims.* FROM edges JOIN claims ON claims.id = edges.premise_id WHERE edges.claim_id = ?${e}${c}`)
      .all(claimId, ...ea, ...ca) as Row[];
    return rows.map(toClaim);
  }

  dependentsOf(claimId: string, jobId?: string | null): Claim[] {
    const [e, ea] = scopeSql("edges.job_id", jobId);
    const [c, ca] = scopeSql("claims.job_id", jobId);
    const rows = this.db
      .prepare(`SELECT claims.* FROM edges JOIN claims ON claims.id = edges.claim_id WHERE edges.premise_id = ?${e}${c}`)
      .all(claimId, ...ea, ...ca) as Row[];
    return rows.map(toClaim);
  }

  addSource(claimId: string, kind: string, ref: string, label: string, jobId: string | null): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO claim_sources (id, claim_id, kind, ref, label, job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (claim_id, kind, ref) DO NOTHING`,
      )
      .run(newId(), claimId, kind, ref, label, jobId, now, now);
  }

  sources(claimId: string): { kind: string; ref: string; label: string }[] {
    return (this.db.prepare("SELECT kind, ref, label FROM claim_sources WHERE claim_id = ? ORDER BY created_at").all(claimId) as Row[]).map(
      (r) => ({ kind: str(r.kind), ref: str(r.ref), label: str(r.label) }),
    );
  }

  // ─── Evidence & status ─────────────────────────────────────────────────

  insertEvidence(input: {
    claimId: string;
    type: EvidenceType;
    confidence: Confidence | null;
    chatId: string | null;
    goalId: string | null;
    cardKind?: string | null;
    /** Answered in their own words (true) or picked from choices (false); null when there was no answer to read. */
    written?: boolean | null;
    /** A "Where you are" click: the milestone it was asked for. */
    targetId?: string | null;
    /** The learner's Pace mark on the answer. */
    felt?: "easy" | "hard" | null;
    /** "card": "I know this already" on a card. */
    origin?: string | null;
    note: string | null;
    jobId: string | null;
  }): string {
    const now = nowIso();
    const id = newId();
    const written = input.written == null ? null : input.written ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO evidence (id, claim_id, type, confidence, chat_id, goal_id, card_kind, written, target_id, felt, origin, note, job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.claimId, input.type, input.confidence, input.chatId, input.goalId, input.cardKind ?? null, written, input.targetId ?? null, input.felt ?? null, input.origin ?? null, input.note, input.jobId, now, now);
    return id;
  }

  /** Undo one "I know this already" tap: that row alone stops counting from now on (it stays on record for history). */
  revokeEvidence(id: string): boolean {
    const now = nowIso();
    const r = this.db.prepare("UPDATE evidence SET revoked_at = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL").run(now, now, id);
    return Number(r.changes) > 0;
  }

  /** Is this evidence row still standing (committed, not revoked)? */
  evidenceStands(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM evidence WHERE id = ? AND revoked_at IS NULL").get(id);
  }

  evidenceRow(id: string): (Evidence & { revokedAt: string | null; jobId: string | null }) | null {
    const r = this.db.prepare("SELECT * FROM evidence WHERE id = ?").get(id) as Row | undefined;
    return r ? { ...toEvidence(r), revokedAt: strOrNull(r.revoked_at), jobId: strOrNull(r.job_id) } : null;
  }

  /** A "too easy" check's test-out outcome: the probe's card id, or "lapsed". Written with the grade's commit. */
  setEvidenceOptIn(id: string, value: string): void {
    this.db.prepare("UPDATE evidence SET opt_in = ?, updated_at = ? WHERE id = ?").run(value, nowIso(), id);
  }

  /** Evidence rows a job wrote (pending until it commits). */
  jobEvidence(jobId: string): Evidence[] {
    return (this.db.prepare("SELECT * FROM evidence WHERE job_id = ? ORDER BY created_at, id").all(jobId) as Row[]).map(toEvidence);
  }

  // ─── Instruments (local only, never synced) ─────────────────────────────

  insertCardEvent(chatId: string, cardId: string, event: string, meta: Record<string, unknown> | null): void {
    this.db
      .prepare("INSERT INTO card_events (id, chat_id, card_id, event, meta, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(newId(), chatId, cardId, event, meta ? JSON.stringify(meta) : null, nowIso());
  }

  /** A card's events, oldest first. */
  cardEvents(cardId: string): { event: string; meta: Record<string, unknown> | null; at: string }[] {
    return (this.db.prepare("SELECT event, meta, at FROM card_events WHERE card_id = ? ORDER BY at, id").all(cardId) as Row[]).map((r) => ({
      event: str(r.event),
      meta: r.meta == null ? null : (JSON.parse(str(r.meta)) as Record<string, unknown>),
      at: str(r.at),
    }));
  }

  /** How many eligible returns have been seen so far (the resume cue alternates on them). */
  countEligibleReturns(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM card_events WHERE event = 'returned' AND meta LIKE '%\"eligible\":true%'").get() as Row).n);
  }

  insertJobEvent(chatId: string, jobId: string, event: string): void {
    this.db.prepare("INSERT INTO job_events (id, chat_id, job_id, event, at) VALUES (?, ?, ?, ?, ?)").run(newId(), chatId, jobId, event, nowIso());
  }

  /**
   * Undo "I know this": the idea's taps stop counting from now on (wherever they were made, since the panel offers
   * Undo for any self-reported idea), but stay on record for the burndown's history.
   */
  revokeSelfReports(claimId: string): void {
    const now = nowIso();
    this.db
      .prepare("UPDATE evidence SET revoked_at = ?, updated_at = ? WHERE claim_id = ? AND type = 'self_reported' AND revoked_at IS NULL")
      .run(now, now, claimId);
  }

  /** Committed evidence including revoked taps (with when they were revoked), for replaying history. */
  evidenceHistory(claimIds: readonly string[]): (Evidence & { revokedAt: string | null })[] {
    const out: (Evidence & { revokedAt: string | null })[] = [];
    for (let i = 0; i < claimIds.length; i += 500) {
      const chunk = claimIds.slice(i, i + 500);
      const rows = this.db
        .prepare(`SELECT * FROM evidence WHERE claim_id IN (${placeholders(chunk.length)}) AND job_id IS NULL ORDER BY created_at, id`)
        .all(...chunk) as Row[];
      for (const r of rows) out.push({ ...toEvidence(r), revokedAt: strOrNull(r.revoked_at) });
    }
    return out;
  }

  evidence(claimId: string, jobId?: string | null): Evidence[] {
    return this.evidenceFor([claimId], jobId).get(claimId) ?? [];
  }

  /** `jobId`: undefined = all rows; null = committed only; string = committed plus that job's. */
  evidenceFor(claimIds: readonly string[], jobId?: string | null): Map<string, Evidence[]> {
    const out = new Map<string, Evidence[]>(claimIds.map((id) => [id, []]));
    if (claimIds.length === 0) return out;
    // Chunk to stay under SQLite's variable limit.
    for (let i = 0; i < claimIds.length; i += 500) {
      const chunk = claimIds.slice(i, i + 500);
      const scope = jobId === undefined ? "" : jobId === null ? " AND job_id IS NULL" : " AND (job_id IS NULL OR job_id = ?)";
      const args: string[] = typeof jobId === "string" ? [...chunk, jobId] : [...chunk];
      const rows = this.db
        .prepare(`SELECT * FROM evidence WHERE claim_id IN (${placeholders(chunk.length)}) AND revoked_at IS NULL${scope} ORDER BY created_at, id`)
        .all(...args) as Row[];
      for (const r of rows) out.get(str(r.claim_id))!.push(toEvidence(r));
    }
    return out;
  }

  knownSet(claimIds: readonly string[], jobId?: string | null): Set<string> {
    const known = new Set<string>();
    for (const [id, ev] of this.evidenceFor(claimIds, jobId)) if (isKnown(ev)) known.add(id);
    return known;
  }

  selfReportedSet(claimIds: readonly string[], jobId?: string | null): Set<string> {
    const out = new Set<string>();
    for (const [id, ev] of this.evidenceFor(claimIds, jobId)) if (isSelfReported(ev)) out.add(id);
    return out;
  }

  /** Graded checks on a claim within a goal (drives the recheck ladder). */
  /**
   * `since`: only within the current attempt (a tree goal's milestone, tried again). `milestoneId`: only checks asked
   * while that milestone was being learned (another milestone's checks on a shared idea are its own budget).
   */
  checkAttempts(goalId: string, claimId: string, since: string | null = null, milestoneId: string | null = null): number {
    return (
      this.db
        .prepare(
          `SELECT count(*) AS n FROM evidence WHERE goal_id = ? AND claim_id = ? AND card_kind = 'check'${since ? " AND created_at > ?" : ""}${milestoneId ? " AND target_id = ?" : ""}`,
        )
        .get(goalId, claimId, ...(since ? [since] : []), ...(milestoneId ? [milestoneId] : [])) as { n: number }
    ).n;
  }

  /** For the UI pass no jobId (pending rows show as "pending"); jobs pass their own id. */
  status(claimIds: readonly string[], goalId: string | null, jobId?: string): Map<string, ClaimStatus> {
    const known = this.knownSet(claimIds, jobId);
    const parked = goalId ? this.parkedSet(goalId, jobId) : new Set<string>();
    const pending = jobId === undefined ? this.pendingClaimIds() : new Set<string>();
    return new Map(
      claimIds.map((id) => [
        id,
        // Known beats parked: an idea set aside here but checked anywhere is known (as the engine and burndown see it).
        pending.has(id) ? "pending" : known.has(id) ? "known" : parked.has(id) ? "parked" : "unknown",
      ]),
    );
  }

  // ─── Schedule ──────────────────────────────────────────────────────────

  schedule(claimId: string): { step: number; dueAt: string } | null {
    const r = this.db.prepare("SELECT step, due_at FROM schedule WHERE claim_id = ?").get(claimId) as Row | undefined;
    return r ? { step: Number(r.step), dueAt: str(r.due_at) } : null;
  }

  setSchedule(claimId: string, step: number, dueAt: string): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO schedule (claim_id, step, due_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (claim_id) DO UPDATE SET step = excluded.step, due_at = excluded.due_at, updated_at = excluded.updated_at`,
      )
      .run(claimId, step, dueAt, now, now);
  }

  /** Claims whose review is due by `now`. */
  dueSet(now: string): Set<string> {
    return new Set(
      (this.db.prepare("SELECT claim_id FROM schedule WHERE due_at <= ?").all(now) as Row[]).map((r) => str(r.claim_id)),
    );
  }

  /** Goals and LearnHarness sessions, with the claims each brought in: the graph's topics. */
  topicMemberships(): {
    topics: { key: string; name: string; kind: "goal" | "session"; createdAt: string }[];
    memberships: { claimId: string; topicKey: string; at: string }[];
  } {
    // A goal's topic is named as its chat is (renamed by the learner), not by the request the tutor works from.
    const goals = this.db.prepare("SELECT g.id, coalesce(c.title, g.title) AS title, g.created_at FROM goals g LEFT JOIN chats c ON c.id = g.chat_id").all() as Row[];
    const goalRows = this.db.prepare("SELECT goal_id, claim_id, created_at FROM goal_claims").all() as Row[];
    const sessionRows = this.db
      .prepare("SELECT claim_id, ref, label, created_at FROM claim_sources WHERE kind IN ('lh_session', 'lh_notes')")
      .all() as Row[];
    const sessions = new Map<string, { name: string; at: string }>();
    for (const r of sessionRows) {
      const k = sessionKey(r);
      const cur = sessions.get(k);
      if (!cur || str(r.created_at) < cur.at) sessions.set(k, { name: str(r.label), at: str(r.created_at) });
    }
    return {
      topics: [
        ...goals.map((g) => ({ key: `g:${str(g.id)}`, name: str(g.title), kind: "goal" as const, createdAt: str(g.created_at) })),
        ...[...sessions].map(([key, v]) => ({ key, name: v.name, kind: "session" as const, createdAt: v.at })),
      ],
      memberships: [
        ...goalRows.map((r) => ({ claimId: str(r.claim_id), topicKey: `g:${str(r.goal_id)}`, at: str(r.created_at) })),
        ...sessionRows.map((r) => ({ claimId: str(r.claim_id), topicKey: sessionKey(r), at: str(r.created_at) })),
      ],
    };
  }

  /** A kept idea leaves a deleted imported topic: its source rows for that session go, so it moves to its other topic. */
  detachSession(claimId: string, topicKey: string): void {
    const rows = this.db.prepare("SELECT id, ref, label FROM claim_sources WHERE claim_id = ? AND kind IN ('lh_session', 'lh_notes')").all(claimId) as Row[];
    const del = this.db.prepare("DELETE FROM claim_sources WHERE id = ?");
    for (const r of rows) if (sessionKey(r) === topicKey) del.run(str(r.id));
  }

  goalIds(): string[] {
    return (this.db.prepare("SELECT id FROM goals").all() as Row[]).map((r) => str(r.id));
  }

  dueClaims(now: string, limit: number): string[] {
    return (
      this.db.prepare("SELECT claim_id FROM schedule WHERE due_at <= ? ORDER BY due_at LIMIT ?").all(now, limit) as Row[]
    ).map((r) => str(r.claim_id));
  }

  /** Claims whose latest committed practice result in this chat is a miss: still due a retest. */
  missedInChat(chatId: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT e.claim_id FROM evidence e
           WHERE e.chat_id = ? AND e.job_id IS NULL AND e.type IN ('recalled','missed')
             AND e.created_at = (SELECT max(created_at) FROM evidence x WHERE x.chat_id = e.chat_id AND x.claim_id = e.claim_id AND x.job_id IS NULL AND x.type IN ('recalled','missed'))
             AND (e.type = 'missed' OR CAST(e.confidence AS INTEGER) < ${CONFIDENT})
           ORDER BY e.created_at`,
        )
        .all(chatId) as Row[]
    ).map((r) => str(r.claim_id));
  }

  /** Removes a claim from Practice unless real practice evidence or a verified "known" keeps it there. */
  unscheduleIfUnverified(claimId: string): void {
    const practiced = this.db.prepare("SELECT 1 FROM evidence WHERE claim_id = ? AND type IN ('recalled','missed') LIMIT 1").get(claimId);
    if (practiced || this.knownSet([claimId], null).has(claimId)) return;
    this.db.prepare("DELETE FROM schedule WHERE claim_id = ?").run(claimId);
  }

  scheduledClaims(limit: number): string[] {
    return (this.db.prepare("SELECT claim_id FROM schedule ORDER BY due_at LIMIT ?").all(limit) as Row[]).map((r) => str(r.claim_id));
  }

  private unpracticedCache: { key: number; ids: string[] } | null = null;

  /**
   * Ideas in the graph that Practice can start on though they aren't scheduled yet, oldest first: known ones, and ones
   * taught somewhere (say, imported from LearnHarness) with no graded result since. One that was checked and missed
   * isn't held, so it waits for a goal to teach it. A practice result schedules them like any other. Cached until
   * the next write, since the Home and sidebar counts ask on every refresh.
   */
  unpracticedClaims(limit = Infinity): string[] {
    const key = Number((this.db.prepare("SELECT coalesce(max(rowid), 0) AS k FROM change_log").get() as { k: number }).k);
    if (this.unpracticedCache?.key !== key) {
      const rows = this.db
        .prepare(
          `SELECT c.id,
                  EXISTS (SELECT 1 FROM evidence v WHERE v.claim_id = c.id AND v.job_id IS NULL AND v.revoked_at IS NULL AND v.type <> 'taught'
                          AND (v.card_kind IS NULL OR v.card_kind <> 'measure')) AS graded
           FROM claims c
           WHERE c.job_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM schedule s WHERE s.claim_id = c.id)
             AND EXISTS (SELECT 1 FROM evidence e WHERE e.claim_id = c.id AND e.job_id IS NULL AND e.revoked_at IS NULL
                         AND (e.card_kind IS NULL OR e.card_kind <> 'measure')
                         AND e.type IN ('taught', 'explained_back', 'checked_correct', 'recalled', 'self_reported'))
           ORDER BY c.created_at, c.id`,
        )
        .all() as Row[];
      // Never graded: it was taught (that's how it got here). Graded: only if that leaves it known.
      const known = this.knownSet(rows.filter((r) => r.graded).map((r) => str(r.id)), null);
      const ids = rows.filter((r) => !r.graded || known.has(str(r.id))).map((r) => str(r.id));
      this.unpracticedCache = { key, ids };
    }
    return this.unpracticedCache.ids.slice(0, limit);
  }

  /** Everything Practice can pose problems on: scheduled, or learned and not practiced yet. */
  practicableSet(): Set<string> {
    const scheduled = (this.db.prepare("SELECT claim_id FROM schedule").all() as Row[]).map((r) => str(r.claim_id));
    return new Set([...scheduled, ...this.unpracticedClaims()]);
  }

  practiceSummary(now: string): { due: number; available: number; fresh: number; nextDue: string | null } {
    const due = (this.db.prepare("SELECT count(*) AS n FROM schedule WHERE due_at <= ?").get(now) as { n: number }).n;
    const scheduled = (this.db.prepare("SELECT count(*) AS n FROM schedule").get() as { n: number }).n;
    const next = this.db.prepare("SELECT min(due_at) AS d FROM schedule WHERE due_at > ?").get(now) as { d: string | null };
    const fresh = this.unpracticedClaims().length;
    return { due, available: scheduled + fresh, fresh, nextDue: next.d };
  }

  // ─── Goals ─────────────────────────────────────────────────────────────

  goal(id: string): Goal | null {
    const r = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as Row | undefined;
    if (!r) return null;
    const goal = toGoal(r);
    return isTreeGoal(goal) ? { ...goal, stage: this.treeStage(goal) } : goal;
  }

  /**
   * The one place a tree goal's stage is read: learning (stored "teach") reads as the current milestone's step, worked
   * out from its row (drafting its branch, measuring, teaching; each step only moves forward), teach on the final
   * task, or paused (no milestone, a stuck one, or one already reached). Draft and done read as stored.
   */
  private treeStage(goal: Goal): Goal["stage"] {
    if (goal.stage !== "teach") return goal.stage;
    const id = goal.currentMilestoneId;
    if (!id) return "paused";
    if (id === goal.capstoneClaimId) return "teach";
    const row = this.db.prepare("SELECT expanded, measured_at, reached_at, stuck FROM goal_claims WHERE goal_id = ? AND claim_id = ?").get(goal.id, id) as Row | undefined;
    if (!row || row.reached_at != null || Number(row.stuck) === 1) return "paused";
    if (Number(row.expanded) !== 1) return "draft";
    return row.measured_at == null ? "measure" : "teach";
  }

  insertGoal(chatId: string, title: string): Goal {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare("INSERT INTO goals (id, chat_id, title, stage, created_at, updated_at) VALUES (?, ?, ?, 'draft', ?, ?)")
      .run(id, chatId, title, now, now);
    return this.goal(id)!;
  }

  setGoalMeasureFrom(id: string, at: string): void {
    this.db.prepare("UPDATE goals SET measure_from = ?, updated_at = ? WHERE id = ?").run(at, nowIso(), id);
  }

  setGoalNoDate(id: string, noDate: boolean): void {
    this.db.prepare("UPDATE goals SET no_date = ?, updated_at = ? WHERE id = ?").run(noDate ? 1 : 0, nowIso(), id);
  }

  /**
   * Before teaching, a goal redrafted with a new scope drops its draft: its claim rows, and the claims its own chat
   * created that nothing else uses (no other goal, no other source, no evidence from elsewhere). Reused claims stay.
   */
  clearGoalDraft(goalId: string, chatId: string): void {
    transaction(this.db, () => {
      const ids = this.goalClaims(goalId).map((r) => r.claimId);
      this.db.prepare("DELETE FROM goal_claims WHERE goal_id = ?").run(goalId);
      this.db.prepare("DELETE FROM goal_log WHERE goal_id = ?").run(goalId);
      // Only claims with nothing else riding on them: drafted by this chat alone, in no other goal, never imported,
      // not scheduled, not linked to anything outside this draft, and with no evidence but clicks and misses here.
      // Anything the learner showed they know (a right answer, "I know this") stays in their graph.
      const draft = new Set(ids);
      const own = this.db.prepare(
        `SELECT 1 FROM claims c WHERE c.id = ? AND c.origin IS NULL
           AND EXISTS (SELECT 1 FROM claim_sources s WHERE s.claim_id = c.id AND s.kind = 'chat' AND s.ref = ?)
           AND NOT EXISTS (SELECT 1 FROM claim_sources s WHERE s.claim_id = c.id AND NOT (s.kind = 'chat' AND s.ref = ?))
           AND NOT EXISTS (SELECT 1 FROM goal_claims g WHERE g.claim_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM schedule s WHERE s.claim_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM evidence e WHERE e.claim_id = c.id AND e.job_id IS NULL AND e.revoked_at IS NULL
                           AND NOT (e.goal_id = ? AND (e.type = 'checked_wrong' OR e.card_kind = 'measure')))`,
      );
      const links = this.db.prepare("SELECT premise_id AS p, claim_id AS c FROM edges WHERE premise_id = ? OR claim_id = ?");
      const edgesOf = (id: string) => links.all(id, id) as { p: string; c: string }[];
      // Kept: anything with value of its own, then everything a kept claim rests on (its premises stay with it).
      const kept = new Set(ids.filter((id) => !own.get(id, chatId, chatId, goalId) || edgesOf(id).some((e) => !draft.has(e.p) || !draft.has(e.c))));
      const stack = [...kept];
      while (stack.length > 0) {
        const id = stack.pop()!;
        for (const e of edgesOf(id)) {
          if (e.c !== id || !draft.has(e.p) || kept.has(e.p)) continue;
          kept.add(e.p);
          stack.push(e.p);
        }
      }
      const del = this.db.prepare("DELETE FROM claims WHERE id = ?");
      for (const id of ids) if (!kept.has(id)) del.run(id);
    });
  }

  updateGoal(
    id: string,
    patch: Partial<
      Pick<Goal, "stage" | "currentClaimId" | "startDate" | "endDate" | "title" | "outline" | "outlineRevision" | "checkDue" | "currentMilestoneId" | "capstoneClaimId" | "capstoneRubric" | "closedReason" | "closedAt">
    >,
  ): void {
    // A tree goal stores only draft, teach and done: its milestones' steps live on their rows.
    if (patch.stage && patch.stage !== "draft" && patch.stage !== "teach" && patch.stage !== "done") {
      const r = this.db.prepare("SELECT outline FROM goals WHERE id = ?").get(id) as Row | undefined;
      if (r?.outline != null && (JSON.parse(str(r.outline)) as GoalOutline).startedAt) throw new Error(`A tree goal can't be set to "${patch.stage}".`);
      if (patch.stage === "paused") throw new Error(`"paused" is never stored.`);
    }
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    const map: Record<string, string> = {
      stage: "stage",
      currentClaimId: "current_claim_id",
      startDate: "start_date",
      endDate: "end_date",
      title: "title",
      outline: "outline",
      // The column the areas design added for its revisions, reused: an outline's revision plays the same part.
      outlineRevision: "scope_revision",
      checkDue: "check_due",
      currentMilestoneId: "current_milestone_id",
      capstoneClaimId: "capstone_claim_id",
      capstoneRubric: "capstone_rubric",
      closedReason: "closed_reason",
      closedAt: "closed_at",
    };
    const json = new Set(["outline", "capstoneRubric"]);
    for (const [k, v] of Object.entries(patch)) {
      cols.push(`${map[k]} = ?`);
      vals.push(json.has(k) ? (v == null ? null : JSON.stringify(v)) : ((v as string | number | null) ?? null));
    }
    if (cols.length === 0) return;
    this.db.prepare(`UPDATE goals SET ${cols.join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, nowIso(), id);
  }

  goalClaims(goalId: string): GoalClaimRow[] {
    return (
      this.db.prepare("SELECT * FROM goal_claims WHERE goal_id = ? ORDER BY created_at, rowid").all(goalId) as Row[]
    ).map((r) => ({
      claimId: str(r.claim_id),
      role: str(r.role) as GoalClaimRole,
      proposedFor: strOrNull(r.proposed_for),
      depth: Number(r.depth),
      pending: r.job_id !== null,
      createdAt: str(r.created_at),
      area: strOrNull(r.area),
      canDo: strOrNull(r.can_do),
      branch: strOrNull(r.branch),
      owned: Number(r.owned ?? 0) === 1,
      milestoneOrder: r.milestone_order == null ? null : Number(r.milestone_order),
      expanded: Number(r.expanded ?? 0) === 1,
      measureFrom: strOrNull(r.measure_from),
      measuredAt: strOrNull(r.measured_at),
      reachedAt: strOrNull(r.reached_at),
      stuck: Number(r.stuck ?? 0) === 1,
      attemptFrom: strOrNull(r.attempt_from),
      checkPending: Number(r.check_pending ?? 0) === 1,
    }));
  }

  /** A milestone row's steps (and its skill). */
  setMilestone(goalId: string, claimId: string, patch: MilestonePatch): void {
    const map: Record<string, string> = {
      expanded: "expanded",
      measureFrom: "measure_from",
      measuredAt: "measured_at",
      reachedAt: "reached_at",
      stuck: "stuck",
      attemptFrom: "attempt_from",
      milestoneOrder: "milestone_order",
      canDo: "can_do",
      checkPending: "check_pending",
    };
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      cols.push(`${map[k]} = ?`);
      vals.push(typeof v === "boolean" ? (v ? 1 : 0) : ((v as string | number | null) ?? null));
    }
    if (cols.length === 0) return;
    this.db.prepare(`UPDATE goal_claims SET ${cols.join(", ")} WHERE goal_id = ? AND claim_id = ?`).run(...vals, goalId, claimId);
  }

  /** Which branch brought a claim into a tree goal, and whether that branch created it. Set once. */
  setBranch(goalId: string, claimId: string, branch: string, owned: boolean): void {
    this.db.prepare("UPDATE goal_claims SET branch = ?, owned = ? WHERE goal_id = ? AND claim_id = ? AND branch IS NULL").run(branch, owned ? 1 : 0, goalId, claimId);
  }

  addGoalClaim(goalId: string, claimId: string, role: GoalClaimRole, depth: number, jobId: string | null, proposedFor: string | null = null): boolean {
    const now = nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO goal_claims (goal_id, claim_id, role, proposed_for, depth, job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (goal_id, claim_id) DO NOTHING`,
      )
      .run(goalId, claimId, role, proposedFor, depth, jobId, now, now);
    return Number(res.changes) > 0;
  }

  /** `since`: only within the current attempt. */
  proposalsFor(goalId: string, claimId: string, since: string | null = null): number {
    return (
      this.db
        .prepare(`SELECT count(*) AS n FROM goal_claims WHERE goal_id = ? AND proposed_for = ?${since ? " AND created_at > ?" : ""}`)
        .get(goalId, claimId, ...(since ? [since] : [])) as { n: number }
    ).n;
  }

  /** `byLearner`: the learner's own choice (Set aside, Bring back), not a rule's. */
  logGoalChange(goalId: string, claimId: string, change: "added" | "parked" | "unparked", jobId: string | null, byLearner = false): void {
    const now = nowIso();
    this.db
      .prepare("INSERT INTO goal_log (id, goal_id, claim_id, change, job_id, by_learner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(newId(), goalId, claimId, change, jobId, byLearner ? 1 : 0, now, now);
  }

  /**
   * Claims whose latest set-aside or bring-back (committed) is a rule's set-aside after `since`: the learner's own
   * choice, before or after it, wins.
   */
  parkedSince(goalId: string, since: string | null): string[] {
    const rows = this.db
      .prepare("SELECT claim_id, change, by_learner, created_at FROM goal_log WHERE goal_id = ? AND change IN ('parked','unparked') AND job_id IS NULL ORDER BY created_at, id")
      .all(goalId) as Row[];
    const latest = new Map<string, Row>();
    for (const r of rows) latest.set(str(r.claim_id), r);
    return [...latest.values()].filter((r) => r.change === "parked" && Number(r.by_learner) === 0 && (!since || str(r.created_at) > since)).map((r) => str(r.claim_id));
  }

  /** `jobId`: undefined = all rows; null = committed only; string = committed plus that job's. `asOf`: as it stood then. */
  parkedSet(goalId: string, jobId?: string | null, asOf?: string): Set<string> {
    const [scope, args] = scopeSql("job_id", jobId);
    const when = asOf ? " AND created_at <= ?" : "";
    const rows = this.db
      .prepare(`SELECT claim_id, change FROM goal_log WHERE goal_id = ? AND change IN ('parked','unparked')${scope}${when} ORDER BY created_at, id`)
      .all(goalId, ...args, ...(asOf ? [asOf] : [])) as Row[];
    const parked = new Set<string>();
    for (const r of rows) {
      if (r.change === "parked") parked.add(str(r.claim_id));
      else parked.delete(str(r.claim_id));
    }
    return parked;
  }

  // ─── Jobs: pending writes ──────────────────────────────────────────────

  insertJob(chatId: string, kind: JobKind, promptVersions: Record<string, string>, input: unknown, status: JobStatus = "running"): string {
    const id = newId();
    const now = nowIso();
    this.db
      .prepare("INSERT INTO jobs (id, chat_id, kind, status, prompt_versions, input, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, chatId, kind, status, JSON.stringify(promptVersions), JSON.stringify(input), now, now);
    return id;
  }

  /** A queued job starts: its kind is settled now and the prompt versions it uses are recorded. */
  startJob(id: string, kind: JobKind, promptVersions: Record<string, string>): void {
    this.db
      .prepare("UPDATE jobs SET kind = ?, status = 'running', prompt_versions = ?, updated_at = ? WHERE id = ?")
      .run(kind, JSON.stringify(promptVersions), nowIso(), id);
  }

  queuedJobs(): { jobId: string; chatId: string; input: unknown }[] {
    return (this.db.prepare("SELECT id, chat_id, input FROM jobs WHERE status = 'queued' ORDER BY id").all() as Row[]).map((r) => ({
      jobId: str(r.id),
      chatId: str(r.chat_id),
      input: JSON.parse(str(r.input)) as unknown,
    }));
  }

  updateJob(id: string, patch: { status?: JobStatus; turns?: number; error?: string | null }): void {
    if (patch.status !== undefined) this.db.prepare("UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?").run(patch.status, nowIso(), id);
    if (patch.turns !== undefined) this.db.prepare("UPDATE jobs SET turns = ?, updated_at = ? WHERE id = ?").run(patch.turns, nowIso(), id);
    if (patch.error !== undefined) this.db.prepare("UPDATE jobs SET error = ?, updated_at = ? WHERE id = ?").run(patch.error, nowIso(), id);
  }

  /** Commit: one transaction applies a job's writes and marks it done. */
  commitJob(jobId: string, after?: () => void, check?: () => void): void {
    transaction(this.db, () => {
      check?.();
      // A job may only reference committed claims or its own (another job's pending claim could still be discarded).
      const foreign = this.db
        .prepare(
          `SELECT 1 FROM edges e JOIN claims c ON c.id IN (e.premise_id, e.claim_id)
           WHERE e.job_id = ? AND c.job_id IS NOT NULL AND c.job_id <> ? LIMIT 1`,
        )
        .get(jobId, jobId);
      const foreignGoal = this.db
        .prepare("SELECT 1 FROM goal_claims g JOIN claims c ON c.id = g.claim_id WHERE g.job_id = ? AND c.job_id IS NOT NULL AND c.job_id <> ? LIMIT 1")
        .get(jobId, jobId);
      if (foreign || foreignGoal) throw new Error("This step used an idea another chat hasn't saved yet. Retry it.");
      // Re-check loops among this job's edges against everything else.
      const pendingEdges = this.db.prepare("SELECT premise_id, claim_id FROM edges WHERE job_id = ?").all(jobId) as Row[];
      if (pendingEdges.length > 0) {
        // Against committed edges only: another job's pending edge may still be discarded.
        const others = this.db.prepare("SELECT premise_id, claim_id FROM edges WHERE job_id IS NULL").all() as Row[];
        const edges = others.map((r) => ({ premiseId: str(r.premise_id), claimId: str(r.claim_id) }));
        for (const e of pendingEdges) {
          if (wouldCreateCycle(edges, str(e.premise_id), str(e.claim_id))) {
            throw new LoopError(str(e.premise_id), str(e.claim_id));
          }
          edges.push({ premiseId: str(e.premise_id), claimId: str(e.claim_id) });
        }
      }
      // History tables take the commit time: that's when the learner sees the change, so a goal's replayed
      // history never gains rows in its past (ids are monotonic, so their order within the job is kept).
      const committedAt = nowIso();
      for (const t of PENDING_TABLES) {
        if (HISTORY_TABLES.has(t)) this.db.prepare(`UPDATE ${t} SET job_id = NULL, created_at = ?, updated_at = ? WHERE job_id = ?`).run(committedAt, committedAt, jobId);
        else this.db.prepare(`UPDATE ${t} SET job_id = NULL WHERE job_id = ?`).run(jobId);
      }
      this.updateJob(jobId, { status: "done" });
      after?.();
    });
  }

  /** Discard: a failed or cancelled job's pending writes disappear. */
  discardJob(jobId: string, status: JobStatus, error: string | null): void {
    transaction(this.db, () => {
      // Children first so foreign keys hold.
      for (const t of ["goal_log", "goal_claims", "evidence", "claim_sources", "edges", "claims"] as const) {
        this.db.prepare(`DELETE FROM ${t} WHERE job_id = ?`).run(jobId);
      }
      this.updateJob(jobId, { status, error });
    });
  }

  /** The messages a chat shows (and recaps): all of them but what superseded steps left behind. */
  visibleMessages(chatId: string): Message[] {
    const superseded = this.supersededMessageIds(chatId);
    return this.messages(chatId).filter((m) => !superseded.has(m.id));
  }

  /** A job's status, or null if it's gone (its chat deleted). */
  jobStatus(jobId: string): JobStatus | null {
    const row = this.db.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId) as { status: string } | undefined;
    return row ? (row.status as JobStatus) : null;
  }

  /**
   * Failed or stopped learning steps of a given kind (or all but side questions) are no longer offered for Retry: the
   * learner moved on, or the card settled. Marked "retired", not "not sent": side questions keep their Retry, and a
   * message that was answered on a retry stays in the recap.
   */
  retireFailedJobs(chatId: string, kind: JobKind | null = null, includeSideQuestions = false): void {
    this.db
      .prepare(
        `UPDATE jobs SET error = 'retired' WHERE chat_id = ? AND status IN ('failed', 'cancelled') AND coalesce(error, '') NOT IN ('not sent', 'superseded')
           ${includeSideQuestions ? "" : "AND kind <> 'chat'"} ${kind ? "AND kind = ?" : ""}`,
      )
      .run(...(kind ? [chatId, kind] : [chatId]));
  }

  /**
   * The input to retry, if any. A learning step (non-chat job) counts when its
   * latest run failed or was stopped. Otherwise, the newest failed side question
   * that a later run of the same message didn't answer.
   */
  unresolvedInput(chatId: string): unknown {
    // Jobs Stop dropped before they ran ("not sent") are never offered again.
    const latestStep = this.db
      .prepare(
        "SELECT status, input FROM jobs WHERE chat_id = ? AND kind <> 'chat' AND status NOT IN ('queued','running') AND coalesce(error, '') NOT IN ('not sent', 'retired', 'superseded') ORDER BY id DESC LIMIT 1",
      )
      .get(chatId) as Row | undefined;
    if (latestStep && (latestStep.status === "failed" || latestStep.status === "cancelled")) return JSON.parse(str(latestStep.input));
    const answered = new Set<string>();
    const chats = this.db
      .prepare(
        "SELECT status, input FROM jobs WHERE chat_id = ? AND kind = 'chat' AND status NOT IN ('queued','running') AND coalesce(error, '') NOT IN ('not sent', 'retired', 'superseded') ORDER BY id DESC LIMIT 50",
      )
      .all(chatId) as Row[];
    for (const j of chats) {
      const input = str(j.input);
      if (j.status === "done") answered.add(input);
      else if (!answered.has(input)) return JSON.parse(input);
    }
    return null;
  }

  /** Pending rows whose job no longer exists (e.g. its chat was deleted mid-run). */
  discardOrphanedPending(): void {
    transaction(this.db, () => {
      for (const t of ["goal_log", "goal_claims", "evidence", "claim_sources", "edges", "claims"] as const) {
        this.db.prepare(`DELETE FROM ${t} WHERE job_id IS NOT NULL AND job_id NOT IN (SELECT id FROM jobs WHERE status = 'running')`).run();
      }
    });
  }

  /** On startup: jobs left running by a crash are discarded; returns them so they can rerun once. */
  discardInterruptedJobs(): { jobId: string; chatId: string; input: unknown; retired: boolean }[] {
    const rows = this.db.prepare("SELECT id, chat_id, input, error FROM jobs WHERE status = 'running'").all() as Row[];
    // A step the learner already moved on from stays that way: no Retry for it after a restart.
    const movedOn = (r: Row) => r.error === "retired" || r.error === "superseded";
    for (const r of rows) this.discardJob(str(r.id), "failed", movedOn(r) ? "superseded" : "Lati quit while this was running.");
    return rows.map((r) => ({ jobId: str(r.id), chatId: str(r.chat_id), input: JSON.parse(str(r.input)) as unknown, retired: movedOn(r) }));
  }

  // ─── Chats & messages ──────────────────────────────────────────────────

  chat(id: string): Chat | null {
    const r = this.db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as Row | undefined;
    return r ? toChat(r) : null;
  }

  providerSession(chatId: string): string | null {
    const r = this.db.prepare("SELECT provider_session_id FROM chats WHERE id = ?").get(chatId) as Row | undefined;
    return r ? strOrNull(r.provider_session_id) : null;
  }

  setProviderSession(chatId: string, sessionId: string | null): void {
    this.db.prepare("UPDATE chats SET provider_session_id = ? WHERE id = ?").run(sessionId, chatId);
  }

  /** Every chat starts its next turn in a fresh session (with a recap): the provider changed, or signed out. */
  clearProviderSessions(): void {
    this.db.prepare("UPDATE chats SET provider_session_id = NULL").run();
  }

  insertChat(kind: ChatKind, title: string, focus: string[] | null = null): Chat {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare("INSERT INTO chats (id, kind, title, focus, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, kind, title, focus ? JSON.stringify(focus) : null, now, now);
    return this.chat(id)!;
  }

  /** The newest Practice chat on the same ideas (null: the whole graph) created since `since`, to carry on in. */
  practiceChatSince(since: string, focus: string[] | null): Chat | null {
    const r = focus
      ? (this.db
          .prepare("SELECT * FROM chats WHERE kind = 'practice' AND focus = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
          .get(JSON.stringify(focus), since) as Row | undefined)
      : (this.db
          .prepare("SELECT * FROM chats WHERE kind = 'practice' AND focus IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
          .get(since) as Row | undefined);
    return r ? toChat(r) : null;
  }

  /** Cards of one kind in a chat (after `since`, an ISO time, if given), including a job's pending ones. */
  countCards(chatId: string, kind: Card["kind"], since: string | null = null): number {
    return this.cards(chatId, kind, since).length;
  }

  /** Cards of one kind in a chat, oldest first (after `since`, if given), including a job's pending ones; none from superseded steps. */
  cards(chatId: string, kind: Card["kind"], since: string | null = null): Card[] {
    const out: Card[] = [];
    // A step the learner moved on from asked nothing that counts (a measuring budget, say), even if deleting it failed.
    const superseded = this.supersededMessageIds(chatId);
    for (const m of this.messages(chatId)) {
      if (superseded.has(m.id)) continue;
      if (since && m.createdAt <= since) continue;
      for (const p of m.parts) if (p.type === "card" && p.card.kind === kind) out.push(p.card);
    }
    return out;
  }

  /** When a finished goal was reached: its latest "Goal reached" notice. */
  goalReachedAt(chatId: string): string | null {
    const row = this.db
      .prepare("SELECT created_at FROM messages WHERE chat_id = ? AND role = 'system' AND parts LIKE '%Goal reached%' ORDER BY created_at DESC LIMIT 1")
      .get(chatId) as { created_at: string } | undefined;
    return row?.created_at ?? null;
  }


  setChatGoal(chatId: string, goalId: string): void {
    this.db.prepare("UPDATE chats SET goal_id = ? WHERE id = ?").run(goalId, chatId);
  }

  touchChat(chatId: string): void {
    this.db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run(nowIso(), chatId);
  }

  /** Does another goal chat go by this title? */
  goalChatTitled(title: string, exceptChatId: string): boolean {
    return this.db.prepare("SELECT 1 FROM chats WHERE kind = 'goal' AND title = ? AND id <> ? LIMIT 1").get(title, exceptChatId) !== undefined;
  }

  /** Renames the chat only; the goal keeps the learner's own words, which every job uses. */
  renameChat(chatId: string, title: string): void {
    this.db.prepare("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?").run(title, nowIso(), chatId);
  }

  // ─── Quick questions ("Ask") ──────────────────────────────────────────

  insertAside(chatId: string, cardId: string, role: AsideMessage["role"], text: string): AsideMessage {
    const message: AsideMessage = { id: newId(), role, text, createdAt: nowIso() };
    this.db.prepare("INSERT INTO asides (id, chat_id, card_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(message.id, chatId, cardId, role, text, message.createdAt);
    return message;
  }

  asides(chatId: string, cardId: string): AsideMessage[] {
    const rows = this.db.prepare("SELECT id, role, text, created_at FROM asides WHERE chat_id = ? AND card_id = ? ORDER BY id").all(chatId, cardId) as Row[];
    return rows.map((r) => ({ id: str(r.id), role: str(r.role) as AsideMessage["role"], text: str(r.text), createdAt: str(r.created_at) }));
  }

  deleteChat(chatId: string): void {
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM goals WHERE chat_id = ?").run(chatId);
      this.db.prepare("DELETE FROM chats WHERE id = ?").run(chatId);
    });
  }

  listChats(): ChatSummary[] {
    const rows = this.db
      .prepare(
        `SELECT chats.id, chats.kind, chats.title, chats.goal_id, chats.updated_at, goals.stage, goals.outline,
           EXISTS (SELECT 1 FROM jobs WHERE jobs.chat_id = chats.id AND jobs.status = 'running') AS running,
           EXISTS (SELECT 1 FROM messages WHERE messages.chat_id = chats.id AND messages.role = 'tutor'
                   AND messages.job_id IS NULL AND messages.created_at > COALESCE(chats.read_at, '')) AS unread
         FROM chats LEFT JOIN goals ON goals.id = chats.goal_id
         ORDER BY chats.updated_at DESC`,
      )
      .all() as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      kind: str(r.kind) as ChatKind,
      title: str(r.title),
      goalId: strOrNull(r.goal_id),
      // A tree goal reads as its step (a milestone's, or paused), as everywhere else, with its milestones reached.
      stage: r.goal_id != null && r.outline != null ? (this.goal(str(r.goal_id))?.stage ?? null) : (strOrNull(r.stage) as Stage | null),
      milestones: r.goal_id != null && r.outline != null ? this.milestoneCounts(str(r.goal_id)) : null,
      updatedAt: str(r.updated_at),
      running: Number(r.running) === 1,
      unread: Number(r.unread) === 1,
    }));
  }

  /** A started tree goal's kept milestones, and how many are reached. */
  private milestoneCounts(goalId: string): { reached: number; kept: number; states: ("reached" | "current" | "open")[] } | null {
    const goal = this.goal(goalId);
    if (!goal || !isTreeGoal(goal)) return null;
    const rows = new Map(this.goalClaims(goalId).map((r) => [r.claimId, r]));
    const kept = goal.outline!.milestones.filter((m) => !m.dropped && m.claimId && rows.has(m.claimId));
    const at = kept.findIndex((m) => m.claimId === goal.currentMilestoneId);
    const current = goal.stage === "paused" || goal.stage === "done" || at < 0 ? null : at;
    return {
      reached: kept.filter((m) => rows.get(m.claimId!)!.reachedAt).length,
      kept: kept.length,
      // Each kept milestone's own state, in order (so reaching a later one first fills its own segment).
      states: kept.map((m, i) => (rows.get(m.claimId!)!.reachedAt ? "reached" : i === current ? "current" : "open")),
    };
  }

  /** The user has seen everything in this chat so far. */
  markChatRead(chatId: string): void {
    this.db.prepare("UPDATE chats SET read_at = ? WHERE id = ?").run(nowIso(), chatId);
  }

  messages(chatId: string): Message[] {
    return (this.db.prepare("SELECT * FROM messages WHERE chat_id = ? ORDER BY id").all(chatId) as Row[]).map(toMessage);
  }

  insertMessage(chatId: string, role: Message["role"], parts: MessagePart[], jobId: string | null = null): Message {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare("INSERT INTO messages (id, chat_id, role, parts, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, chatId, role, JSON.stringify(parts), jobId, now, now);
    this.touchChat(chatId);
    return { id, chatId, role, parts, createdAt: now };
  }

  setMessageJob(messageId: string, jobId: string): void {
    this.db.prepare("UPDATE messages SET job_id = ? WHERE id = ?").run(jobId, messageId);
  }

  /**
   * Messages whose step didn't finish: still waiting or running, stopped, failed, never sent, or retired (a learner's
   * message, or what a stopped tutor turn had written). Messages with no step (the goal's first) aren't in it.
   */
  unsettledMessageIds(chatId: string): Set<string> {
    const rows = this.db.prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND j.status <> 'done'").all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  /** The learner's messages whose step ended without finishing: stopped (before or while it ran) or failed. */
  undoneUserMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'user' AND j.status IN ('cancelled', 'failed')")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  /** User messages whose job Stop dropped before it ran. */
  droppedMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'user' AND j.error = 'not sent'")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  /**
   * Tutor messages a step the learner moved on from (marked "superseded") left behind, when deleting them failed: never
   * shown, recapped, or open. "retired" alone (a failed step no longer offered for Retry) keeps what it wrote visible.
   */
  supersededMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'tutor' AND j.error = 'superseded'")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  deleteJobEvidence(jobId: string, claimId: string): void {
    this.db.prepare("DELETE FROM evidence WHERE job_id = ? AND claim_id = ?").run(jobId, claimId);
  }

  /**
   * Undo what this job decided about a claim the learner has since retired:
   * a park it logged, and any premise it proposed under the claim.
   */
  undoJobDecisions(jobId: string, claimId: string): string[] {
    this.db.prepare("DELETE FROM goal_log WHERE job_id = ? AND claim_id = ?").run(jobId, claimId);
    const premises = (
      this.db.prepare("SELECT claim_id FROM goal_claims WHERE job_id = ? AND proposed_for = ?").all(jobId, claimId) as Row[]
    ).map((r) => str(r.claim_id));
    for (const p of premises) {
      this.db.prepare("DELETE FROM goal_log WHERE job_id = ? AND claim_id = ?").run(jobId, p);
      this.db.prepare("DELETE FROM goal_claims WHERE job_id = ? AND claim_id = ?").run(jobId, p);
      this.db.prepare("DELETE FROM edges WHERE job_id = ? AND premise_id = ? AND claim_id = ?").run(jobId, p, claimId);
      // A premise claim this job created, and that nothing else now uses, goes too.
      const used = this.db
        .prepare("SELECT 1 FROM edges WHERE (premise_id = ? OR claim_id = ?) AND (job_id IS NULL OR job_id = ?) LIMIT 1")
        .get(p, p, jobId);
      if (!used) this.db.prepare("DELETE FROM claims WHERE id = ? AND job_id = ?").run(p, jobId);
    }
    return premises;
  }

  messagesForJob(chatId: string, jobId: string): Message[] {
    return (this.db.prepare("SELECT * FROM messages WHERE chat_id = ? AND job_id = ? ORDER BY id").all(chatId, jobId) as Row[]).map(toMessage);
  }

  deleteMessage(messageId: string): void {
    this.db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
  }

  updateMessageParts(messageId: string, parts: MessagePart[]): void {
    this.db.prepare("UPDATE messages SET parts = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(parts), nowIso(), messageId);
  }

  /** Finds a card by id within a chat. */
  findCard(chatId: string, cardId: string): { message: Message; card: Card } | null {
    for (const message of this.messages(chatId).toReversed()) {
      for (const part of message.parts) {
        if (part.type === "card" && part.card.id === cardId) return { message, card: part.card };
      }
    }
    return null;
  }

  updateCard(chatId: string, cardId: string, update: (card: Card) => Card): Card | null {
    const found = this.findCard(chatId, cardId);
    if (!found) return null;
    let next: Card | null = null;
    const parts = found.message.parts.map((p) => {
      if (p.type === "card" && p.card.id === cardId) {
        next = update(p.card);
        return { ...p, card: next };
      }
      return p;
    });
    this.updateMessageParts(found.message.id, parts);
    return next;
  }

  removeCard(chatId: string, cardId: string): void {
    const found = this.findCard(chatId, cardId);
    if (!found) return;
    const parts = found.message.parts.filter((p) => !(p.type === "card" && p.card.id === cardId));
    if (parts.length === 0) this.deleteMessage(found.message.id);
    else this.updateMessageParts(found.message.id, parts);
  }

  /** The newest card still waiting for the learner, if any. */
  openCard(chatId: string): Card | null {
    // A step the learner moved on from (superseded) leaves no open card, even if deleting it failed.
    const superseded = this.supersededMessageIds(chatId);
    for (const message of this.messages(chatId).toReversed()) {
      if (superseded.has(message.id)) continue;
      for (const part of message.parts.toReversed()) {
        if (part.type !== "card") continue;
        const c = part.card;
        if (c.answer === null) return c;
        if (c.kind === "problem" && c.verdict === null) return c;
        return null;
      }
    }
    return null;
  }

  // ─── Prompts & settings ────────────────────────────────────────────────

  promptOverride(id: string): { body: string; baseHash: string } | null {
    const r = this.db.prepare("SELECT body, base_hash FROM prompts WHERE id = ?").get(id) as Row | undefined;
    return r ? { body: str(r.body), baseHash: str(r.base_hash) } : null;
  }

  savePrompt(id: string, body: string, baseHash: string): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO prompts (id, body, base_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET body = excluded.body, base_hash = excluded.base_hash, updated_at = excluded.updated_at`,
      )
      .run(id, body, baseHash, now, now);
  }

  deletePrompt(id: string): void {
    this.db.prepare("DELETE FROM prompts WHERE id = ?").run(id);
  }

  settings(defaults: Settings): Settings {
    const rows = this.db.prepare("SELECT id, value FROM settings").all() as Row[];
    const out: Record<string, unknown> = { ...defaults };
    for (const r of rows) {
      try {
        out[str(r.id)] = JSON.parse(str(r.value));
      } catch {
        // ignore a corrupt value; the default stands
      }
    }
    return out as Settings;
  }

  saveSetting(id: string, value: unknown): void {
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO settings (id, value, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(id, JSON.stringify(value), now, now);
  }

  deleteSetting(id: string): void {
    this.db.prepare("DELETE FROM settings WHERE id = ?").run(id);
  }

  recordImport(source: string, path: string, stats: unknown): void {
    this.db.prepare("INSERT INTO imports (id, source, path, stats, created_at) VALUES (?, ?, ?, ?, ?)").run(newId(), source, path, JSON.stringify(stats), nowIso());
  }
}

/** Another running job is adding this same link; it may still be discarded. */
export class BusyEdgeError extends Error {
  constructor() {
    super("Another chat is linking these same ideas right now. Retry in a moment.");
  }
}

export class LoopError extends Error {
  constructor(
    readonly premiseId: string,
    readonly claimId: string,
  ) {
    // The premise already rests on the claim (directly or through others), so this link would close a circle.
    super(`Linking ${premiseId} → ${claimId} would create a loop: ${premiseId} already rests on ${claimId}. Leave this link out; keep both ideas.`);
  }
}
