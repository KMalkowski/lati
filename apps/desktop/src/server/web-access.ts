import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CODE_MS = 10 * 60 * 1000;
const MAX_TRIES = 5;
export const REUSABLE_MS = 30 * 24 * 60 * 60 * 1000;
/** Letters and digits that can't be mistaken for each other. */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** Marks the reusable code's entry among the stored sessions. No session's key (a bare hash) starts with it. */
const REUSABLE = "code:";
export const SESSION_MS = 180 * 24 * 60 * 60 * 1000;

const hash = (value: string): string => createHash("sha256").update(value).digest("hex");

/**
 * Who may use Lati from other devices. A code, made on this computer, signs a browser in; the browser then holds a
 * session token. Only hashes of the tokens and of the reusable code are stored, so the file can't be used to sign in.
 */
export class WebAccess {
  private code: { hash: string; expires: number; tries: number } | null = null;
  private sessions: Record<string, number>;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    try {
      this.sessions = JSON.parse(readFileSync(file, "utf8")) as Record<string, number>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.sessions = {};
    }
  }

  /** A new code: works once, for ten minutes, and replaces the one before it. */
  newCode(): string {
    const code = String(randomInt(100_000_000)).padStart(8, "0");
    this.code = { hash: hash(code), expires: this.now() + CODE_MS, tries: 0 };
    return code;
  }

  /**
   * A code that works any number of times for 30 days, and replaces the reusable one before it. It's long enough
   * (about 59 bits) that guessing is hopeless, so wrong tries don't cancel it: otherwise anyone could.
   */
  newReusableCode(): string {
    const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
    const rest = Object.entries(this.sessions).filter(([key]) => !key.startsWith(REUSABLE));
    this.save({ ...Object.fromEntries(rest), [REUSABLE + hash(code)]: this.now() + REUSABLE_MS });
    return code;
  }

  /** A session token for a right code, or null. Five wrong tries cancel the one-time code. */
  signIn(raw: string): string | null {
    const input = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
    const reusable = REUSABLE + hash(input);
    if (Object.hasOwn(this.sessions, reusable) && this.sessions[reusable]! > this.now()) return this.newSession();
    const code = this.code;
    if (!code) return null;
    if (this.now() >= code.expires) {
      this.code = null;
      return null;
    }
    if (!timingSafeEqual(Buffer.from(hash(input)), Buffer.from(code.hash))) {
      if (++code.tries >= MAX_TRIES) this.code = null;
      return null;
    }
    this.code = null;
    return this.newSession();
  }

  private newSession(): string {
    const token = randomBytes(32).toString("base64url");
    const live = Object.entries(this.sessions).filter(([, expires]) => expires > this.now());
    this.save({ ...Object.fromEntries(live), [hash(token)]: this.now() + SESSION_MS });
    return token;
  }

  allows(token: string | null): boolean {
    if (!token) return false;
    const key = hash(token);
    return Object.hasOwn(this.sessions, key) && this.sessions[key]! > this.now();
  }

  /** Signs every device out, and cancels every code. */
  revokeAll(): void {
    this.code = null;
    this.save({});
  }

  private save(sessions: Record<string, number>): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(sessions), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
    this.sessions = sessions;
  }
}
