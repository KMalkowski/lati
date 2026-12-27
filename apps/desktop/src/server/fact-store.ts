import type { Fact, FactDirection, FactLine, FactProgress, RecallForm, RecallKind, RecallOutcome } from "@lati/contracts";
import { factNorm, factProgress, firstSchedule, itemState, nextSchedule, optionsFor, pairNorm, RECALL_GAP_MS, scoreOf, type ItemStatus } from "@lati/learning-core";
import { newId, nowIso, type Db } from "./db.ts";

type Row = Record<string, unknown>;

export interface FactItem {
  factId: string;
  direction: FactDirection;
}

export interface Attempt extends FactItem {
  id: string;
  kind: RecallKind;
  outcome: RecallOutcome;
  form: RecallForm;
  response: string | null;
  disputed: boolean;
  prevStep: number | null;
  chatId: string | null;
  goalId: string | null;
  at: string;
}

export interface FactSet {
  id: string;
  goalId: string;
  claimId: string;
  name: string;
  source: string | null;
  both: boolean;
  factIds: string[];
}

export type NewFact = Omit<Fact, "id" | "createdAt">;

export const itemKey = (i: FactItem): string => `${i.factId}:${i.direction}`;

const list = (v: unknown): string[] => JSON.parse(String(v)) as string[];
const orNull = (v: unknown): string | null => (v == null ? null : String(v));

const toFact = (r: Row): Fact => ({
  id: String(r.id),
  ask: String(r.ask),
  askBack: orNull(r.ask_back),
  cue: String(r.cue),
  answer: String(r.answer),
  accept: list(r.accept),
  cueAccept: list(r.cue_accept),
  lookalikes: list(r.lookalikes),
  cueLookalikes: list(r.cue_lookalikes),
  note: orNull(r.note),
  exact: Number(r.exact) === 1,
  createdAt: String(r.created_at),
});

const toAttempt = (r: Row): Attempt => ({
  id: String(r.id),
  factId: String(r.fact_id),
  direction: String(r.direction) as FactDirection,
  kind: String(r.kind) as RecallKind,
  outcome: String(r.outcome) as RecallOutcome,
  form: String(r.form) as RecallForm,
  response: orNull(r.response),
  disputed: Number(r.disputed) === 1,
  prevStep: r.prev_step == null ? null : Number(r.prev_step),
  chatId: orNull(r.chat_id),
  goalId: orNull(r.goal_id),
  at: String(r.created_at),
});

const toItem = (r: Row): FactItem => ({ factId: String(r.fact_id), direction: String(r.direction) as FactDirection });

/** Facts, the sets goals ask for, the ideas that use them, and each one's own answers and reviews. Never touches a claim's evidence. */
export class FactStore {
  constructor(private readonly db: Db) {}

  /** Rows for any number of ids, whatever SQLite's limit on parameters. `sql` gets `(?,?,…)` in place of `$ids`. */
  private within(sql: string, ids: readonly string[], ...rest: (string | number | null)[]): Row[] {
    const out: Row[] = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      out.push(...(this.db.prepare(sql.replace("$ids", `(${chunk.map(() => "?").join(",")})`)).all(...chunk, ...rest) as Row[]));
    }
    return out;
  }

  // ── Facts ──

  fact(id: string, jobId: string | null = null): Fact | null {
    const r = this.db.prepare("SELECT * FROM facts WHERE id = ? AND (job_id IS NULL OR job_id = ?)").get(id, jobId) as Row | undefined;
    return r ? toFact(r) : null;
  }

  facts(ids: readonly string[], jobId: string | null = null): Fact[] {
    const byId = new Map(this.within("SELECT * FROM facts WHERE id IN $ids AND (job_id IS NULL OR job_id = ?)", ids, jobId).map((r) => [String(r.id), toFact(r)]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  allIds(): string[] {
    return (this.db.prepare("SELECT id FROM facts WHERE job_id IS NULL ORDER BY created_at, id").all() as Row[]).map((r) => String(r.id));
  }

  /** The same fact, or one with the same pair that asks something else. */
  twin(f: { ask: string; cue: string; answer: string }, jobId: string | null): { fact: Fact; same: boolean } | null {
    const visible = "(job_id IS NULL OR job_id = ?) LIMIT 1";
    const same = this.db.prepare(`SELECT * FROM facts WHERE norm = ? AND ${visible}`).get(factNorm(f), jobId) as Row | undefined;
    if (same) return { fact: toFact(same), same: true };
    const pair = this.db.prepare(`SELECT * FROM facts WHERE pair_norm = ? AND ${visible}`).get(pairNorm(f), jobId) as Row | undefined;
    return pair ? { fact: toFact(pair), same: false } : null;
  }

  committedTwinOfJob(jobId: string): string | null {
    const r = this.db.prepare("SELECT d.cue FROM facts f JOIN facts d ON d.norm = f.norm AND d.id <> f.id WHERE f.job_id = ? AND d.job_id IS NULL LIMIT 1").get(jobId) as Row | undefined;
    return r ? String(r.cue) : null;
  }

  insert(f: NewFact, jobId: string | null): string {
    const id = newId();
    const now = nowIso();
    this.db
      .prepare("INSERT INTO facts (id, ask, ask_back, cue, answer, accept, cue_accept, lookalikes, cue_lookalikes, note, exact, norm, pair_norm, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, f.ask, f.askBack, f.cue, f.answer, JSON.stringify(f.accept), JSON.stringify(f.cueAccept), JSON.stringify(f.lookalikes), JSON.stringify(f.cueLookalikes), f.note, f.exact ? 1 : 0, factNorm(f), pairNorm(f), jobId, now, now);
    return id;
  }

  setAskBack(id: string, askBack: string): void {
    this.db.prepare("UPDATE facts SET ask_back = ?, updated_at = ? WHERE id = ? AND ask_back IS NULL").run(askBack, nowIso(), id);
  }

  acceptAlso(id: string, direction: FactDirection, answer: string): void {
    const fact = this.fact(id);
    if (!fact) return;
    const wider = { ...fact, ...(direction === "forward" ? { accept: [...fact.accept, answer] } : { cueAccept: [...fact.cueAccept, answer] }) };
    if (!optionsFor(wider, direction, this.sameAsk(fact))) return;
    const [column, now] = direction === "forward" ? ["accept", fact.accept] : ["cue_accept", fact.cueAccept];
    this.db.prepare(`UPDATE facts SET ${column} = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify([...new Set([...now, answer])]), nowIso(), id);
  }

  /** Every other saved fact that asks the same thing. */
  sameAsk(fact: Fact): Fact[] {
    return (this.db.prepare("SELECT * FROM facts WHERE ask = ? AND id <> ? AND job_id IS NULL ORDER BY created_at, rowid").all(fact.ask, fact.id) as Row[]).map(toFact);
  }

  /** What's left keeps enough wrong options: a fact that needs a deleted one's answer holds on to it as a lookalike. */
  delete(ids: readonly string[]): void {
    const gone = new Set(ids);
    for (const ask of new Set(this.facts(ids).map((f) => f.ask))) {
      const all = (this.db.prepare("SELECT * FROM facts WHERE ask = ? AND job_id IS NULL ORDER BY created_at, rowid").all(ask) as Row[]).map(toFact);
      const left = all.filter((f) => !gone.has(f.id));
      const lost = all.filter((f) => gone.has(f.id)).slice(0, 12);
      for (const f of left) {
        const others = left.filter((o) => o !== f);
        for (const [direction, column, now] of [["forward", "lookalikes", f.lookalikes], ["back", "cue_lookalikes", f.cueLookalikes]] as const) {
          if (optionsFor(f, direction, others)) continue;
          const kept = [...new Set([...now, ...lost.map((l) => (direction === "forward" ? l.answer : l.cue))])];
          this.db.prepare(`UPDATE facts SET ${column} = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(kept), nowIso(), f.id);
        }
      }
    }
    const del = this.db.prepare("DELETE FROM facts WHERE id = ?");
    for (const id of ids) del.run(id);
  }

  search(text: string, limit: number, jobId: string | null = null): Fact[] {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (words.length === 0) return [];
    const like = words.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`);
    const hit = like.map(() => "(lower(cue) LIKE ? ESCAPE '\\' OR lower(answer) LIKE ? ESCAPE '\\' OR lower(ask) LIKE ? ESCAPE '\\')");
    const rows = this.db
      .prepare(`SELECT * FROM facts WHERE (job_id IS NULL OR job_id = ?) AND (${hit.join(" OR ")}) ORDER BY (${hit.join(" + ")}) DESC, created_at LIMIT ?`)
      .all(jobId, ...like.flatMap((w) => [w, w, w]), ...like.flatMap((w) => [w, w, w]), limit) as Row[];
    return rows.map(toFact);
  }

  // ── Used in ──

  link(factId: string, claimId: string, jobId: string | null): void {
    const now = nowIso();
    this.db.prepare("INSERT INTO fact_links (fact_id, claim_id, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").run(factId, claimId, jobId, now, now);
  }

  /** The ideas that use each fact. */
  ideasOf(factIds: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>(factIds.map((id) => [id, []]));
    for (const r of this.within("SELECT fact_id, claim_id FROM fact_links WHERE fact_id IN $ids AND job_id IS NULL ORDER BY created_at, claim_id", factIds)) out.get(String(r.fact_id))!.push(String(r.claim_id));
    return out;
  }

  usedIn(claimIds: readonly string[], jobId: string | null = null): string[] {
    return [...new Set(this.within("SELECT fact_id FROM fact_links WHERE claim_id IN $ids AND (job_id IS NULL OR job_id = ?) ORDER BY created_at, rowid", claimIds, jobId).map((r) => String(r.fact_id)))];
  }

  // ── Sets ──

  private toSets(rows: Row[], jobId: string | null): FactSet[] {
    const items = this.db.prepare("SELECT fact_id FROM fact_set_items WHERE set_id = ? AND (job_id IS NULL OR job_id = ?) ORDER BY position, rowid");
    return rows.map((r) => ({
      id: String(r.id),
      goalId: String(r.goal_id),
      claimId: String(r.claim_id),
      name: String(r.name),
      source: orNull(r.source),
      both: Number(r.both) === 1,
      factIds: (items.all(String(r.id), jobId) as Row[]).map((i) => String(i.fact_id)),
    }));
  }

  sets(goalId: string, claimId: string | null = null, jobId: string | null = null): FactSet[] {
    const rows = this.db.prepare("SELECT * FROM fact_sets WHERE goal_id = ?1 AND (?2 IS NULL OR claim_id = ?2) AND (job_id IS NULL OR job_id = ?3) ORDER BY created_at, rowid").all(goalId, claimId, jobId) as Row[];
    return this.toSets(rows, jobId);
  }

  allSets(): FactSet[] {
    return this.toSets(this.db.prepare("SELECT * FROM fact_sets WHERE job_id IS NULL ORDER BY created_at, rowid").all() as Row[], null);
  }

  setsWith(factId: string): FactSet[] {
    const rows = this.db.prepare("SELECT s.* FROM fact_sets s JOIN fact_set_items i ON i.set_id = s.id WHERE i.fact_id = ? AND s.job_id IS NULL AND i.job_id IS NULL ORDER BY s.created_at, s.rowid").all(factId) as Row[];
    return this.toSets(rows, null);
  }

  insertSet(input: { goalId: string; claimId: string; name: string; source: string | null; both: boolean }, jobId: string | null): FactSet {
    const id = newId();
    const now = nowIso();
    this.db
      .prepare("INSERT INTO fact_sets (id, goal_id, claim_id, name, source, both, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.goalId, input.claimId, input.name, input.source, input.both ? 1 : 0, jobId, now, now);
    return { id, ...input, factIds: [] };
  }

  addToSet(setId: string, factId: string, position: number, jobId: string | null): void {
    const now = nowIso();
    this.db.prepare("INSERT INTO fact_set_items (set_id, fact_id, position, job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING").run(setId, factId, position, jobId, now, now);
  }

  /** What a goal's milestone asks for: each fact, and its reverse in a two-way set. All fronts first, so a pair is never asked back to back. */
  itemsOf(sets: readonly Pick<FactSet, "both" | "factIds">[]): FactItem[] {
    const out = new Map<string, FactItem>();
    for (const direction of ["forward", "back"] as const) {
      for (const s of sets) {
        if (direction === "back" && !s.both) continue;
        for (const factId of s.factIds) out.set(itemKey({ factId, direction }), { factId, direction });
      }
    }
    return [...out.values()];
  }

  /** Every direction a fact is practiced in: what its sets ask for, and what was asked before. */
  itemsFor(factIds: readonly string[]): FactItem[] {
    const back = new Set([
      ...this.within("SELECT DISTINCT i.fact_id FROM fact_set_items i JOIN fact_sets s ON s.id = i.set_id WHERE i.fact_id IN $ids AND s.both = 1 AND s.job_id IS NULL AND i.job_id IS NULL", factIds).map((r) => String(r.fact_id)),
      ...this.within("SELECT DISTINCT fact_id FROM fact_schedule WHERE fact_id IN $ids AND direction = 'back'", factIds).map((r) => String(r.fact_id)),
    ]);
    return [...factIds.map((factId) => ({ factId, direction: "forward" as const })), ...factIds.filter((id) => back.has(id)).map((factId) => ({ factId, direction: "back" as const }))];
  }

  // ── Answers and reviews ──

  attempts(factIds: readonly string[]): Map<string, Attempt[]> {
    const out = new Map<string, Attempt[]>();
    for (const r of this.within("SELECT * FROM fact_attempts WHERE fact_id IN $ids ORDER BY created_at, id", factIds)) {
      const a = toAttempt(r);
      const key = itemKey(a);
      const own = out.get(key);
      if (own) own.push(a);
      else out.set(key, [a]);
    }
    return out;
  }

  attempt(id: string): Attempt | null {
    const r = this.db.prepare("SELECT * FROM fact_attempts WHERE id = ?").get(id) as Row | undefined;
    return r ? toAttempt(r) : null;
  }

  /** Facts whose answer was on screen a short while ago, either way round, and until when each one rests. */
  resting(factIds: readonly string[], now: string): Map<string, string> {
    const since = new Date(Date.parse(now) - RECALL_GAP_MS).toISOString();
    return new Map(
      this.within("SELECT fact_id, max(created_at) AS at FROM fact_attempts WHERE fact_id IN $ids AND created_at > ? GROUP BY fact_id", factIds, since).map((r) => [
        String(r.fact_id),
        new Date(Date.parse(String(r.at)) + RECALL_GAP_MS).toISOString(),
      ]),
    );
  }

  /** One way round per fact: the one never asked, else the one asked longest ago, so neither waits behind the other. */
  oneEach(items: readonly FactItem[]): FactItem[] {
    const attempts = this.attempts([...new Set(items.map((i) => i.factId))]);
    const asked = (i: FactItem) => attempts.get(itemKey(i))?.at(-1)?.at ?? "";
    const pick = new Map<string, FactItem>();
    for (const i of items) {
      const other = pick.get(i.factId);
      if (!other || asked(i) < asked(other)) pick.set(i.factId, i);
    }
    return items.filter((i) => pick.get(i.factId) === i);
  }

  /** What can be asked now: new or due, not just seen, and one way round per fact. */
  askable(items: readonly FactItem[], now = nowIso()): FactItem[] {
    const status = this.statuses(items, now);
    const resting = this.resting([...new Set(items.map((i) => i.factId))], now);
    return this.oneEach(
      items.filter((i, at) => {
        const s = status[at]!;
        return !resting.has(i.factId) && (s.dueAt === null ? s.state === "new" : s.dueAt <= now);
      }),
    );
  }

  /** Saves an answer and moves this item's own review, never an idea's. */
  record(item: FactItem, a: { kind: RecallKind; outcome: RecallOutcome; form: RecallForm; response: string | null; chatId: string | null; goalId: string | null; roundId?: string | null }, now = new Date()): string {
    const id = newId();
    const at = nowIso();
    const current = this.schedule(item);
    this.db
      .prepare("INSERT INTO fact_attempts (id, fact_id, direction, kind, outcome, form, response, prev_step, chat_id, goal_id, round_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, item.factId, item.direction, a.kind, a.outcome, a.form, a.response, current?.step ?? null, a.chatId, a.goalId, a.roundId ?? null, at, at);
    // The other way round of a two-way pair was just on screen too, so it waits for another day.
    for (const other of this.itemsFor([item.factId])) if (other.direction !== item.direction && !this.schedule(other)) this.setSchedule(other, firstSchedule(now));
    const good = a.outcome === "recalled";
    if (!current) this.setSchedule(item, firstSchedule(now));
    else if (a.kind === "again") return id;
    else if (!good || current.dueAt <= now.toISOString()) this.setSchedule(item, nextSchedule(current, good, now));
    return id;
  }

  dispute(id: string, open: boolean): void {
    this.db.prepare("UPDATE fact_attempts SET disputed = ?, updated_at = ? WHERE id = ?").run(open ? 1 : 0, nowIso(), id);
  }

  /** A disputed answer that counts after all: its review goes where it would have gone. */
  countAsRecalled(id: string): void {
    const a = this.attempt(id);
    if (!a) return;
    this.db.prepare("UPDATE fact_attempts SET disputed = 0, outcome = 'recalled', updated_at = ? WHERE id = ?").run(nowIso(), id);
    const newest = (this.attempts([a.factId]).get(itemKey(a)) ?? []).findLast((x) => x.kind !== "again");
    if (a.kind !== "first" || newest?.id !== id) return;
    const then = new Date(a.at);
    this.setSchedule(a, a.prevStep === null ? firstSchedule(then) : nextSchedule({ step: a.prevStep, dueAt: a.at }, true, then));
  }

  schedule(item: FactItem): { step: number; dueAt: string } | null {
    const r = this.db.prepare("SELECT step, due_at FROM fact_schedule WHERE fact_id = ? AND direction = ?").get(item.factId, item.direction) as Row | undefined;
    return r ? { step: Number(r.step), dueAt: String(r.due_at) } : null;
  }

  private setSchedule(item: FactItem, next: { step: number; dueAt: string }): void {
    const now = nowIso();
    this.db
      .prepare("INSERT INTO fact_schedule (fact_id, direction, step, due_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (fact_id, direction) DO UPDATE SET step = excluded.step, due_at = excluded.due_at, updated_at = excluded.updated_at")
      .run(item.factId, item.direction, next.step, next.dueAt, now, now);
  }

  due(now: string): FactItem[] {
    const rows = (this.db.prepare("SELECT s.fact_id, s.direction FROM fact_schedule s JOIN facts f ON f.id = s.fact_id WHERE s.due_at <= ? AND f.job_id IS NULL ORDER BY s.due_at, s.rowid").all(now) as Row[]).map(toItem);
    return this.askable(rows, now);
  }

  /** Facts never asked, oldest first. */
  unseen(): string[] {
    return (this.db.prepare("SELECT id FROM facts f WHERE job_id IS NULL AND NOT EXISTS (SELECT 1 FROM fact_attempts a WHERE a.fact_id = f.id) ORDER BY created_at, rowid").all() as Row[]).map((r) => String(r.id));
  }

  count(): number {
    return Number((this.db.prepare("SELECT count(*) AS n FROM facts WHERE job_id IS NULL").get() as Row).n);
  }

  nextDue(now: string): string | null {
    return orNull((this.db.prepare("SELECT min(due_at) AS d FROM fact_schedule WHERE due_at > ?").get(now) as Row).d);
  }

  /** What this chat's learner answered from memory since then. */
  answeredSince(chatId: string, since: string): { answered: number; recalled: number } {
    const r = this.db
      .prepare("SELECT count(*) AS n, coalesce(sum(outcome = 'recalled'), 0) AS good FROM fact_attempts WHERE chat_id = ? AND created_at > ? AND kind = 'first' AND outcome <> 'shown' AND disputed = 0")
      .get(chatId, since) as Row;
    return { answered: Number(r.n), recalled: Number(r.good) };
  }

  // ── What it adds up to ──

  statuses(items: readonly FactItem[], now = nowIso()): ItemStatus[] {
    const ids = [...new Set(items.map((i) => i.factId))];
    const attempts = this.attempts(ids);
    const due = new Map(this.within("SELECT fact_id, direction, due_at FROM fact_schedule WHERE fact_id IN $ids", ids).map((r) => [itemKey(toItem(r)), String(r.due_at)]));
    const resting = this.resting(ids, now);
    return items.map((i) => {
      const dueAt = due.get(itemKey(i)) ?? null;
      const until = resting.get(i.factId);
      return { ...itemState(attempts.get(itemKey(i)) ?? []), dueAt: dueAt && until && dueAt < until ? until : dueAt };
    });
  }

  progress(items: readonly FactItem[], now = nowIso()): FactProgress {
    return factProgress(this.statuses(items, now), now);
  }

  lines(factIds: readonly string[], jobId: string | null = null): FactLine[] {
    const now = nowIso();
    const facts = this.facts(factIds, jobId);
    const attempts = this.attempts(factIds);
    const items = this.itemsFor(facts.map((f) => f.id));
    const status = new Map(this.statuses(items).map((s, i) => [itemKey(items[i]!), s]));
    return facts.map((f) => {
      const own = (["forward", "back"] as const).map((direction) => ({ factId: f.id, direction })).filter((i) => status.has(itemKey(i)));
      const states = own.map((i) => status.get(itemKey(i))!);
      return {
        id: f.id,
        ask: f.ask,
        cue: f.cue,
        answer: f.answer,
        score: scoreOf(own.flatMap((i) => attempts.get(itemKey(i)) ?? [])),
        state: states.every((s) => s.state === "new") ? "new" : states.every((s) => s.state === "held") ? "held" : "learning",
        due: states.some((s) => s.dueAt !== null && s.dueAt <= now),
      };
    });
  }

  /** What deleting these ideas and goals leaves behind: facts nothing uses go, and one still in a kept set hangs on its milestone. */
  afterDelete(claimIds: ReadonlySet<string>, goalIds: ReadonlySet<string>): { drop: string[]; relink: { factId: string; claimId: string }[] } {
    const drop: string[] = [];
    const relink: { factId: string; claimId: string }[] = [];
    const touched = this.usedIn([...claimIds]);
    const ideas = this.ideasOf(touched);
    for (const factId of touched) {
      if (ideas.get(factId)!.some((id) => !claimIds.has(id))) continue;
      const kept = this.setsWith(factId).find((s) => !goalIds.has(s.goalId) && !claimIds.has(s.claimId));
      if (kept) relink.push({ factId, claimId: kept.claimId });
      else drop.push(factId);
    }
    return { drop, relink };
  }
}
