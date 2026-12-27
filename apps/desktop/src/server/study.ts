import type { Card, LibraryEntry, MessagePart, StudyNote, StudySummary } from "@lati/contracts";
import { isGuess } from "@lati/contracts/confidence";
import { nowIso } from "./db.ts";
import type { Repo } from "./repo.ts";

export function notes(repo: Repo, chatId: string): StudyNote[] {
  const rows = repo.db.prepare(`SELECT n.message_id, n.note, n.saved FROM study_notes n
    JOIN messages m ON m.id=n.message_id WHERE m.chat_id=?`).all(chatId);
  return rows.map((r) => ({ messageId: String(r.message_id), saved: !!r.saved, note: String(r.note) }));
}

export function annotate(repo: Repo, entry: StudyNote): StudyNote {
  const { messageId, saved, note } = entry;
  if (!repo.db.prepare("SELECT 1 FROM messages WHERE id=? AND role='tutor' AND (job_id IS NULL OR job_id IN (SELECT id FROM jobs WHERE status='done'))").get(messageId)) {
    throw new Error("Wait for the lesson to finish before saving it.");
  }
  if (!saved && !note.trim()) repo.db.prepare("DELETE FROM study_notes WHERE message_id=?").run(messageId);
  else repo.db.prepare(`INSERT INTO study_notes(message_id,saved,note,updated_at) VALUES (?,?,?,?)
    ON CONFLICT(message_id) DO UPDATE SET saved=excluded.saved,note=excluded.note,updated_at=excluded.updated_at`)
    .run(messageId, Number(saved), note.trim(), nowIso());
  return { messageId, saved, note: note.trim() };
}

// Project only committed tutor material. A card's answer key and feedback stay private until it has a grade.
export function library(repo: Repo): LibraryEntry[] {
  const rows = repo.db.prepare(`SELECT m.id,m.chat_id,m.parts,m.created_at,c.title,n.saved,n.note
    FROM messages m JOIN chats c ON c.id=m.chat_id LEFT JOIN study_notes n ON m.id=n.message_id
    WHERE m.role='tutor' AND (m.job_id IS NULL OR m.job_id IN (SELECT id FROM jobs WHERE status='done')) ORDER BY m.id DESC`).all();
  const items: LibraryEntry[] = [];
  for (const row of rows) {
    const parts = JSON.parse(String(row.parts)) as MessagePart[];
    const lesson = parts.flatMap((p) => p.type === "text" ? [p.text] : p.type === "outline" && p.outline.insight ? [p.outline.insight] : []).join("\n\n");
    const cards = parts.flatMap((p) => {
      if (p.type !== "card" || (!p.card.verdict && !row.saved && !row.note)) return [];
      const { question, material, answer, verdict, feedback, modelSolution } = p.card;
      return [{ question, material, answer: verdict ? answer : null, verdict, feedback: verdict ? feedback : null, modelSolution: verdict ? modelSolution : null }];
    });
    if (!lesson && !cards.length && !row.saved && !row.note) continue;
    items.push({ messageId: String(row.id), chatId: String(row.chat_id), createdAt: String(row.created_at),
      title: String(row.title), saved: !!row.saved, note: String(row.note ?? ""), lesson, cards });
  }
  return items;
}

export function studySummary(repo: Repo, chatId: string, now = new Date()): StudySummary {
  const chat = repo.chat(chatId);
  if (!chat) throw new Error("Chat not found.");
  const goal = chat.goalId ? repo.goal(chat.goalId) : null;
  const session = repo.db.prepare("SELECT finished_at FROM study_sessions WHERE chat_id=?").get(chatId);
  const prefs = repo.studyPreferences(chatId);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const boundary = String(session?.finished_at ?? "");
  const since = boundary > midnight ? boundary : midnight;
  const rows = repo.db.prepare("SELECT parts,updated_at FROM messages WHERE chat_id=? AND role='tutor' AND (job_id IS NULL OR job_id IN (SELECT id FROM jobs WHERE status='done')) ORDER BY updated_at").all(chatId);
  const latest = new Map<string, boolean>();
  let answered = 0;
  let last: string | null = null;
  for (const row of rows) {
    for (const part of JSON.parse(String(row.parts)) as MessagePart[]) {
      if (part.type !== "card") continue;
      const card: Card = part.card;
      if (!card.verdict || !card.answer || card.answer.knownAlready) continue;
      const right = card.verdict === "correct" && (!!card.rubric || !isGuess(card.answer.confidence));
      const recent = String(row.updated_at) > since;
      if (recent) answered++;
      // Placement doesn't establish recall. An overall partial on a multi-idea problem isn't a miss on every idea.
      if (card.kind === "measure" || (card.claimIds.length > 1 && card.verdict === "partial")) continue;
      for (const id of card.claimIds) {
        if (right) last = id;
        else if (last === id) last = null;
        if (recent) latest.set(id, right);
      }
    }
  }
  const facts = repo.facts.answeredSince(chatId, since);
  // Only milestones gone through and waiting on recall: a lesson brings its own facts up itself.
  const settling = goal && (goal.stage === "paused" || goal.stage === "done") ? repo.goalClaims(goal.id).filter((r) => r.coveredAt && !r.reachedAt) : [];
  const due = settling.reduce((n, r) => n + repo.facts.askable(repo.facts.itemsOf(repo.facts.sets(goal!.id, r.claimId)), now.toISOString()).length, 0);
  const names = new Map(repo.claims([...new Set([...latest.keys(), ...(last ? [last] : [])])]).map((c) => [c.id, c.name]));
  const list = (right: boolean) => [...latest].flatMap(([id, good]) => good === right && names.has(id) ? [names.get(id)!] : []);
  const current = goal?.outline?.milestones.find((m) => m.claimId === goal.currentMilestoneId);
  const focus = goal?.stage === "teach" && goal.currentClaimId && repo.openCard(chatId)?.kind === "check" ? repo.claims([goal.currentClaimId])[0]?.name : null;
  const next = due > 0 ? `Recall ${due} ${due === 1 ? "fact" : "facts"}` : !goal ? "Recall ideas from your reviews" : goal.stage === "done" ? "Revisit what you learned"
    : goal.stage === "paused" ? "Choose your next milestone" : goal.stage === "measure" ? "Find your starting point"
    : focus ?? current?.canDo ?? (goal.currentMilestoneId && goal.currentMilestoneId === goal.capstoneClaimId ? goal.outline?.capstone?.canDo : null)
      ?? (goal.stage === "draft" ? "Shape your learning plan" : "Continue your lesson");
  return {
    target: prefs.target,
    questionFormat: prefs.questionFormat,
    explanationLength: prefs.explanationLength,
    answered,
    wins: list(true),
    revisit: list(false),
    lastWin: last ? names.get(last) ?? null : null,
    next,
    facts,
  };
}
