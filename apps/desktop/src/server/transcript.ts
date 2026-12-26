import type { Card, MessagePart, ServerEvent } from "@lati/contracts";
import type { Repo } from "./repo.ts";

/** The one tutor message a job writes. A card is always its last part: text after it is dropped. */
export class Transcript {
  private messageId: string | null = null;
  private readonly parts: MessagePart[] = [];
  private held: string[] = [];
  private streaming = "";
  private unsent = false;
  private seenText = false;
  /** Characters of tutor text since this was last set to 0. */
  newText = 0;
  cardId: string | null = null;

  constructor(
    private readonly repo: Repo,
    private readonly emit: (event: ServerEvent) => void,
    private readonly chatId: string,
    private readonly jobId: string,
    private holding: boolean,
  ) {}

  get id(): string | null {
    return this.messageId;
  }

  get cards(): Card[] {
    return this.parts.flatMap((p) => (p.type === "card" ? [p.card] : []));
  }

  /** True when it's on screen. */
  delta(text: string): boolean {
    if (this.cardId) return false;
    this.streaming += text;
    if (this.holding) return false;
    this.open();
    if (!this.seenText) this.repo.insertJobEvent(this.chatId, this.jobId, "first_text");
    this.seenText = true;
    this.unsent = true;
    return true;
  }

  text(text: string): void {
    this.streaming = "";
    this.unsent = false;
    if (this.cardId) return;
    if (this.holding) this.held.push(text);
    else this.append({ type: "text", text });
  }

  card(card: Card): void {
    this.append({ type: "card", card });
    this.cardId = card.id;
  }

  sendDelta(): void {
    if (!this.unsent || this.cardId || !this.messageId) return;
    this.unsent = false;
    this.emit({ type: "chat.delta", chatId: this.chatId, messageId: this.messageId, partIndex: this.parts.length, text: this.streaming });
  }

  /** Text held so far is dropped; what follows is shown. */
  release(): void {
    this.held = [];
    this.holding = false;
  }

  hold(): void {
    this.holding = true;
  }

  showHeld(): void {
    for (const text of this.held) this.append({ type: "text", text }, false);
    this.held = [];
  }

  /** Marks where a turn starts. `keep` saves text still streaming when it ends; `discard` takes back all it wrote. */
  startTurn(): { keep(): void; discard(): void } {
    const from = this.parts.length;
    const heldFrom = this.held.length;
    this.streaming = "";
    this.unsent = false;
    return {
      keep: () => {
        if (this.streaming.trim()) this.text(this.streaming);
      },
      discard: () => this.discardFrom(from, heldFrom),
    };
  }

  private discardFrom(from: number, heldFrom: number): void {
    this.streaming = "";
    this.unsent = false;
    this.held.splice(heldFrom);
    if (!this.messageId) return;
    const dropped = this.parts.filter((p, i) => i >= from && p.type === "text");
    if (dropped.length === 0) this.emit({ type: "chat.delta", chatId: this.chatId, messageId: this.messageId, partIndex: this.parts.length, text: "" });
    for (const p of dropped) if (p.type === "text") this.newText = Math.max(0, this.newText - p.text.trim().length);
    const kept = this.parts.filter((p) => !dropped.includes(p));
    this.parts.splice(0, this.parts.length, ...kept);
    if (kept.length > 0) this.repo.updateMessageParts(this.messageId, this.parts);
    else {
      this.repo.deleteMessage(this.messageId);
      this.messageId = null;
    }
    this.emit({ type: "chat.changed", chatId: this.chatId });
  }

  private append(part: MessagePart, notify = true): void {
    const id = this.open();
    this.parts.push(part);
    if (part.type === "text") this.newText += part.text.trim().length;
    this.repo.updateMessageParts(id, this.parts);
    if (notify) this.emit({ type: "chat.changed", chatId: this.chatId });
  }

  private open(): string {
    return (this.messageId ??= this.repo.insertMessage(this.chatId, "tutor", [], this.jobId).id);
  }
}
