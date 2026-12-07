import { DatabaseSync } from "node:sqlite";
import { normalizeStatement } from "@lati/learning-core";
import { monotonicFactory } from "ulid";

/**
 * Local SQLite (node:sqlite, built into Electron's Node — no native modules).
 * Sync-ready: every row has a ULID and updated_at, and an append-only
 * change_log (filled by triggers) records every write.
 */

export type Db = DatabaseSync;

/** A goal chat's first title: the learner's first message, cut to fit. Lati renames a chat only while it still has it. */
export const autoTitle = (text: string): string => (text.length > 80 ? `${text.slice(0, 77)}…` : text);

const ulidFactory = monotonicFactory();
export const newId = (): string => ulidFactory();
let lastNow = 0;
/**
 * Now, as an ISO time that never repeats or goes back: a skip or rescope can't share a millisecond with a click. A
 * burst of writes can run it a few milliseconds ahead of the wall clock; it catches up as soon as writes pause. Code
 * that compares against these stamps should take "now" from here too.
 */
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

type Migration = string | ((db: Db) => void);

function rebuildNorms(db: Db): void {
  const update = db.prepare("UPDATE claims SET norm = ? WHERE id = ?");
  for (const row of db.prepare("SELECT id, statement FROM claims").all() as { id: string; statement: string }[]) {
    update.run(normalizeStatement(row.statement), row.id);
  }
}

const MIGRATIONS: Migration[] = [
  `
  CREATE TABLE claims (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    statement TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    origin TEXT,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX claims_origin ON claims(origin) WHERE origin IS NOT NULL;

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
    provider_session_id TEXT,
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
    start_date TEXT,
    end_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE goal_claims (
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('target', 'draft', 'remediation')),
    proposed_for TEXT,
    depth INTEGER NOT NULL DEFAULT 0,
    job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, claim_id)
  );

  -- Plan changes per goal, for the burndown chart (added by remediation, parked, un-parked).
  CREATE TABLE goal_log (
    id TEXT PRIMARY KEY,
    goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
    claim_id TEXT NOT NULL,
    change TEXT NOT NULL CHECK (change IN ('added', 'parked', 'unparked')),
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
    note TEXT,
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
  `,
  // 2: exact-duplicate key, so duplicate checks don't depend on search ranking.
  (db) => {
    db.exec("ALTER TABLE claims ADD COLUMN norm TEXT");
    const update = db.prepare("UPDATE claims SET norm = ? WHERE id = ?");
    for (const row of db.prepare("SELECT id, statement FROM claims").all() as { id: string; statement: string }[]) {
      update.run(normalizeStatement(row.statement), row.id);
    }
    db.exec("CREATE INDEX claims_norm ON claims(norm)");
  },
  // 3 and 4: the duplicate key keeps meaning-bearing symbols and grouping (x < 0 vs x > 0, f(a + b) vs f(a) + b).
  (db) => rebuildNorms(db),
  (db) => rebuildNorms(db),
  // 5: primes and apostrophes inside words stay in the key (f'(x) vs f(x)).
  (db) => rebuildNorms(db),
  // 6: quoted phrases lose their quotes as a pair.
  (db) => rebuildNorms(db),
  // 7: when each chat was last read, for the sidebar's unread dot. Existing chats start out read.
  `ALTER TABLE chats ADD COLUMN read_at TEXT;
   UPDATE chats SET read_at = updated_at;`,
  // 8: undoing "I know this" revokes the tap instead of deleting it, so a goal's burndown keeps its history.
  `ALTER TABLE evidence ADD COLUMN revoked_at TEXT;`,
  // 9: confidence is a 1–5 scale (1 unsure … 5 sure): guessing → 1, unsure → 3, sure → 5.
  (db) => {
    const scale: Record<string, number> = { guessing: 1, unsure: 3, sure: 5 };
    db.exec(`UPDATE evidence SET confidence = CASE confidence WHEN 'guessing' THEN 1 WHEN 'unsure' THEN 3 WHEN 'sure' THEN 5 ELSE confidence END
             WHERE confidence IN ('guessing', 'unsure', 'sure')`);
    const update = db.prepare("UPDATE messages SET parts = ? WHERE id = ?");
    const rows = db.prepare("SELECT id, parts FROM messages WHERE parts LIKE '%\"confidence\":\"%'").all() as { id: string; parts: string }[];
    for (const row of rows) {
      const parts = JSON.parse(row.parts) as { type: string; card?: { answer?: { confidence?: unknown } | null } }[];
      for (const p of parts) {
        const a = p.type === "card" ? p.card?.answer : null;
        if (a && typeof a.confidence === "string") a.confidence = scale[a.confidence] ?? null;
      }
      update.run(JSON.stringify(parts), row.id);
    }
  },
  // 10: a practice session can be limited to some ideas (a topic, an idea, a goal); a goal can be set up with no date.
  (db) => {
    const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    if (!has("chats", "focus")) db.exec("ALTER TABLE chats ADD COLUMN focus TEXT");
    if (!has("goals", "no_date")) db.exec("ALTER TABLE goals ADD COLUMN no_date INTEGER NOT NULL DEFAULT 0");
    // Where the question budget starts counting: reset when the scope changes.
    if (!has("goals", "measure_from")) db.exec("ALTER TABLE goals ADD COLUMN measure_from TEXT");
  },
  // 11: whether an answer was written in the learner's own words (an open goal's target is reached only that way, or
  // by "I know this"), read back for earlier answers from the cards they graded.
  (db) => {
    const has = (db.prepare("PRAGMA table_info(evidence)").all() as { name: string }[]).some((c) => c.name === "written");
    if (!has) db.exec("ALTER TABLE evidence ADD COLUMN written INTEGER");
    // Read each graded answer off the card it graded: a click is a pick; a check or problem is written unless its
    // card had choices. The k-th graded card on a claim (of a kind, in a chat) goes with the k-th answer recorded for
    // it; times can't pair them, since a job's evidence takes its commit time, after a recheck it asked. Where the
    // counts disagree, the rows stay null (not vouched for as written).
    db.exec("UPDATE evidence SET written = 0 WHERE written IS NULL AND card_kind = 'measure'");
    const rows = db
      .prepare("SELECT id, claim_id, chat_id, card_kind FROM evidence WHERE written IS NULL AND card_kind IN ('check', 'problem') AND chat_id IS NOT NULL AND job_id IS NULL ORDER BY created_at, id")
      .all() as { id: string; claim_id: string; chat_id: string; card_kind: string }[];
    const groups = new Map<string, string[]>();
    for (const r of rows) {
      const key = `${r.chat_id} ${r.card_kind} ${r.claim_id}`;
      groups.set(key, [...(groups.get(key) ?? []), r.id]);
    }
    const graded = new Map<string, boolean[]>();
    const chats = new Set(rows.map((r) => r.chat_id));
    const messages = db.prepare("SELECT parts FROM messages WHERE chat_id = ? ORDER BY created_at, id");
    for (const chatId of chats) {
      for (const m of messages.all(chatId) as { parts: string }[]) {
        for (const p of JSON.parse(m.parts) as { type: string; card?: { kind: string; claimIds: string[]; choices: unknown; verdict: unknown } }[]) {
          if (p.type !== "card" || !p.card || p.card.verdict == null) continue;
          for (const claimId of p.card.claimIds) {
            const key = `${chatId} ${p.card.kind} ${claimId}`;
            graded.set(key, [...(graded.get(key) ?? []), Array.isArray(p.card.choices) && p.card.choices.length > 0]);
          }
        }
      }
    }
    const set = db.prepare("UPDATE evidence SET written = ? WHERE id = ?");
    for (const [key, ids] of groups) {
      const cards = graded.get(key) ?? [];
      if (cards.length !== ids.length) continue;
      ids.forEach((id, k) => set.run(cards[k] ? 0 : 1, id));
    }
  },
  // 12: a goal's subject written down as areas (the learner picks the slice), the line of goals it belongs to, and the
  // target whose check is due in its own step. Target rows carry their area and the skill they promise.
  (db) => {
    const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    if (!has("goals", "scope")) db.exec("ALTER TABLE goals ADD COLUMN scope TEXT");
    if (!has("goals", "scope_revision")) db.exec("ALTER TABLE goals ADD COLUMN scope_revision INTEGER NOT NULL DEFAULT 0");
    if (!has("goals", "line_id")) db.exec("ALTER TABLE goals ADD COLUMN line_id TEXT");
    if (!has("goals", "check_due")) db.exec("ALTER TABLE goals ADD COLUMN check_due TEXT");
    if (!has("goal_claims", "area")) db.exec("ALTER TABLE goal_claims ADD COLUMN area TEXT");
    if (!has("goal_claims", "can_do")) db.exec("ALTER TABLE goal_claims ADD COLUMN can_do TEXT");
  },
  // 13: tree goals. The goal keeps its outline (milestone order lives there, never in edges), the milestone being learned,
  // the final task's claim and criteria, and how it closed. A goal row records the branch that first brought the claim
  // in (and whether that branch created it); a milestone's row records its steps, each set once, moving forward.
  (db) => {
    const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    const add = (table: string, column: string, type: string) => {
      if (!has(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    add("goals", "outline", "TEXT");
    add("goals", "current_milestone_id", "TEXT");
    add("goals", "capstone_claim_id", "TEXT");
    add("goals", "capstone_rubric", "TEXT");
    add("goals", "closed_reason", "TEXT");
    add("goals", "closed_at", "TEXT");
    add("goal_claims", "branch", "TEXT");
    add("goal_claims", "owned", "INTEGER NOT NULL DEFAULT 0");
    add("goal_claims", "milestone_order", "INTEGER");
    add("goal_claims", "expanded", "INTEGER NOT NULL DEFAULT 0");
    add("goal_claims", "measure_from", "TEXT");
    add("goal_claims", "measured_at", "TEXT");
    add("goal_claims", "reached_at", "TEXT");
    add("goal_claims", "stuck", "INTEGER NOT NULL DEFAULT 0");
    add("goal_claims", "attempt_from", "TEXT");
    // A milestone left with its check still due (the learner switched away after its lesson): asked when it resumes.
    add("goal_claims", "check_pending", "INTEGER NOT NULL DEFAULT 0");
    // A click's milestone: "Where you are" in one milestone never places ideas for another.
    add("evidence", "target_id", "TEXT");
    // Who set an idea aside: the learner's own choice stays when a stuck milestone is tried again.
    add("goal_log", "by_learner", "INTEGER NOT NULL DEFAULT 0");
  },
  // 14: quick questions about a card ("Ask"): their own small chat, answered by the quick model. Never part of the
  // tutor's conversation; the questions travel with the card's answer.
  `
  CREATE TABLE IF NOT EXISTS asides (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'helper', 'error')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS asides_card ON asides(card_id, id);
  `,
  // 15: pace and instruments. An answer's "too easy"/"too hard" mark rides on its evidence row; a "too easy" check's
  // test-out outcome (the probe's card id, or 'lapsed') is settled in the same commit as the grade; "I know this already"
  // taps are told apart from the Plan's (`origin = 'card'`), so they never reach another goal's target. Card and job
  // events are instruments only: local, never synced, never read to decide a step (the resume cue reads card events).
  (db) => {
    const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
    if (!has("evidence", "felt")) db.exec("ALTER TABLE evidence ADD COLUMN felt TEXT");
    if (!has("evidence", "opt_in")) db.exec("ALTER TABLE evidence ADD COLUMN opt_in TEXT");
    if (!has("evidence", "origin")) db.exec("ALTER TABLE evidence ADD COLUMN origin TEXT");
    db.exec(`
    CREATE TABLE IF NOT EXISTS card_events (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      card_id TEXT NOT NULL,
      event TEXT NOT NULL,
      meta TEXT,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS card_events_card ON card_events(card_id, at);
    CREATE TABLE IF NOT EXISTS job_events (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      event TEXT NOT NULL,
      at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS job_events_job ON job_events(job_id, at);
    `);
  },
  // 16: a tree goal is named by its outline's subject. Chats still titled with the cut-off first message take it
  // (updated_at stays, so the sidebar order doesn't move); a title the learner set is kept, and so is the old title
  // when another goal already goes by that subject.
  (db) => {
    const rows = db.prepare("SELECT g.title AS goal_title, g.outline, c.id AS chat_id, c.title AS chat_title FROM goals g JOIN chats c ON c.id = g.chat_id WHERE g.outline IS NOT NULL ORDER BY c.id").all() as {
      goal_title: string;
      outline: string;
      chat_id: string;
      chat_title: string;
    }[];
    const rename = db.prepare("UPDATE chats SET title = ? WHERE id = ?");
    // As at commit: a subject another goal already goes by stays off.
    const taken = db.prepare("SELECT 1 FROM chats WHERE kind = 'goal' AND title = ? AND id <> ? LIMIT 1");
    for (const r of rows) {
      let subject: unknown;
      try {
        subject = (JSON.parse(r.outline) as { subject?: unknown }).subject;
      } catch {
        continue;
      }
      if (typeof subject !== "string" || !subject.trim() || r.chat_title !== autoTitle(r.goal_title)) continue;
      if (taken.get(subject.trim(), r.chat_id) === undefined) rename.run(subject.trim(), r.chat_id);
    }
  },
];

function changeLogTriggers(table: string): string {
  const key = table === "goal_claims" ? "NEW.goal_id || ':' || NEW.claim_id" : table === "schedule" ? "NEW.claim_id" : "NEW.id";
  const oldKey = key.replaceAll("NEW.", "OLD.");
  return `
  CREATE TRIGGER ${table}_log_i AFTER INSERT ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${key}, 'insert', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;
  CREATE TRIGGER ${table}_log_u AFTER UPDATE ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${key}, 'update', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;
  CREATE TRIGGER ${table}_log_d AFTER DELETE ON ${table} BEGIN
    INSERT INTO change_log(table_name, row_id, op, at) VALUES ('${table}', ${oldKey}, 'delete', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  END;`;
}

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      const m = MIGRATIONS[v]!;
      if (typeof m === "string") db.exec(m);
      else m(db);
      if (v === 0) for (const t of SYNCED_TABLES) db.exec(changeLogTriggers(t));
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

const open = new WeakSet<Db>();
/** Runs `fn` in one transaction; nested calls join the outer one. */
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

/** Tables whose rows a job writes as pending (job_id set) until it commits. */
export const PENDING_TABLES = ["claims", "edges", "claim_sources", "evidence", "goal_claims", "goal_log"] as const;
