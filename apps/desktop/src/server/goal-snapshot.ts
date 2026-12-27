import type { Card, Evidence, Goal, GoalOutline } from "@lati/contracts";
import { bracket, isKnown, isMeasureClick, isVerdict, MAX_MEASURE_QUESTIONS, pickMeasure, placeIdeas, probeDue, type ClaimLine, type GoalClaimState, type Placement } from "@lati/learning-core";
import { isStarted, type EvidenceRow, type GoalClaimRow, type Repo } from "./repo.ts";

type Link = { premiseId: string; claimId: string; createdAt: string };
type ParkChange = { claimId: string; parked: boolean; at: string };

export interface KeptMilestone {
  key: string;
  claimId: string;
  after: string[];
  row: GoalClaimRow;
}

export interface MilestoneProgress {
  kept: KeptMilestone[];
  /** Keys of kept milestones: reached, and able to start now. */
  reached: Set<string>;
  ready: Set<string>;
  /** Keys that still hold later milestones up. Facts waiting for another day don't. */
  waiting: Set<string>;
}

/** Which kept milestones are reached, and which wait on nothing that isn't. */
export function milestoneProgress(outline: GoalOutline, rows: ReadonlyMap<string, GoalClaimRow>): MilestoneProgress {
  const kept = outline.milestones.flatMap((m) => {
    const row = m.claimId && !m.dropped ? rows.get(m.claimId) : undefined;
    return row ? [{ key: m.key, claimId: row.claimId, after: m.after, row }] : [];
  });
  const open = new Set(kept.filter((m) => !m.row.reachedAt).map((m) => m.key));
  const waiting = new Set(kept.filter((m) => !m.row.reachedAt && !m.row.coveredAt).map((m) => m.key));
  return {
    kept,
    reached: new Set(kept.filter((m) => !open.has(m.key)).map((m) => m.key)),
    ready: new Set(kept.filter((m) => open.has(m.key) && !m.after.some((k) => waiting.has(k))).map((m) => m.key)),
    waiting,
  };
}

/** A goal's ideas and what the evidence says about each, for the whole goal or for one milestone. */
export interface GoalState {
  goal: Goal;
  /** The milestone (or final task) this is narrowed to: its only target. */
  milestone: GoalClaimRow | null;
  ids: string[];
  states: GoalClaimState[];
  edges: Link[];
  /** This goal's own graded answers per idea, oldest first. */
  evidence: Map<string, EvidenceRow[]>;
  /** The milestone was already answered in writing since its questions began. */
  probed: Set<string>;
  /** What the milestone's "Where you are" clicks say about its ideas. */
  placements: ReadonlyMap<string, Placement>;
}

const passes = (e: Evidence) => isKnown([{ ...e, cardKind: null }]);
const isWritten = (e: Evidence) => e.cardKind === "check" || e.cardKind === "probe";

/** A goal read once. Everything asked of it afterwards is worked out in memory, so the answers agree. */
export class GoalSnapshot {
  readonly rows: ReadonlyMap<string, GoalClaimRow>;
  readonly progress: MilestoneProgress;
  readonly parked: ReadonlySet<string>;
  private readonly roots: ReadonlySet<string>;
  /** Milestones follow each other in order only: one is never a premise here. */
  private readonly premiseLinks: readonly Link[];

  private constructor(
    readonly goal: Goal,
    rows: readonly GoalClaimRow[],
    private readonly links: readonly Link[],
    private readonly evidence: ReadonlyMap<string, readonly EvidenceRow[]>,
    private readonly parkLog: readonly ParkChange[],
  ) {
    this.rows = new Map(rows.map((r) => [r.claimId, r]));
    this.roots = new Set(rows.filter((r) => r.role === "target").map((r) => r.claimId));
    this.premiseLinks = links.filter((l) => !this.roots.has(l.premiseId) && this.rows.has(l.premiseId) && this.rows.has(l.claimId));
    this.progress = isStarted(goal) ? milestoneProgress(goal.outline!, this.rows) : { kept: [], reached: new Set(), ready: new Set(), waiting: new Set() };
    const parked = new Set<string>();
    for (const p of parkLog) if (p.parked) parked.add(p.claimId); else parked.delete(p.claimId);
    this.parked = parked;
  }

  /** `jobId`: committed rows only (null), or that job's own as well. */
  static load(repo: Repo, goalId: string, jobId: string | null = null): GoalSnapshot | null {
    const goal = repo.goal(goalId);
    if (!goal) return null;
    const rows = repo.goalClaims(goalId);
    return new GoalSnapshot(goal, rows, repo.goalEdges(goalId, jobId), repo.evidenceLog(rows.map((r) => r.claimId), jobId), repo.parkLog(goalId, jobId));
  }

  /** The goal as it stood then. Taps undone since still count. */
  at(time: string): GoalSnapshot {
    const evidence = new Map([...this.evidence].map(([id, ev]) => [id, ev.filter((e) => e.createdAt <= time).map((e) => (e.revokedAt && e.revokedAt > time ? { ...e, revokedAt: null } : e))]));
    const rows = [...this.rows.values()].filter((r) => r.createdAt <= time).map((r) => (r.reachedAt && r.reachedAt > time ? { ...r, reachedAt: null } : r));
    return new GoalSnapshot(this.goal, rows, this.links.filter((l) => l.createdAt <= time), evidence, this.parkLog.filter((p) => p.at <= time));
  }

  isTarget(claimId: string): boolean {
    return this.roots.has(claimId);
  }

  whole(): GoalState {
    return this.state(null, [...this.rows.keys()]);
  }

  /** The milestone being learned, or the whole goal between milestones. */
  current(): GoalState {
    const id = this.goal.currentMilestoneId;
    return id && this.rows.has(id) ? this.milestone(id) : this.whole();
  }

  /** A milestone's own ideas, and what they rest on from other branches, down to what's known. The final task stands alone. */
  milestone(id: string): GoalState {
    const scope = new Set([id]);
    if (id !== this.goal.capstoneClaimId) {
      const own = [...this.rows.values()].filter((r) => r.branch === id).map((r) => r.claimId);
      const stack = [...own];
      for (const claimId of own) scope.add(claimId);
      while (stack.length > 0) {
        const claimId = stack.pop()!;
        if (this.rows.get(claimId)?.branch !== id && (this.known(claimId) || this.parked.has(claimId))) continue;
        for (const l of this.premiseLinks) {
          if (l.claimId !== claimId || scope.has(l.premiseId)) continue;
          scope.add(l.premiseId);
          stack.push(l.premiseId);
        }
      }
    }
    return this.state(this.rows.get(id)!, [...this.rows.keys()].filter((claimId) => scope.has(claimId)));
  }

  /** Graded checks on an idea since `since`, asked while this milestone was being learned. */
  checkAttempts(claimId: string, milestone: Pick<GoalClaimRow, "claimId" | "attemptFrom">): number {
    return this.live(claimId).filter((e) => e.goalId === this.goal.id && e.cardKind === "check" && e.targetId === milestone.claimId && (!milestone.attemptFrom || e.createdAt > milestone.attemptFrom)).length;
  }

  /** Final tasks answered since it last started without every criterion met. */
  capstoneMisses(): number {
    const row = this.goal.capstoneClaimId ? this.rows.get(this.goal.capstoneClaimId) : undefined;
    if (!row) return 0;
    return this.live(row.claimId).filter((e) => e.goalId === this.goal.id && e.cardKind === "check" && e.type === "checked_wrong" && (!row.attemptFrom || e.createdAt > row.attemptFrom)).length;
  }

  private live(claimId: string): EvidenceRow[] {
    return (this.evidence.get(claimId) ?? []).filter((e) => !e.revokedAt);
  }

  /** A milestone counts only what was written for it here, and once reached stays reached. */
  private known(claimId: string): boolean {
    if (this.rows.get(claimId)?.reachedAt) return true;
    const ev = this.live(claimId);
    return isKnown(this.roots.has(claimId) ? ev.filter((e) => e.goalId === this.goal.id && isWritten(e)) : ev);
  }

  /** A click counts only for the milestone it was asked for, since its questions began. */
  private clickCounts(e: Evidence, milestone: GoalClaimRow): boolean {
    return e.goalId === this.goal.id && e.targetId === milestone.claimId && (milestone.measureFrom === null || e.createdAt > milestone.measureFrom);
  }

  /** Read as things stood when the questions ended, so nothing taught or added since moves the plan. */
  private placements(milestone: GoalClaimRow, ids: readonly string[]): ReadonlyMap<string, Placement> {
    const then = milestone.measuredAt ? this.at(milestone.measuredAt) : this;
    const ideas = ids
      .filter((id) => then.rows.has(id) && !then.roots.has(id) && !then.parked.has(id))
      .map((claimId) => ({
        claimId,
        known: then.known(claimId) && this.known(claimId),
        clicks: then
          .live(claimId)
          .filter((e) => isVerdict(e.type) && isMeasureClick(e) && this.clickCounts(e, milestone))
          .map((e) => ({ pass: passes(e), confidence: e.confidence })),
      }));
    return placeIdeas(ideas, then.premiseLinks);
  }

  /** What lies under ideas that seemed held until a written answer missed: never asked about itself, it can't be assumed any more. */
  private shaken(placements: ReadonlyMap<string, Placement>): Set<string> {
    const under = new Set<string>();
    const stack = [...placements].flatMap(([id, p]) => {
      const latest = this.live(id).findLast((e) => isVerdict(e.type));
      return p.held && latest && !isMeasureClick(latest) && !passes(latest) ? [id] : [];
    });
    while (stack.length > 0) {
      const id = stack.pop()!;
      for (const l of this.premiseLinks) {
        if (l.claimId !== id || under.has(l.premiseId)) continue;
        under.add(l.premiseId);
        stack.push(l.premiseId);
      }
    }
    return under;
  }

  private state(milestone: GoalClaimRow | null, ids: string[]): GoalState {
    const from = milestone?.measureFrom ?? null;
    const placements = milestone ? this.placements(milestone, ids) : new Map<string, Placement>();
    const members = new Set(ids);
    const evidence = new Map<string, EvidenceRow[]>();
    const probed = new Set<string>();
    const counts = (e: Evidence) => !isMeasureClick(e) || (milestone !== null && this.clickCounts(e, milestone));
    const shaken = this.shaken(placements);
    const states = ids.map((claimId) => {
      const verdicts = this.live(claimId).filter((e) => isVerdict(e.type) && counts(e));
      const here = verdicts.filter((e) => e.goalId === this.goal.id);
      evidence.set(claimId, here);
      const target = this.roots.has(claimId) && (!milestone || claimId === milestone.claimId);
      if (target && here.some((e) => !isMeasureClick(e) && (from === null || e.createdAt > from))) probed.add(claimId);
      const known = this.known(claimId);
      const parked = this.parked.has(claimId);
      const latest = verdicts.at(-1);
      const latestHere = here.at(-1);
      const placement = placements.get(claimId);
      const placed = !target && !known && !parked && !!placement?.held && (!latest || isMeasureClick(latest)) && !(placement.asked === 0 && shaken.has(claimId));
      const missed = !known && !!latestHere && (isMeasureClick(latestHere) ? !!placement?.missed : !passes(latestHere));
      return { claimId, target, known, parked, placed, missed };
    });
    return { goal: this.goal, milestone, ids, states, edges: this.premiseLinks.filter((l) => members.has(l.premiseId) && members.has(l.claimId)), evidence, probed, placements };
  }
}

/** A state's ideas as the tutor reads them. */
export function claimLines(repo: Repo, { goal, ids, states, edges }: GoalState): Map<string, ClaimLine> {
  const byId = new Map(states.map((s) => [s.claimId, s]));
  const { covered, above } = bracket(states, edges);
  const tag = (s: GoalClaimState): string | undefined => {
    if (s.known || s.parked) return undefined;
    if (s.placed) return "placed: rely on it, don't teach it";
    if (covered.has(s.claimId)) return "under a placed idea";
    if (s.missed) return "missed";
    if (above.has(s.claimId)) return "past their edge";
    return s.target || goal.stage === "measure" ? undefined : "not asked";
  };
  return new Map(
    repo.claims(ids).map(({ id, name, statement }) => {
      const s = byId.get(id)!;
      const status = s.known ? "known" : s.parked ? "parked" : "unknown";
      return [id, { id, name, statement, status, target: s.target, tag: tag(s), premiseIds: edges.filter((e) => e.claimId === id).map((e) => e.premiseId) }];
    }),
  );
}

export interface MeasurePlan {
  asked: number;
  probeByReport: boolean;
  probe: string | null;
  next: string | null;
  done: boolean;
}

/** What "Where you are" asks next: a written probe that's due, or one more click within the budget. */
export function measurePlan(repo: Repo, d: GoalState): MeasurePlan {
  const milestone = d.milestone;
  const all = milestone ? repo.cards(d.goal.chatId, "measure", milestone.measureFrom).filter((c) => c.targetId === milestone.claimId) : [];
  const undone = (c: Card) => !!c.answer?.knownAlready && !(c.knownTap && repo.evidenceStands(c.knownTap.evidenceId));
  const reported = new Set(all.filter((c) => c.answer?.knownAlready && !undone(c)).map((c) => c.claimIds[0]!));
  const asked = all.filter((c) => !undone(c)).length;
  const probe = probeDue(d.states, d.edges, d.probed, reported);
  const probeByReport = probe !== null && probeDue(d.states, d.edges, d.probed) === null;
  const next = milestone && asked < MAX_MEASURE_QUESTIONS ? pickMeasure(d.states, d.edges, d.placements) : null;
  return { asked, probeByReport, probe, next, done: !probe && !next };
}
