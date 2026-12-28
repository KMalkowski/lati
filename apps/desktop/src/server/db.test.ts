import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db.ts";
import { GoalSnapshot } from "./goal-snapshot.ts";
import { Repo } from "./repo.ts";
import { tempDir } from "./test-support.ts";
import { goalView } from "./views.ts";

const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name).toSorted();

function version16(file: string, seed: string, version = 16): void {
  openDb(file).close();
  const db = new DatabaseSync(file);
  db.exec(`
    DROP TABLE study_notes;
    DROP TABLE study_sessions;
    DROP TABLE paired_clients;
    DROP TABLE device_preferences;
    ALTER TABLE goals RENAME COLUMN outline_revision TO scope_revision;
    ALTER TABLE goals ADD COLUMN start_date TEXT;
    ALTER TABLE goals ADD COLUMN end_date TEXT;
    ALTER TABLE goals ADD COLUMN no_date INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE goals ADD COLUMN measure_from TEXT;
    ALTER TABLE goals ADD COLUMN scope TEXT;
    ALTER TABLE goals ADD COLUMN line_id TEXT;
    ALTER TABLE goal_claims ADD COLUMN area TEXT;
    ALTER TABLE goal_claims ADD COLUMN can_do TEXT;
    ALTER TABLE evidence ADD COLUMN written INTEGER;
    ALTER TABLE evidence ADD COLUMN origin TEXT;
    ${version >= 17 ? `
      CREATE TABLE study_notes (message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, saved INTEGER NOT NULL, note TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE study_sessions (chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, target INTEGER NOT NULL DEFAULT 3, finished_at TEXT);
      CREATE TABLE paired_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, digest TEXT UNIQUE NOT NULL);
      CREATE TABLE device_preferences (enabled INTEGER PRIMARY KEY CHECK (enabled = 1));
    ` : ""}
    PRAGMA user_version = ${version};
    INSERT INTO chats (id, kind, title, created_at, updated_at) VALUES ('c', 'goal', 'Chat', 't', 't');
    ${seed}
  `);
  db.close();
}

const goal = (outline: string | null, stage = "teach") =>
  `INSERT INTO goals (id, chat_id, title, stage, outline, scope_revision, created_at, updated_at) VALUES ('g', 'c', 'Goal', '${stage}', ${outline ? `'${outline}'` : "NULL"}, 3, '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z');`;

describe("openDb", () => {
  it("upgrades version 16 to the fresh schema and keeps its rows", () => {
    const dir = tempDir();
    const fresh = openDb(path.join(dir, "fresh.db"));
    version16(path.join(dir, "old.db"), `${goal('{"startedAt":"t"}')} INSERT INTO claims (id, name, statement, norm, created_at, updated_at) VALUES ('f', 'F', 'It is n!', 'it is n', 't', 't');`);
    const old = openDb(path.join(dir, "old.db"));
    for (const table of ["goals", "goal_claims", "evidence"]) expect(columns(old, table)).toEqual(columns(fresh, table));
    expect(old.prepare("SELECT title, outline_revision AS revision FROM goals").get()).toEqual({ title: "Goal", revision: 3 });
    expect(old.prepare("SELECT norm FROM claims").get()).toEqual({ norm: "it is n!" });
    old.close();
    fresh.close();
  });

  it.each([17, 18])("converts pre-milestone measure and done goals from Mac v%i cleanly into milestones", (ver) => {
    const file = path.join(tempDir(), `mac${ver}.db`);
    version16(
      file,
      `
      INSERT INTO chats (id, kind, title, created_at, updated_at) VALUES ('c2', 'goal', 'Done goal', 't', 't');
      ${goal(null, "measure")}
      INSERT INTO goals (id, chat_id, title, stage, outline, scope_revision, created_at, updated_at) VALUES ('g2', 'c2', 'Done goal', 'done', NULL, 1, '2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z');
      INSERT INTO claims (id, name, statement, norm, created_at, updated_at) VALUES
        ('t1', 'Target One', 'Target one holds.', 'target one holds', 't', 't'),
        ('p1', 'Premise One', 'Premise one holds.', 'premise one holds', 't', 't'),
        ('t2', 'Done Target', 'Done target holds.', 'done target holds', 't', 't');
      INSERT INTO edges (id, premise_id, claim_id, created_at, updated_at) VALUES ('e1', 'p1', 't1', 't', 't');
      INSERT INTO goal_claims (goal_id, claim_id, role, can_do, created_at, updated_at) VALUES
        ('g', 't1', 'target', 'Use target one', 't', 't'),
        ('g', 'p1', 'draft', NULL, 't', 't'),
        ('g2', 't2', 'target', 'Use done target', 't', 't');
      INSERT INTO paired_clients VALUES ('p-id', 'iPhone', 1, 'digest-1');
      `,
      ver,
    );
    const db = openDb(file);
    const repo = new Repo(db);
    const g1 = repo.goal("g")!;
    expect(g1.stage).toBe("paused");
    expect(g1.outline?.startedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(g1.outline?.milestones).toHaveLength(1);
    expect(g1.outline?.milestones[0]!.preview.length).toBeGreaterThanOrEqual(2);
    expect(GoalSnapshot.load(repo, "g")!.milestone("t1").ids).toContain("p1");
    expect(goalView(repo, "g")?.tree?.milestones[0]?.state).toBe("ready");

    const g2 = repo.goal("g2")!;
    expect(g2.stage).toBe("done");
    expect(g2.closedReason).toBe("reached");
    expect(goalView(repo, "g2")?.outcome?.milestones[0]?.reachedAt).toBeTruthy();
    expect(db.prepare("SELECT name FROM paired_clients").get()).toEqual({ name: "iPhone" });
    db.close();
  });

  it("adds the table for drawn visuals to data that is already on the current version", () => {
    const file = path.join(tempDir(), "current.db");
    openDb(file).close();
    const db = new DatabaseSync(file);
    db.exec("DROP TABLE lesson_visuals");
    db.close();
    const reopened = openDb(file);
    expect(columns(reopened, "lesson_visuals")).toContain("html");
    reopened.close();
  });

  it("upgrades version 18 by adding study and device tables", () => {
    const file = path.join(tempDir(), "v18.db");
    openDb(file).close();
    const db = new DatabaseSync(file);
    db.exec("DROP TABLE study_notes; DROP TABLE study_sessions; DROP TABLE paired_clients; DROP TABLE device_preferences; PRAGMA user_version = 18;");
    db.close();
    const upgraded = openDb(file);
    expect((upgraded.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(21);
    expect(columns(upgraded, "study_notes")).toContain("message_id");
    expect(columns(upgraded, "paired_clients")).toContain("digest");
    upgraded.close();
  });

  it.each([false, true])("adds study preferences to version 19 and keeps sessions (columns already there: %s)", (present) => {
    const file = path.join(tempDir(), "v19.db");
    openDb(file).close();
    const db = new DatabaseSync(file);
    if (!present) db.exec("ALTER TABLE study_sessions DROP COLUMN question_format; ALTER TABLE study_sessions DROP COLUMN explanation_length;");
    db.exec("INSERT INTO chats (id, kind, title, created_at, updated_at) VALUES ('c', 'goal', 'Chat', 't', 't'); INSERT INTO study_sessions (chat_id, target) VALUES ('c', 5);");
    if (present) db.exec("UPDATE study_sessions SET question_format = 'choices'");
    db.exec("PRAGMA user_version = 19");
    db.close();
    const upgraded = openDb(file);
    expect(new Repo(upgraded).studyPreferences("c")).toEqual({ target: 5, questionFormat: present ? "choices" : "mixed", explanationLength: "standard" });
    upgraded.close();
  });

  it("refuses schema versions it doesn't know", () => {
    const file = path.join(tempDir(), "odd.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 9");
    db.close();
    expect(() => openDb(file)).toThrow("schema version 9");
  });
});
