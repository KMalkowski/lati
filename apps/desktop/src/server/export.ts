import { Connection } from "./connection.ts";
import { PENDING_TABLES, type Db } from "./db.ts";

const TABLES = ["claims", "edges", "claim_sources", "claim_edits", "evidence", "schedule", "facts", "fact_sets", "fact_set_items", "fact_links", "fact_attempts", "fact_schedule", "goals", "goal_claims", "goal_log", "chats", "messages", "study_notes", "study_sessions", "prompts", "settings", "imports"];

/** Everything saved, as one JSON object. Secrets stay out, even encrypted. */
export function exportAll(db: Db): Record<string, unknown> {
  const pending: ReadonlySet<string> = new Set(PENDING_TABLES);
  const rows = (table: string) => db.prepare(`SELECT * FROM ${table}${pending.has(table) ? " WHERE job_id IS NULL" : ""}`).all() as { id?: string }[];
  return {
    app: "lati",
    format: 1,
    exportedAt: new Date().toISOString(),
    ...Object.fromEntries(TABLES.map((t) => [t, rows(t)])),
    settings: rows("settings").filter((r) => !Connection.secretSettings.has(r.id!)),
  };
}
