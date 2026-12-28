import {
  CONFIDENT,
  ExplanationLength,
  QuestionFormat,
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
  type PracticeSummary,
  type MessagePart,
  type Stage,
  type Settings,
  type StudyPreferences,
} from "@lati/contracts";
import { Islands, isKnown, isSelfReported, normalizeStatement, wouldCreateCycle } from "@lati/learning-core";
import { FactStore } from "./fact-store.ts";
import { newId, nowIso, PENDING_TABLES, transaction, type Db } from "./db.ts";

const HISTORY_TABLES = new Set<string>(["evidence", "edges", "goal_claims", "goal_log"]);

// Children first, so foreign keys hold.
const PENDING_CHILDREN_FIRST = ["fact_links", "fact_set_items", "fact_sets", "facts", "goal_log", "goal_claims", "evidence", "claim_sources", "edges", "claims"] as const;

type Row = Record<string, unknown>;

const str = (v: unknown): string => v as string;
export const UNTITLED_SESSION = "LearnHarness session";
export const UNTITLED_NOTES = "Imported notes";
const UNTITLED_SESSIONS = new Set([UNTITLED_SESSION, UNTITLED_NOTES]);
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
    targetId: strOrNull(r.target_id),
    felt: (strOrNull(r.felt) as Evidence["felt"]) ?? null,
    optIn: strOrNull(r.opt_in),
    note: strOrNull(r.note),
    createdAt: str(r.created_at),
  };
}

function toEvidenceRow(r: Row): EvidenceRow {
  return { ...toEvidence(r), optIn: strOrNull(r.opt_in), revokedAt: strOrNull(r.revoked_at), jobId: strOrNull(r.job_id) };
}

function toGoal(r: Row): Goal {
  return {
    id: str(r.id),
    chatId: str(r.chat_id),
    title: str(r.title),
    stage: str(r.stage) as Stage,
    currentClaimId: strOrNull(r.current_claim_id),
    outline: r.outline == null ? null : (JSON.parse(str(r.outline)) as GoalOutline),
    outlineRevision: Number(r.outline_revision),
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

function toGoalClaim(r: Row): GoalClaimRow {
  return {
    claimId: str(r.claim_id),
    role: str(r.role) as GoalClaimRole,
    proposedFor: strOrNull(r.proposed_for),
    depth: Number(r.depth),
    pending: r.job_id !== null,
    createdAt: str(r.created_at),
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
    coveredAt: strOrNull(r.covered_at),
  };
}

function toEdge(r: Row): Edge {
  return { id: str(r.id), premiseId: str(r.premise_id), claimId: str(r.claim_id), createdAt: str(r.created_at) };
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

// Pending rows: undefined = all; null = committed only; a job id = committed plus that job's own.
function scopeSql(column: string, jobId: string | null | undefined): [string, string[]] {
  if (jobId === undefined) return ["", []];
  if (jobId === null) return [` AND ${column} IS NULL`, []];
  return [` AND (${column} IS NULL OR ${column} = ?)`, [jobId]];
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export function ftsQuery(text: string): string | null {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1)
    .slice(0, 12);
  if (words.length === 0) return null;
  return words.map((w) => `"${w}"*`).join(" OR ");
}

export type EvidenceRow = Evidence & { optIn: string | null; revokedAt: string | null; jobId: string | null };

export interface GoalClaimRow {
  claimId: string;
  role: GoalClaimRole;
  proposedFor: string | null;
  depth: number;
  pending: boolean;
  createdAt: string;
  branch: string | null;
  owned: boolean;
  milestoneOrder: number | null;
  expanded: boolean;
  measureFrom: string | null;
  measuredAt: string | null;
  reachedAt: string | null;
  stuck: boolean;
  attemptFrom: string | null;
  checkPending: boolean;
  coveredAt: string | null;
}

export const isStarted = (goal: Pick<Goal, "outline">): boolean => !!goal.outline?.startedAt;

export type MilestonePatch = Partial<Pick<GoalClaimRow, "expanded" | "measureFrom" | "measuredAt" | "reachedAt" | "stuck" | "attemptFrom" | "milestoneOrder" | "checkPending" | "coveredAt">>;

export type StoredStage = "draft" | "teach" | "done";

export class Repo {
  readonly facts: FactStore;

  constructor(readonly db: Db) {
    this.facts = new FactStore(db);
  }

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

  claimIdByNorm(norm: string, jobId: string): string | null {
    const r = this.db.prepare("SELECT id FROM claims WHERE norm = ? AND (job_id IS NULL OR job_id = ?) LIMIT 1").get(norm, jobId) as Row | undefined;
    return r ? str(r.id) : null;
  }

  committedTwinOfJobClaim(jobId: string): string | null {
    const r = this.db
      .prepare("SELECT d.name FROM claims c JOIN claims d ON d.norm = c.norm AND d.id <> c.id WHERE c.job_id = ? AND d.job_id IS NULL LIMIT 1")
      .get(jobId) as Row | undefined;
    return r ? str(r.name) : null;
  }

  /** Oldest first. */
  committedClaims(): { id: string; name: string }[] {
    return this.db.prepare("SELECT id, name FROM claims WHERE job_id IS NULL ORDER BY created_at").all() as { id: string; name: string }[];
  }

  claimCount(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM claims WHERE job_id IS NULL").get() as { n: number }).n;
  }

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

  allEdges(jobId?: string | null): Edge[] {
    const [where, args] = scopeSql("job_id", jobId);
    return (this.db.prepare(`SELECT * FROM edges WHERE 1=1${where}`).all(...args) as Row[]).map(toEdge);
  }

  edgesWithPending(): { id: string; premiseId: string; claimId: string; pending: boolean }[] {
    return (this.db.prepare("SELECT id, premise_id, claim_id, job_id FROM edges").all() as Row[]).map((r) => ({
      id: str(r.id),
      premiseId: str(r.premise_id),
      claimId: str(r.claim_id),
      pending: r.job_id !== null,
    }));
  }

  insertEdge(premiseId: string, claimId: string, jobId: string | null, origin: string | null = null, edges?: Edge[]): boolean {
    const existing = this.db
      .prepare("SELECT job_id FROM edges WHERE premise_id = ? AND claim_id = ?")
      .get(premiseId, claimId) as Row | undefined;
    if (existing && (existing.job_id === null || existing.job_id === jobId)) return false;
    // Another job's pending link may still be discarded, so it doesn't count as existing.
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

  insertEvidence(input: {
    claimId: string;
    type: EvidenceType;
    confidence: Confidence | null;
    chatId: string | null;
    goalId: string | null;
    cardKind?: string | null;
    targetId?: string | null;
    felt?: "easy" | "hard" | null;
    note: string | null;
    jobId: string | null;
  }): string {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO evidence (id, claim_id, type, confidence, chat_id, goal_id, card_kind, target_id, felt, note, job_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.claimId, input.type, input.confidence, input.chatId, input.goalId, input.cardKind ?? null, input.targetId ?? null, input.felt ?? null, input.note, input.jobId, now, now);
    return id;
  }

  revokeEvidence(id: string): boolean {
    const now = nowIso();
    const r = this.db.prepare("UPDATE evidence SET revoked_at = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL").run(now, now, id);
    return Number(r.changes) > 0;
  }

  evidenceStands(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM evidence WHERE id = ? AND revoked_at IS NULL").get(id);
  }

  evidenceRow(id: string): EvidenceRow | null {
    const r = this.db.prepare("SELECT * FROM evidence WHERE id = ?").get(id) as Row | undefined;
    return r ? toEvidenceRow(r) : null;
  }

  setEvidenceOptIn(id: string, value: string): void {
    this.db.prepare("UPDATE evidence SET opt_in = ?, updated_at = ? WHERE id = ?").run(value, nowIso(), id);
  }

  insertCardEvent(chatId: string, cardId: string, event: string, meta: Record<string, unknown> | null): void {
    this.db
      .prepare("INSERT INTO card_events (id, chat_id, card_id, event, meta, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(newId(), chatId, cardId, event, meta ? JSON.stringify(meta) : null, nowIso());
  }

  cardEvents(cardId: string): { event: string; meta: Record<string, unknown> | null; at: string }[] {
    return (this.db.prepare("SELECT event, meta, at FROM card_events WHERE card_id = ? ORDER BY at, id").all(cardId) as Row[]).map((r) => ({
      event: str(r.event),
      meta: r.meta == null ? null : (JSON.parse(str(r.meta)) as Record<string, unknown>),
      at: str(r.at),
    }));
  }

  countEligibleReturns(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM card_events WHERE event = 'returned' AND meta LIKE '%\"eligible\":true%'").get() as Row).n);
  }

  insertJobEvent(chatId: string, jobId: string, event: string): void {
    this.db.prepare("INSERT INTO job_events (id, chat_id, job_id, event, at) VALUES (?, ?, ?, ?, ?)").run(newId(), chatId, jobId, event, nowIso());
  }

  revokeSelfReports(claimId: string): void {
    const now = nowIso();
    this.db
      .prepare("UPDATE evidence SET revoked_at = ?, updated_at = ? WHERE claim_id = ? AND type = 'self_reported' AND revoked_at IS NULL")
      .run(now, now, claimId);
  }

  /** Every row behind these claims, undone taps included, oldest first. */
  evidenceLog(claimIds: readonly string[], jobId: string | null): Map<string, EvidenceRow[]> {
    const out = new Map<string, EvidenceRow[]>(claimIds.map((id) => [id, []]));
    const [scope, args] = scopeSql("job_id", jobId);
    for (let i = 0; i < claimIds.length; i += 500) {
      const chunk = claimIds.slice(i, i + 500);
      const rows = this.db.prepare(`SELECT * FROM evidence WHERE claim_id IN (${placeholders(chunk.length)})${scope} ORDER BY created_at, id`).all(...chunk, ...args) as Row[];
      for (const r of rows) out.get(str(r.claim_id))!.push(toEvidenceRow(r));
    }
    return out;
  }

  evidence(claimId: string, jobId?: string | null): Evidence[] {
    return this.evidenceFor([claimId], jobId).get(claimId) ?? [];
  }

  evidenceFor(claimIds: readonly string[], jobId?: string | null): Map<string, Evidence[]> {
    const out = new Map<string, Evidence[]>(claimIds.map((id) => [id, []]));
    if (claimIds.length === 0) return out;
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

  status(claimIds: readonly string[], goalId: string | null, jobId?: string): Map<string, ClaimStatus> {
    const known = this.knownSet(claimIds, jobId);
    const parked = goalId ? this.parkedSet(goalId, jobId) : new Set<string>();
    const pending = jobId === undefined ? this.pendingClaimIds() : new Set<string>();
    return new Map(
      claimIds.map((id) => [
        id,
        pending.has(id) ? "pending" : known.has(id) ? "known" : parked.has(id) ? "parked" : "unknown",
      ]),
    );
  }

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

  dueSet(now: string): Set<string> {
    return new Set(
      (this.db.prepare("SELECT claim_id FROM schedule WHERE due_at <= ?").all(now) as Row[]).map((r) => str(r.claim_id)),
    );
  }

  islands(): Islands {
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
    return new Islands(
      [
        ...goals.map((g) => ({ key: `g:${str(g.id)}`, name: str(g.title), kind: "goal" as const, createdAt: str(g.created_at) })),
        ...[...sessions].map(([key, v]) => ({ key, name: v.name, kind: "session" as const, createdAt: v.at })),
      ],
      [
        ...goalRows.map((r) => ({ claimId: str(r.claim_id), topicKey: `g:${str(r.goal_id)}`, at: str(r.created_at) })),
        ...sessionRows.map((r) => ({ claimId: str(r.claim_id), topicKey: sessionKey(r), at: str(r.created_at) })),
      ],
      this.allEdges(),
    );
  }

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

  unscheduleIfUnverified(claimId: string): void {
    const practiced = this.db.prepare("SELECT 1 FROM evidence WHERE claim_id = ? AND type IN ('recalled','missed') LIMIT 1").get(claimId);
    if (practiced || this.knownSet([claimId], null).has(claimId)) return;
    this.db.prepare("DELETE FROM schedule WHERE claim_id = ?").run(claimId);
  }

  scheduledClaims(limit: number): string[] {
    return (this.db.prepare("SELECT claim_id FROM schedule ORDER BY due_at LIMIT ?").all(limit) as Row[]).map((r) => str(r.claim_id));
  }

  private unpracticedCache: { key: number; ids: string[] } | null = null;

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
                         AND e.type IN ('taught', 'checked_correct', 'recalled', 'self_reported'))
           ORDER BY c.created_at, c.id`,
        )
        .all() as Row[];
      const known = this.knownSet(rows.filter((r) => r.graded).map((r) => str(r.id)), null);
      const ids = rows.filter((r) => !r.graded || known.has(str(r.id))).map((r) => str(r.id));
      this.unpracticedCache = { key, ids };
    }
    return this.unpracticedCache.ids.slice(0, limit);
  }

  practicableSet(): Set<string> {
    const scheduled = (this.db.prepare("SELECT claim_id FROM schedule").all() as Row[]).map((r) => str(r.claim_id));
    return new Set([...scheduled, ...this.unpracticedClaims()]);
  }

  /** Facts never asked that no lesson is about to ask: their milestone was put off or is over, and wasn't dropped. */
  freshFacts(): string[] {
    const open = new Map<string, boolean>();
    const offered = ({ goalId, claimId }: { goalId: string; claimId: string }) => {
      const key = `${goalId}:${claimId}`;
      if (!open.has(key)) {
        const goal = this.goal(goalId);
        open.set(key, !!goal && goal.closedReason !== "wrapped" && goal.currentMilestoneId !== claimId && !this.parkedSet(goalId, null).has(claimId));
      }
      return open.get(key)!;
    };
    const unseen = this.facts.unseen();
    if (unseen.length === 0) return [];
    const sets = this.facts.allSets();
    const inSet = new Set(sets.flatMap((s) => s.factIds));
    const wanted = new Set(sets.filter(offered).flatMap((s) => s.factIds));
    return unseen.filter((id) => wanted.has(id) || !inSet.has(id));
  }

  practiceSummary(now: string): PracticeSummary {
    const due = (this.db.prepare("SELECT count(*) AS n FROM schedule WHERE due_at <= ?").get(now) as { n: number }).n;
    const scheduled = (this.db.prepare("SELECT count(*) AS n FROM schedule").get() as { n: number }).n;
    const next = this.db.prepare("SELECT min(due_at) AS d FROM schedule WHERE due_at > ?").get(now) as { d: string | null };
    const fresh = this.unpracticedClaims().length;
    const upcoming = [next.d, this.facts.nextDue(now)].filter((d) => d !== null).toSorted();
    return {
      due,
      available: scheduled + fresh,
      fresh,
      nextDue: upcoming[0] ?? null,
      facts: { due: this.facts.due(now).length, fresh: this.freshFacts().length, total: this.facts.count() },
    };
  }

  goal(id: string): Goal | null {
    const r = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as Row | undefined;
    if (!r) return null;
    const goal = toGoal(r);
    return isStarted(goal) ? { ...goal, stage: this.treeStage(goal) } : goal;
  }

  // A started goal's stage is its current milestone's step, worked out from that row.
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

  updateGoal(
    id: string,
    patch: Partial<Pick<Goal, "currentClaimId" | "outline" | "outlineRevision" | "checkDue" | "currentMilestoneId" | "capstoneClaimId" | "capstoneRubric" | "closedReason" | "closedAt">> & { stage?: StoredStage },
  ): void {
    const cols: string[] = [];
    const vals: (string | number | null)[] = [];
    const map: Record<string, string> = {
      stage: "stage",
      currentClaimId: "current_claim_id",
      outline: "outline",
      outlineRevision: "outline_revision",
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
    return (this.db.prepare("SELECT * FROM goal_claims WHERE goal_id = ? ORDER BY created_at, rowid").all(goalId) as Row[]).map(toGoalClaim);
  }

  reachedAnywhere(claimId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM goal_claims WHERE claim_id = ? AND reached_at IS NOT NULL LIMIT 1").get(claimId);
  }

  goalClaim(goalId: string, claimId: string): GoalClaimRow | null {
    const r = this.db.prepare("SELECT * FROM goal_claims WHERE goal_id = ? AND claim_id = ?").get(goalId, claimId) as Row | undefined;
    return r ? toGoalClaim(r) : null;
  }

  /** Links between a goal's own ideas. */
  goalEdges(goalId: string, jobId: string | null): Edge[] {
    const [scope, args] = scopeSql("e.job_id", jobId);
    const rows = this.db
      .prepare(`SELECT e.* FROM edges e JOIN goal_claims p ON p.goal_id = ?1 AND p.claim_id = e.premise_id JOIN goal_claims c ON c.goal_id = ?1 AND c.claim_id = e.claim_id WHERE 1=1${scope.replace("?", "?2")} ORDER BY e.rowid`)
      .all(goalId, ...args) as Row[];
    return rows.map(toEdge);
  }

  setMilestone(goalId: string, claimId: string, patch: MilestonePatch): void {
    const map: Record<string, string> = {
      expanded: "expanded",
      measureFrom: "measure_from",
      measuredAt: "measured_at",
      reachedAt: "reached_at",
      stuck: "stuck",
      attemptFrom: "attempt_from",
      milestoneOrder: "milestone_order",
      checkPending: "check_pending",
      coveredAt: "covered_at",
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

  logGoalChange(goalId: string, claimId: string, change: "added" | "parked" | "unparked", jobId: string | null, byLearner = false): void {
    const now = nowIso();
    this.db
      .prepare("INSERT INTO goal_log (id, goal_id, claim_id, change, job_id, by_learner, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(newId(), goalId, claimId, change, jobId, byLearner ? 1 : 0, now, now);
  }

  parkedSince(goalId: string, since: string | null): string[] {
    const rows = this.db
      .prepare("SELECT claim_id, change, by_learner, created_at FROM goal_log WHERE goal_id = ? AND change IN ('parked','unparked') AND job_id IS NULL ORDER BY created_at, id")
      .all(goalId) as Row[];
    const latest = new Map<string, Row>();
    for (const r of rows) latest.set(str(r.claim_id), r);
    return [...latest.values()].filter((r) => r.change === "parked" && Number(r.by_learner) === 0 && (!since || str(r.created_at) > since)).map((r) => str(r.claim_id));
  }

  parkedSet(goalId: string, jobId?: string | null): Set<string> {
    const parked = new Set<string>();
    for (const p of this.parkLog(goalId, jobId)) if (p.parked) parked.add(p.claimId); else parked.delete(p.claimId);
    return parked;
  }

  parkLog(goalId: string, jobId?: string | null): { claimId: string; parked: boolean; at: string }[] {
    const [scope, args] = scopeSql("job_id", jobId);
    const rows = this.db.prepare(`SELECT claim_id, change, created_at FROM goal_log WHERE goal_id = ? AND change IN ('parked','unparked')${scope} ORDER BY created_at, id`).all(goalId, ...args) as Row[];
    return rows.map((r) => ({ claimId: str(r.claim_id), parked: r.change === "parked", at: str(r.created_at) }));
  }

  insertJob(chatId: string, kind: JobKind, promptVersions: Record<string, string>, input: unknown, status: JobStatus = "running"): string {
    const id = newId();
    const now = nowIso();
    this.db
      .prepare("INSERT INTO jobs (id, chat_id, kind, status, prompt_versions, input, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, chatId, kind, status, JSON.stringify(promptVersions), JSON.stringify(input), now, now);
    return id;
  }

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

  commitJob(jobId: string, after?: () => void, check?: () => void): void {
    transaction(this.db, () => {
      check?.();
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
      const pendingEdges = this.db.prepare("SELECT premise_id, claim_id FROM edges WHERE job_id = ?").all(jobId) as Row[];
      if (pendingEdges.length > 0) {
        // Committed only: another job's pending edge may still be discarded.
        const others = this.db.prepare("SELECT premise_id, claim_id FROM edges WHERE job_id IS NULL").all() as Row[];
        const edges = others.map((r) => ({ premiseId: str(r.premise_id), claimId: str(r.claim_id) }));
        for (const e of pendingEdges) {
          if (wouldCreateCycle(edges, str(e.premise_id), str(e.claim_id))) {
            throw new LoopError(str(e.premise_id), str(e.claim_id));
          }
          edges.push({ premiseId: str(e.premise_id), claimId: str(e.claim_id) });
        }
      }
      // History takes the commit time, so a replay never gains rows in its past.
      const committedAt = nowIso();
      for (const t of PENDING_TABLES) {
        if (HISTORY_TABLES.has(t)) this.db.prepare(`UPDATE ${t} SET job_id = NULL, created_at = ?, updated_at = ? WHERE job_id = ?`).run(committedAt, committedAt, jobId);
        else this.db.prepare(`UPDATE ${t} SET job_id = NULL WHERE job_id = ?`).run(jobId);
      }
      this.updateJob(jobId, { status: "done" });
      after?.();
    });
  }

  discardJob(jobId: string, status: JobStatus, error: string | null): void {
    transaction(this.db, () => {
      for (const t of PENDING_CHILDREN_FIRST) {
        this.db.prepare(`DELETE FROM ${t} WHERE job_id = ?`).run(jobId);
      }
      this.updateJob(jobId, { status, error });
    });
  }

  visibleMessages(chatId: string): Message[] {
    const superseded = this.supersededMessageIds(chatId);
    return this.messages(chatId).filter((m) => !superseded.has(m.id));
  }

  jobStatus(jobId: string): JobStatus | null {
    const row = this.db.prepare("SELECT status FROM jobs WHERE id = ?").get(jobId) as { status: string } | undefined;
    return row ? (row.status as JobStatus) : null;
  }

  // No longer offered for Retry. Side questions keep theirs.
  retireFailedJobs(chatId: string, kind: JobKind | null = null): void {
    this.db
      .prepare(
        `UPDATE jobs SET error = 'retired' WHERE chat_id = ? AND status IN ('failed', 'cancelled') AND coalesce(error, '') NOT IN ('not sent', 'superseded')
           AND kind <> 'chat' ${kind ? "AND kind = ?" : ""}`,
      )
      .run(...(kind ? [chatId, kind] : [chatId]));
  }

  unresolvedInput(chatId: string): unknown {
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

  discardOrphanedPending(): void {
    transaction(this.db, () => {
      for (const t of PENDING_CHILDREN_FIRST) {
        this.db.prepare(`DELETE FROM ${t} WHERE job_id IS NOT NULL AND job_id NOT IN (SELECT id FROM jobs WHERE status = 'running')`).run();
      }
    });
  }

  discardInterruptedJobs(): { jobId: string; chatId: string; input: unknown; retired: boolean }[] {
    const rows = this.db.prepare("SELECT id, chat_id, input, error FROM jobs WHERE status = 'running'").all() as Row[];
    const movedOn = (r: Row) => r.error === "retired" || r.error === "superseded";
    for (const r of rows) this.discardJob(str(r.id), "failed", movedOn(r) ? "superseded" : "Lati quit while this was running.");
    return rows.map((r) => ({ jobId: str(r.id), chatId: str(r.chat_id), input: JSON.parse(str(r.input)) as unknown, retired: movedOn(r) }));
  }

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

  clearProviderSessions(): void {
    this.db.prepare("UPDATE chats SET provider_session_id = NULL").run();
  }

  insertChat(kind: ChatKind, title: string, focus: string[] | null = null, factFocus: string[] | null = null): Chat {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare("INSERT INTO chats (id, kind, title, focus, fact_focus, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, kind, title, focus ? JSON.stringify(focus) : null, factFocus ? JSON.stringify(factFocus) : null, now, now);
    return this.chat(id)!;
  }

  practiceChatSince(since: string, focus: string[] | null, factFocus: string[] | null = null): Chat | null {
    const r = this.db
      .prepare("SELECT * FROM chats WHERE kind = 'practice' AND focus IS ? AND fact_focus IS ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
      .get(focus ? JSON.stringify(focus) : null, factFocus ? JSON.stringify(factFocus) : null, since) as Row | undefined;
    return r ? toChat(r) : null;
  }

  factFocus(chatId: string): string[] | null {
    const r = this.db.prepare("SELECT fact_focus FROM chats WHERE id = ?").get(chatId) as Row | undefined;
    return r?.fact_focus == null ? null : (JSON.parse(str(r.fact_focus)) as string[]);
  }

  countCards(chatId: string, kind: Card["kind"], since: string | null = null): number {
    return this.cards(chatId, kind, since).length;
  }

  cards(chatId: string, kind: Card["kind"], since: string | null = null): Card[] {
    const out: Card[] = [];
    const superseded = this.supersededMessageIds(chatId);
    for (const m of this.messages(chatId)) {
      if (superseded.has(m.id)) continue;
      if (since && m.createdAt <= since) continue;
      for (const p of m.parts) if (p.type === "card" && p.card.kind === kind) out.push(p.card);
    }
    return out;
  }

  setChatGoal(chatId: string, goalId: string): void {
    this.db.prepare("UPDATE chats SET goal_id = ? WHERE id = ?").run(goalId, chatId);
  }

  touchChat(chatId: string): void {
    this.db.prepare("UPDATE chats SET updated_at = ? WHERE id = ?").run(nowIso(), chatId);
  }

  goalChatTitled(title: string, exceptChatId: string): boolean {
    return this.db.prepare("SELECT 1 FROM chats WHERE kind = 'goal' AND title = ? AND id <> ? LIMIT 1").get(title, exceptChatId) !== undefined;
  }

  renameChat(chatId: string, title: string): void {
    this.db.prepare("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?").run(title, nowIso(), chatId);
  }

  insertAside(chatId: string, cardId: string, role: AsideMessage["role"], text: string): AsideMessage {
    const message: AsideMessage = { id: newId(), role, text, createdAt: nowIso() };
    this.db.prepare("INSERT INTO asides (id, chat_id, card_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(message.id, chatId, cardId, role, text, message.createdAt);
    return message;
  }

  asides(chatId: string, cardId: string): AsideMessage[] {
    const rows = this.db.prepare("SELECT id, role, text, created_at FROM asides WHERE chat_id = ? AND card_id = ? ORDER BY id").all(chatId, cardId) as Row[];
    return rows.map((r) => ({ id: str(r.id), role: str(r.role) as AsideMessage["role"], text: str(r.text), createdAt: str(r.created_at) }));
  }

  /** The visual drawn for an idea a message offered to show, once the learner asked for it. */
  lessonVisual(messageId: string, idea: string): string | null {
    const row = this.db.prepare("SELECT html FROM lesson_visuals WHERE message_id = ? AND idea = ?").get(messageId, idea) as Row | undefined;
    return row ? str(row.html) : null;
  }

  saveLessonVisual(messageId: string, idea: string, html: string): void {
    this.db.prepare("INSERT OR REPLACE INTO lesson_visuals (message_id, idea, html, created_at) VALUES (?, ?, ?, ?)").run(messageId, idea, html, nowIso());
  }

  deleteChat(chatId: string): void {
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM goals WHERE chat_id = ?").run(chatId);
      this.db.prepare("DELETE FROM chats WHERE id = ?").run(chatId);
    });
  }

  listChats(): Omit<ChatSummary, "stage" | "milestones">[] {
    const rows = this.db
      .prepare(
        `SELECT chats.id, chats.kind, chats.title, chats.goal_id, chats.updated_at,
           EXISTS (SELECT 1 FROM jobs WHERE jobs.chat_id = chats.id AND jobs.status = 'running') AS running,
           EXISTS (SELECT 1 FROM messages WHERE messages.chat_id = chats.id AND messages.role = 'tutor'
                   AND messages.job_id IS NULL AND messages.created_at > COALESCE(chats.read_at, '')) AS unread
         FROM chats
         ORDER BY chats.updated_at DESC`,
      )
      .all() as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      kind: str(r.kind) as ChatKind,
      title: str(r.title),
      goalId: strOrNull(r.goal_id),
      updatedAt: str(r.updated_at),
      running: Number(r.running) === 1,
      unread: Number(r.unread) === 1,
    }));
  }

  markChatRead(chatId: string): void {
    this.db.prepare("UPDATE chats SET read_at = ? WHERE id = ?").run(nowIso(), chatId);
  }

  firstSource(chatId: string): string | null {
    const row = this.db.prepare("SELECT json_extract(parts, '$[0].source') AS source FROM messages WHERE chat_id = ? AND role = 'user' ORDER BY id LIMIT 1").get(chatId) as Row | undefined;
    return typeof row?.source === "string" ? row.source : null;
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

  unsettledMessageIds(chatId: string): Set<string> {
    const rows = this.db.prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND j.status <> 'done'").all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  undoneUserMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'user' AND j.status IN ('cancelled', 'failed')")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  droppedMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'user' AND j.error = 'not sent'")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  // What a superseded step left behind when deleting it failed: never shown, recapped or open.
  supersededMessageIds(chatId: string): Set<string> {
    const rows = this.db
      .prepare("SELECT m.id FROM messages m JOIN jobs j ON j.id = m.job_id WHERE m.chat_id = ? AND m.role = 'tutor' AND j.error = 'superseded'")
      .all(chatId) as Row[];
    return new Set(rows.map((r) => str(r.id)));
  }

  deleteJobEvidence(jobId: string, claimId: string): void {
    this.db.prepare("DELETE FROM evidence WHERE job_id = ? AND claim_id = ?").run(jobId, claimId);
  }

  undoJobDecisions(jobId: string, claimId: string): string[] {
    this.db.prepare("DELETE FROM goal_log WHERE job_id = ? AND claim_id = ?").run(jobId, claimId);
    const premises = (
      this.db.prepare("SELECT claim_id FROM goal_claims WHERE job_id = ? AND proposed_for = ?").all(jobId, claimId) as Row[]
    ).map((r) => str(r.claim_id));
    for (const p of premises) {
      this.db.prepare("DELETE FROM goal_log WHERE job_id = ? AND claim_id = ?").run(jobId, p);
      this.db.prepare("DELETE FROM goal_claims WHERE job_id = ? AND claim_id = ?").run(jobId, p);
      this.db.prepare("DELETE FROM edges WHERE job_id = ? AND premise_id = ? AND claim_id = ?").run(jobId, p, claimId);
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

  openCard(chatId: string): Card | null {
    const superseded = this.supersededMessageIds(chatId);
    for (const message of this.messages(chatId).toReversed()) {
      if (superseded.has(message.id)) continue;
      for (const part of message.parts.toReversed()) {
        if (part.type !== "card") continue;
        const c = part.card;
        if (c.pausedForBackground) return null;
        if (c.answer === null) return c;
        if (c.kind === "problem" && c.verdict === null) return c;
        return null;
      }
    }
    return null;
  }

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

  savedSettings(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const r of this.db.prepare("SELECT id, value FROM settings").all() as Row[]) {
      try {
        out[str(r.id)] = JSON.parse(str(r.value));
      } catch {
        console.warn(`[lati] ignoring an unreadable setting: ${str(r.id)}`);
      }
    }
    return out;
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

  /** What new goals and practice sessions start with. */
  studyDefaults(): Pick<Settings, "defaultQuestionFormat" | "defaultExplanationLength"> {
    const saved = this.savedSettings();
    return {
      defaultQuestionFormat: QuestionFormat.safeParse(saved.defaultQuestionFormat).data ?? "mixed",
      defaultExplanationLength: ExplanationLength.safeParse(saved.defaultExplanationLength).data ?? "standard",
    };
  }

  studyPreferences(chatId: string): StudyPreferences {
    const row = this.db.prepare("SELECT target, question_format, explanation_length FROM study_sessions WHERE chat_id = ?").get(chatId) as Row | undefined;
    const target = typeof row?.target === "number" && row.target >= 1 && row.target <= 10 ? row.target : 3;
    const questionFormat = QuestionFormat.safeParse(row?.question_format).data ?? "mixed";
    const explanationLength = ExplanationLength.safeParse(row?.explanation_length).data ?? "standard";
    return { target, questionFormat, explanationLength };
  }

  saveStudyPreferences(chatId: string, patch: Partial<StudyPreferences>): StudyPreferences {
    const cur = this.studyPreferences(chatId);
    const next: StudyPreferences = {
      target: patch.target ?? cur.target,
      questionFormat: patch.questionFormat ?? cur.questionFormat,
      explanationLength: patch.explanationLength ?? cur.explanationLength,
    };
    this.db
      .prepare(
        `INSERT INTO study_sessions(chat_id, target, question_format, explanation_length) VALUES (?, ?, ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET
           target = excluded.target,
           question_format = excluded.question_format,
           explanation_length = excluded.explanation_length`,
      )
      .run(chatId, next.target, next.questionFormat, next.explanationLength);
    return next;
  }

  recordImport(source: string, path: string, stats: unknown): void {
    this.db.prepare("INSERT INTO imports (id, source, path, stats, created_at) VALUES (?, ?, ?, ?, ?)").run(newId(), source, path, JSON.stringify(stats), nowIso());
  }
}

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
    super(`Linking ${premiseId} → ${claimId} would create a loop: ${premiseId} already rests on ${claimId}. Leave this link out; keep both ideas.`);
  }
}
