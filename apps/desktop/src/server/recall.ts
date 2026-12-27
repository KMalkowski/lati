import type { Fact, MessagePart, RecallItem, RecallResult, RecallRound, ServerEvent } from "@lati/contracts";
import { accepts, isClose, recallOptions, ROUND_SIZE } from "@lati/learning-core";
import { newId, nowIso } from "./db.ts";
import { itemKey, type FactItem } from "./fact-store.ts";
import type { Repo } from "./repo.ts";
import type { JobInput } from "./runner.ts";

type RecallPart = Extract<MessagePart, { type: "recall" }>;

const wanted = (fact: Fact, direction: RecallItem["direction"]) =>
  direction === "forward" ? { answer: fact.answer, accepted: [fact.answer, ...fact.accept] } : { answer: fact.cue, accepted: [fact.cue, ...fact.cueAccept] };

function shuffled<T>(items: readonly T[]): T[] {
  return items.map((item) => ({ item, at: Math.random() })).toSorted((a, b) => a.at - b.at).map((x) => x.item);
}

/** What the learner's screen gets: nothing not asked yet, and no answer to a question that's open again. */
export function roundForView({ resume: _, ...round }: RecallRound): RecallRound {
  const now = round.closed ? undefined : round.queue[0];
  const items = round.items.flatMap((i): RecallItem[] => {
    if (i.id !== now?.itemId) return i.result ? [i] : [];
    return [i.result ? { ...i, result: { ...i.result, answer: "", note: null } } : i];
  });
  return { ...round, items, queue: now ? [now] : [] };
}

/** Short rounds of facts inside a chat. Lati asks and grades them itself, so there's no wait for the tutor. */
export class Recall {
  constructor(
    private readonly repo: Repo,
    private readonly emit: (event: ServerEvent) => void,
  ) {}

  rounds(chatId: string): { messageId: string; round: RecallRound }[] {
    return this.repo.visibleMessages(chatId).flatMap((m) => m.parts.flatMap((p) => (p.type === "recall" ? [{ messageId: m.id, round: p.round }] : [])));
  }

  open(chatId: string): { messageId: string; round: RecallRound } | null {
    return this.rounds(chatId).findLast((r) => !r.round.closed) ?? null;
  }

  /** Facts this chat was asked about and put off, so it doesn't ask again right away. */
  putOff(chatId: string): Set<string> {
    return new Set(this.rounds(chatId).flatMap(({ round }) => (round.closed === "later" ? round.items.filter((i) => !i.result).map((i) => i.factId) : [])));
  }

  /** The last thing the tutor side wrote was a round. */
  justDone(chatId: string): boolean {
    return this.repo.visibleMessages(chatId).findLast((m) => m.role === "tutor")?.parts.at(-1)?.type === "recall";
  }

  start(chatId: string, items: readonly FactItem[], title: string, resume?: JobInput): void {
    const picked = items.slice(0, ROUND_SIZE);
    const facts = new Map(this.repo.facts.facts(picked.map((i) => i.factId)).map((f) => [f.id, f]));
    const tried = this.repo.facts.attempts([...facts.keys()]);
    const asked = picked.flatMap((i): RecallItem[] => {
      const f = facts.get(i.factId);
      if (!f) return [];
      const forward = i.direction === "forward";
      return [{ id: newId(), ...i, ask: forward ? f.ask : (f.askBack ?? "What is this the answer for?"), cue: forward ? f.cue : f.answer, isNew: !tried.has(itemKey(i)) }];
    });
    if (asked.length === 0) return;
    const round: RecallRound = { id: newId(), title, total: asked.length, items: asked, queue: asked.map((i) => ({ itemId: i.id, retry: false })), closed: null, ...(resume ? { resume } : {}) };
    this.present(chatId, round);
    this.repo.insertMessage(chatId, "tutor", [{ type: "recall", round }]);
    this.changed(chatId);
  }

  answer(chatId: string, at: { roundId: string; itemId: string; retry: boolean }, text: string | null): { result: RecallResult; round: RecallRound; factId: string } {
    const found = this.open(chatId);
    const now = found?.round.queue[0];
    if (!found || found.round.id !== at.roundId || now?.itemId !== at.itemId || now.retry !== at.retry) throw new Error("That question is no longer open.");
    const { round, messageId } = found;
    const item = round.items.find((i) => i.id === now.itemId)!;
    const fact = this.repo.facts.fact(item.factId);
    if (!fact) throw new Error("That fact was deleted.");
    if (text !== null && item.choices && !item.choices.includes(text)) throw new Error("Pick one of the options.");

    const { answer, accepted } = wanted(fact, item.direction);
    const right = text !== null && accepts(text, item.choices ? [answer] : accepted, fact.exact);
    const soon = this.repo.facts.resting([fact.id], nowIso()).has(fact.id);
    const kind = now.retry || soon ? ("again" as const) : ("first" as const);
    const outcome = right ? (kind === "first" && this.tutorWroteSince(chatId, item.askedAt!) ? "aided" : "recalled") : text === null && item.isNew && kind === "first" ? "shown" : "missed";
    const form = item.choices ? ("choice" as const) : ("typed" as const);
    const chat = this.repo.chat(chatId);
    const attemptId = this.repo.facts.record(item, { kind, outcome, form, response: text, chatId, goalId: chat?.goalId ?? null, roundId: round.id });
    const confusedWith = !right && text !== null ? this.belongsTo(fact, item.direction, text) : null;
    const result: RecallResult = {
      attemptId,
      outcome,
      kind,
      form,
      response: text,
      answer,
      note: fact.note,
      ...(confusedWith ? { confusedWith } : !right && text !== null && isClose(text, accepted) ? { close: true } : {}),
    };
    if (now.retry) item.retry = result;
    else item.result = result;
    round.queue.shift();
    // Back once, after something else: asked again straight away it would only show what's still on screen.
    if (!right && !now.retry && round.queue.length > 0) round.queue.push({ itemId: item.id, retry: true });
    if (round.queue.length === 0) round.closed = "done";
    else this.present(chatId, round);
    this.save(chatId, messageId, round);
    return { result, round, factId: fact.id };
  }

  /** Closes the open round and leaves the rest for another time. */
  later(chatId: string): RecallRound | null {
    const found = this.open(chatId);
    if (!found) return null;
    const round: RecallRound = { ...found.round, closed: found.round.items.every((i) => i.result) ? "done" : "later", queue: [] };
    this.save(chatId, found.messageId, round);
    return round;
  }

  /** The question on screen, after the thread switched between typing and options. */
  refresh(chatId: string): void {
    const found = this.open(chatId);
    if (!found) return;
    this.present(chatId, found.round);
    this.save(chatId, found.messageId, found.round);
  }

  /** Deleted facts leave the open rounds they were waiting in. */
  forget(factIds: ReadonlySet<string>): string[] {
    const touched: string[] = [];
    for (const chat of this.repo.listChats()) {
      const found = this.open(chat.id);
      if (!found?.round.items.some((i) => factIds.has(i.factId))) continue;
      const { round, messageId } = found;
      const gone = new Set(round.items.filter((i) => factIds.has(i.factId)).map((i) => i.id));
      round.items = round.items.filter((i) => !gone.has(i.id) || i.result);
      round.queue = round.queue.filter((q) => !gone.has(q.itemId));
      round.total = round.items.length;
      if (round.queue.length > 0) this.present(chat.id, round);
      else round.closed = "done";
      this.save(chat.id, messageId, round);
      if (round.closed) touched.push(chat.id);
    }
    return touched;
  }

  setDispute(chatId: string, attemptId: string, state: NonNullable<RecallResult["disputed"]>): void {
    for (const { messageId, round } of this.rounds(chatId)) {
      const item = round.items.find((i) => i.result?.attemptId === attemptId);
      if (!item) continue;
      item.result = { ...item.result!, disputed: state, ...(state === "counted" ? { outcome: "recalled" as const } : {}) };
      this.save(chatId, messageId, round);
      return;
    }
  }

  private present(chatId: string, round: RecallRound): void {
    const item = round.items.find((i) => i.id === round.queue[0]?.itemId);
    if (!item) return;
    item.askedAt = nowIso();
    delete item.choices;
    if (this.repo.studyPreferences(chatId).questionFormat !== "choices") return;
    const fact = this.repo.facts.fact(item.factId);
    if (!fact) return;
    const forward = item.direction === "forward";
    const others = shuffled(this.neighbours(fact)).map((f) => (forward ? f.answer : f.cue));
    const { answer, accepted } = wanted(fact, item.direction);
    const options = recallOptions(answer, accepted, forward ? [...fact.lookalikes, ...others] : others, fact.exact);
    if (options) item.choices = options;
  }

  /** The facts it's learned beside: same sets first, then anything that answers the same question. */
  private neighbours(fact: Fact): Fact[] {
    const ids = new Set(this.repo.facts.setsWith(fact.id).flatMap((s) => s.factIds));
    const beside = this.repo.facts.facts([...ids]).filter((f) => f.id !== fact.id && f.ask === fact.ask);
    return beside.length >= 3 ? beside : this.repo.facts.facts(this.repo.facts.allIds()).filter((f) => f.id !== fact.id && f.ask === fact.ask);
  }

  private belongsTo(fact: Fact, direction: RecallItem["direction"], text: string): string | null {
    const other = this.neighbours(fact).find((f) => accepts(text, wanted(f, direction).accepted, f.exact));
    return other ? (direction === "forward" ? other.cue : other.answer) : null;
  }

  private tutorWroteSince(chatId: string, at: string): boolean {
    return this.repo.messages(chatId).some((m) => m.role === "tutor" && m.createdAt > at && m.parts.some((p) => p.type === "text"));
  }

  private save(chatId: string, messageId: string, round: RecallRound): void {
    const message = this.repo.messages(chatId).find((m) => m.id === messageId);
    if (!message) return;
    this.repo.updateMessageParts(messageId, message.parts.map((p): MessagePart => (p.type === "recall" && p.round.id === round.id ? ({ type: "recall", round } satisfies RecallPart) : p)));
    this.changed(chatId);
  }

  private changed(chatId: string): void {
    this.emit({ type: "chat.changed", chatId });
  }
}
