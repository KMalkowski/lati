import { DatabaseSync } from "node:sqlite";
import { normalizeStatement } from "@lati/learning-core";
import { monotonicFactory } from "ulid";

export type Db = DatabaseSync;

export const autoTitle = (text: string): string => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

const ulidFactory = monotonicFactory();
export const newId = (): string => ulidFactory();
let lastNow = 0;
// Never repeats or goes back, so two writes can't share a stamp. Compare against these stamps only with this clock.
export const nowIso = (): string => {
  lastNow = Math.max(Date.now(), lastNow + 1);
  return new Date(lastNow).toISOString();
};

const SYNCED_TABLES = [
  "claims",
  "edges",
  "evidence",
  "claim_sources",
  "claim_edits",
  "goals",
  "goal_claims",
  "goal_log",
  "chats",
  "messages",
  "schedule",
  "prompts",
  "settings",
] as const;
const FACT_TABLES = ["facts", "fact_sets", "fact_set_items", "fact_links", "fact_attempts", "fact_schedule"] as const;

// 16: pre-cleanup schema; 17: Mac schema with study tables; 18: Linux pre-merge schema; 19: unified schema; 20: study preferences; 21: facts.
const SCHEMA_VERSION = 21;

const SCHEMA = `
  CREATE TABLE claims (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    statement TEXT NOT NULL,
    norm TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    origin TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX claims_origin ON claims(origin) WHERE origin IS NOT NULL;
  CREATE INDEX claims_norm ON claims(norm);

  CREATE VIRTUAL TABLE claims_fts USING fts5(name, statement, aliases, content='claims', content_rowid='rowid');
  CREATE TRIGGER claims_fts_ai AFTER INSERT ON claims BEGIN
    INSERT INTO claims_fts(rowid, name, statement, aliases) VALUES (new.rowid, new.name, new.statement, new.aliases);
  END;
  CREATE TRIGGER claims_fts_ad AFTER DELETE ON claims BEGIN
    INSERT INTO claims_fts(claims_fts, rowid, name, statement, aliases) VALUES ('delete', old.rowid, old.name, old.statement, old.aliases);
  END;
  CREATE TRIGGER claims_fts_au AFTER UPDATE ON claims BEGIN
    INSERT INTO claims_fts(claims_fts, rowid, name, statement, aliases) VALUES ('delete', old.rowid, old.name, old.statement, old.aliases);
    INSERT INTO claims_fts(rowid, name, statement, aliases) VALUES (new.rowid, new.name, new.statement, new.aliases);
  END;

  CREATE TABLE claim_edits (
    id TEXT PRIMARY KEY,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    old_name TEXT NOT NULL,
    old_statement TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE edges (
    id TEXT PRIMARY KEY,
    premise_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    origin TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (premise_id, claim_id),
    CHECK (premise_id <> claim_id)
  );
  CREATE INDEX edges_claim ON edges(claim_id);
  CREATE INDEX edges_premise ON edges(premise_id);

  CREATE TABLE claim_sources (
    id TEXT PRIMARY KEY,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    label TEXT NOT NULL,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (claim_id, kind, ref)
  );

  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('goal', 'practice', 'free')),
    title TEXT NOT NULL,
    goal_id TEXT,
    focus TEXT,
    fact_focus TEXT,
    provider_session_id TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'tutor', 'system')),
    parts TEXT NOT NULL,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX messages_chat ON messages(chat_id, id);

  CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    stage TEXT NOT NULL,
    current_claim_id TEXT,
    current_milestone_id TEXT,
    check_due TEXT,
    outline TEXT,
    outline_revision INTEGER NOT NULL DEFAULT 0,
    capstone_claim_id TEXT,
    capstone_rubric TEXT,
    closed_reason TEXT,
    closed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE goal_claims (
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('target', 'draft')),
    proposed_for TEXT,
    depth INTEGER NOT NULL DEFAULT 0,
    branch TEXT,
    owned INTEGER NOT NULL DEFAULT 0,
    milestone_order INTEGER,
    expanded INTEGER NOT NULL DEFAULT 0,
    measure_from TEXT,
    measured_at TEXT,
    reached_at TEXT,
    stuck INTEGER NOT NULL DEFAULT 0,
    attempt_from TEXT,
    check_pending INTEGER NOT NULL DEFAULT 0,
    covered_at TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, claim_id)
  );

  CREATE TABLE goal_log (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL,
    change TEXT NOT NULL CHECK (change IN ('added', 'parked', 'unparked')),
    by_learner INTEGER NOT NULL DEFAULT 0,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE evidence (
    id TEXT PRIMARY KEY,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    confidence TEXT,
    chat_id TEXT,
    goal_id TEXT,
    card_kind TEXT,
    target_id TEXT,
    felt TEXT,
    opt_in TEXT,
    note TEXT,
    revoked_at TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX evidence_claim ON evidence(claim_id, created_at);

  CREATE TABLE schedule (
    claim_id TEXT PRIMARY KEY REFERENCES claims(id) ON DELETE CASCADE,
    step INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    prompt_versions TEXT NOT NULL,
    input TEXT NOT NULL DEFAULT '{}',
    turns INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE prompts (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    base_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE settings (
    id TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE imports (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    path TEXT NOT NULL,
    stats TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE change_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    table_name TEXT NOT NULL,
    row_id TEXT NOT NULL,
    op TEXT NOT NULL,
    at TEXT NOT NULL
  );

  CREATE TABLE asides (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'helper', 'error')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX asides_card ON asides(card_id, id);

  CREATE TABLE card_events (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    event TEXT NOT NULL,
    meta TEXT,
    at TEXT NOT NULL
  );
  CREATE INDEX card_events_card ON card_events(card_id, at);

  CREATE TABLE job_events (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL,
    event TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX job_events_job ON job_events(job_id, at);
`;

const EXTRA_TABLES = `
  CREATE TABLE IF NOT EXISTS study_notes (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    saved INTEGER NOT NULL,
    note TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS study_sessions (
    chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
    target INTEGER NOT NULL DEFAULT 3,
    finished_at TEXT,
    question_format TEXT,
    explanation_length TEXT
  );

  CREATE TABLE IF NOT EXISTS paired_clients (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created INTEGER NOT NULL,
    digest TEXT UNIQUE NOT NULL
  );

  CREATE TABLE IF NOT EXISTS device_preferences (
    enabled INTEGER PRIMARY KEY CHECK (enabled = 1)
  );
`;

// Made on every open, outside the schema version: it holds only visuals that can be drawn again,
// and a build from before it existed can still open the same data.
const LESSON_VISUALS = `
  CREATE TABLE IF NOT EXISTS lesson_visuals (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    idea TEXT NOT NULL,
    html TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, idea)
  );
`;

const FACTS = `
  CREATE TABLE IF NOT EXISTS facts (
    id TEXT PRIMARY KEY,
    ask TEXT NOT NULL,
    ask_back TEXT,
    cue TEXT NOT NULL,
    answer TEXT NOT NULL,
    accept TEXT NOT NULL DEFAULT '[]',
    cue_accept TEXT NOT NULL DEFAULT '[]',
    lookalikes TEXT NOT NULL DEFAULT '[]',
    cue_lookalikes TEXT NOT NULL DEFAULT '[]',
    note TEXT,
    exact INTEGER NOT NULL DEFAULT 0,
    norm TEXT NOT NULL,
    pair_norm TEXT NOT NULL,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS facts_norm ON facts(norm);
  CREATE INDEX IF NOT EXISTS facts_pair_norm ON facts(pair_norm);

  CREATE TABLE IF NOT EXISTS fact_sets (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    source TEXT,
    both INTEGER NOT NULL DEFAULT 0,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fact_sets_goal ON fact_sets(goal_id, claim_id);

  CREATE TABLE IF NOT EXISTS fact_set_items (
    set_id TEXT NOT NULL REFERENCES fact_sets(id) ON DELETE CASCADE,
    fact_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (set_id, fact_id)
  );
  CREATE INDEX IF NOT EXISTS fact_set_items_fact ON fact_set_items(fact_id);

  CREATE TABLE IF NOT EXISTS fact_links (
    fact_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (fact_id, claim_id)
  );
  CREATE INDEX IF NOT EXISTS fact_links_claim ON fact_links(claim_id);

  CREATE TABLE IF NOT EXISTS fact_attempts (
    id TEXT PRIMARY KEY,
    fact_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('forward', 'back')),
    kind TEXT NOT NULL CHECK (kind IN ('first', 'again', 'used')),
    outcome TEXT NOT NULL CHECK (outcome IN ('recalled', 'missed', 'aided', 'shown')),
    form TEXT NOT NULL CHECK (form IN ('typed', 'choice')),
    response TEXT,
    disputed INTEGER NOT NULL DEFAULT 0,
    prev_step INTEGER,
    chat_id TEXT,
    goal_id TEXT,
    round_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS fact_attempts_fact ON fact_attempts(fact_id, created_at);

  CREATE TABLE IF NOT EXISTS fact_schedule (
    fact_id TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('forward', 'back')),
    step INTEGER NOT NULL,
    due_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (fact_id, direction)
  );
`;

const FROM_16 = `
  UPDATE goal_claims SET role = 'draft' WHERE role = 'remediation';
  UPDATE evidence SET type = 'checked_correct' WHERE type = 'explained_back';
  ALTER TABLE goals RENAME COLUMN scope_revision TO outline_revision;
  ALTER TABLE goals DROP COLUMN start_date;
  ALTER TABLE goals DROP COLUMN end_date;
  ALTER TABLE goals DROP COLUMN no_date;
  ALTER TABLE goals DROP COLUMN measure_from;
  ALTER TABLE goals DROP COLUMN scope;
  ALTER TABLE goals DROP COLUMN line_id;
  ALTER TABLE goal_claims DROP COLUMN area;
  ALTER TABLE goal_claims DROP COLUMN can_do;
  ALTER TABLE evidence DROP COLUMN written;
  ALTER TABLE evidence DROP COLUMN origin;
`;

function changeLogTriggers(table: string): string {
  const composite: Record<string, string> = {
    goal_claims: "NEW.goal_id || ':' || NEW.claim_id",
    schedule: "NEW.claim_id",
    fact_set_items: "NEW.set_id || ':' || NEW.fact_id",
    fact_links: "NEW.fact_id || ':' || NEW.claim_id",
    fact_schedule: "NEW.fact_id || ':' || NEW.direction",
  };
  const key = composite[table] ?? "NEW.id";
  const oldKey = key.replaceAll("NEW.", "OLD.");
  return `
  CREATE TRIGGER IF NOT EXISTS ${table}_log_i AFTER INSERT ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${key}, 'insert', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;
  CREATE TRIGGER IF NOT EXISTS ${table}_log_u AFTER UPDATE ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${key}, 'update', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;
  CREATE TRIGGER IF NOT EXISTS ${table}_log_d AFTER DELETE ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${oldKey}, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;`;
}

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    migrate(db);
    db.exec(LESSON_VISUALS);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function migrate(db: Db): void {
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version === SCHEMA_VERSION) return;
  if (version !== 0 && version !== 16 && version !== 17 && version !== 18 && version !== 19 && version !== 20) {
    throw new Error(`This database has schema version ${version}; this build of Lati opens versions 16–${SCHEMA_VERSION}.`);
  }
  transaction(db, () => {
    if (version === 0) {
      db.exec(SCHEMA);
      db.exec(EXTRA_TABLES);
      for (const t of SYNCED_TABLES) db.exec(changeLogTriggers(t));
    } else {
      // Both Mac and Linux builds used version 18 with different schemas: detect pre-cleanup layout by column.
      const cols = new Set((db.prepare("PRAGMA table_info(goals)").all() as { name: string }[]).map((c) => c.name));
      if (cols.has("scope_revision")) {
        migrateLegacyGoals(db);
        db.exec(FROM_16);
        renormalize(db);
      }
      db.exec(EXTRA_TABLES);
      for (const column of ["question_format", "explanation_length"]) addTextColumn(db, "study_sessions", column);
      addTextColumn(db, "goal_claims", "covered_at");
      addTextColumn(db, "chats", "fact_focus");
    }
    db.exec(FACTS);
    for (const t of FACT_TABLES) db.exec(changeLogTriggers(t));
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

function addTextColumn(db: Db, table: string, column: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
}

/** The key duplicates are found by, once its rules change. */
function renormalize(db: Db): void {
  const update = db.prepare("UPDATE claims SET norm = ? WHERE id = ?");
  for (const c of db.prepare("SELECT id, statement FROM claims").all() as { id: string; statement: string }[]) update.run(normalizeStatement(c.statement), c.id);
}

const slugify = (text: string, used: Set<string>): string => {
  const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 34) || "milestone";
  let key = base;
  for (let i = 2; used.has(key); i++) key = `${base.slice(0, 34)}-${i}`;
  used.add(key);
  return key;
};

const clamp = (text: string, max: number, fallback: string): string => {
  const trimmed = text.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2) return fallback;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
};

/** Converts pre-milestone goals (v16/v17) into milestone-based goals before legacy columns are dropped. */
function migrateLegacyGoals(db: Db): void {
  const legacy = db
    .prepare(
      `SELECT id, chat_id, title, stage, measure_from, scope_revision, closed_at, created_at, updated_at
       FROM goals WHERE stage <> 'draft' AND json_extract(outline, '$.startedAt') IS NULL`,
    )
    .all() as {
    id: string;
    chat_id: string;
    title: string;
    stage: string;
    measure_from: string | null;
    scope_revision: number;
    closed_at: string | null;
    created_at: string;
    updated_at: string;
  }[];
  for (const g of legacy) {
    const chat = db.prepare("SELECT title FROM chats WHERE id = ?").get(g.chat_id) as { title: string } | undefined;
    const rows = db
      .prepare(
        `SELECT gc.claim_id, gc.role, gc.can_do, c.name, c.statement
         FROM goal_claims gc JOIN claims c ON c.id = gc.claim_id
         WHERE gc.goal_id = ? ORDER BY gc.created_at, gc.rowid`,
      )
      .all(g.id) as { claim_id: string; role: string; can_do: string | null; name: string; statement: string }[];
    const targets = rows.filter((r) => r.role === "target");
    if (targets.length === 0) {
      db.prepare("DELETE FROM goals WHERE id = ?").run(g.id);
      continue;
    }
    const memberIds = new Set(rows.map((r) => r.claim_id));
    const targetIds = new Set(targets.map((t) => t.claim_id));
    const edges = (db.prepare("SELECT premise_id, claim_id FROM edges WHERE job_id IS NULL").all() as { premise_id: string; claim_id: string }[]).filter(
      (e) => memberIds.has(e.premise_id) && memberIds.has(e.claim_id),
    );
    const premiseOf = new Map<string, string[]>();
    for (const e of edges) {
      if (targetIds.has(e.premise_id)) continue;
      const list = premiseOf.get(e.claim_id);
      if (list) list.push(e.premise_id);
      else premiseOf.set(e.claim_id, [e.premise_id]);
    }
    const rowById = new Map(rows.map((r) => [r.claim_id, r]));
    const keys = new Set<string>();
    const names = new Set<string>();
    const targetKey = new Map<string, string>();
    const uniqueName = (raw: string, i: number) => {
      const base = clamp(raw, 55, `Milestone ${i + 1}`);
      let name = base;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base.slice(0, 50)} (${n})`;
      names.add(name.toLowerCase());
      return name;
    };
    const branchOf = new Map<string, string>();
    for (const t of targets) {
      targetKey.set(t.claim_id, slugify(t.name, keys));
      branchOf.set(t.claim_id, t.claim_id);
    }
    // Walk backward from each target in order to assign every non-target claim to its first owning branch.
    const reachedFrom = new Map<string, string[]>();
    for (const t of targets) {
      const seen = new Set<string>([t.claim_id]);
      const stack = [t.claim_id];
      const ownPremises: string[] = [];
      while (stack.length > 0) {
        const id = stack.pop()!;
        for (const p of premiseOf.get(id) ?? []) {
          if (seen.has(p)) continue;
          seen.add(p);
          stack.push(p);
          ownPremises.push(p);
          if (!branchOf.has(p)) branchOf.set(p, t.claim_id);
        }
      }
      reachedFrom.set(t.claim_id, ownPremises);
    }
    for (const r of rows) if (!branchOf.has(r.claim_id)) branchOf.set(r.claim_id, targets[0]!.claim_id);

    // Acyclic target-to-target order links.
    const afterMap = new Map<string, string[]>(targets.map((t) => [targetKey.get(t.claim_id)!, []]));
    const reachesKey = (from: string, want: string): boolean => {
      const seen = new Set<string>([from]);
      const stack = [from];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (cur === want) return true;
        for (const nxt of afterMap.get(cur) ?? []) {
          if (!seen.has(nxt)) {
            seen.add(nxt);
            stack.push(nxt);
          }
        }
      }
      return false;
    };
    for (const e of edges) {
      if (!targetIds.has(e.premise_id) || !targetIds.has(e.claim_id)) continue;
      const before = targetKey.get(e.premise_id)!;
      const after = targetKey.get(e.claim_id)!;
      const list = afterMap.get(after)!;
      if (before !== after && !list.includes(before) && !reachesKey(before, after)) list.push(before);
    }

    const milestones = targets.map((t, i) => {
      const key = targetKey.get(t.claim_id)!;
      const name = uniqueName(t.name, i);
      const canDo = clamp(t.can_do ?? t.statement, 200, name);
      const preview: string[] = [];
      for (const pid of reachedFrom.get(t.claim_id) ?? []) {
        const label = clamp(rowById.get(pid)!.name, 120, "");
        if (label.length >= 2 && !preview.includes(label)) preview.push(label);
        if (preview.length === 3) break;
      }
      const fallbacks = [clamp(`Core ideas behind ${name}`, 120, "Core ideas"), clamp(`Apply ${name} in practice`, 120, "Apply in practice")];
      for (const fb of fallbacks) {
        if (preview.length >= 2) break;
        if (!preview.includes(fb)) preview.push(fb);
      }
      return { key, name, statement: t.statement, canDo, preview, after: afterMap.get(key)!, claimId: t.claim_id };
    });

    const isDone = g.stage === "done";
    const passStmt = db.prepare(
      `SELECT created_at FROM evidence
       WHERE claim_id = ? AND goal_id = ? AND revoked_at IS NULL
         AND type IN ('checked_correct', 'explained_back', 'recalled')
         AND (confidence IS NULL OR CAST(confidence AS INTEGER) >= 3)
         AND (card_kind IN ('check', 'probe') OR card_kind IS NULL)
       ORDER BY created_at DESC LIMIT 1`,
    );
    const otherGoalStmt = db.prepare("SELECT 1 FROM goal_claims WHERE claim_id = ? AND goal_id <> ? LIMIT 1");
    const updateGc = db.prepare(
      `UPDATE goal_claims SET branch = ?, owned = ?, milestone_order = ?, expanded = ?,
         measure_from = ?, measured_at = ?, reached_at = ?, stuck = 0, attempt_from = ?, check_pending = 0
       WHERE goal_id = ? AND claim_id = ?`,
    );
    let allReached = true;
    for (const [order, t] of targets.entries()) {
      const pass = passStmt.get(t.claim_id, g.id) as { created_at: string } | undefined;
      const reachedAt = isDone ? (pass?.created_at ?? g.closed_at ?? g.updated_at) : (pass?.created_at ?? null);
      if (!reachedAt) allReached = false;
      const owned = otherGoalStmt.get(t.claim_id, g.id) ? 0 : 1;
      updateGc.run(
        t.claim_id,
        owned,
        order,
        1,
        isDone ? (g.measure_from ?? g.created_at) : null,
        isDone ? g.updated_at : null,
        reachedAt,
        isDone ? g.created_at : null,
        g.id,
        t.claim_id,
      );
    }
    for (const r of rows) {
      if (targetIds.has(r.claim_id)) continue;
      const owned = otherGoalStmt.get(r.claim_id, g.id) ? 0 : 1;
      updateGc.run(branchOf.get(r.claim_id)!, owned, null, 0, null, null, null, null, g.id, r.claim_id);
    }
    db.prepare(
      `UPDATE evidence SET target_id = (SELECT branch FROM goal_claims WHERE goal_id = evidence.goal_id AND claim_id = evidence.claim_id)
       WHERE goal_id = ? AND target_id IS NULL`,
    ).run(g.id);

    const rev = Math.max(g.scope_revision || 0, 1);
    const outline = {
      subject: clamp(chat?.title ?? g.title, 48, "Goal"),
      capstone: null,
      milestones,
      brief: g.title,
      startedAt: g.created_at,
      startedRevision: rev,
    };
    const closed = isDone || allReached;
    db.prepare(
      `UPDATE goals SET stage = ?, outline = ?, scope_revision = ?, current_milestone_id = NULL, current_claim_id = NULL,
         check_due = NULL, capstone_claim_id = NULL, capstone_rubric = NULL, closed_reason = ?, closed_at = ?
       WHERE id = ?`,
    ).run(closed ? "done" : "teach", JSON.stringify(outline), rev, closed ? "reached" : null, closed ? (g.closed_at ?? g.updated_at) : null, g.id);
  }
}

const open = new WeakSet<Db>();
// Nested calls join the outer transaction.
export function transaction<T>(db: Db, fn: () => T): T {
  if (open.has(db)) return fn();
  db.exec("BEGIN IMMEDIATE");
  open.add(db);
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    open.delete(db);
  }
}

// Rows a job writes stay pending (job_id set) until it commits.
export const PENDING_TABLES = ["claims", "edges", "claim_sources", "evidence", "goal_claims", "goal_log", "facts", "fact_sets", "fact_set_items", "fact_links"] as const;
