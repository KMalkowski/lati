import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AppHost } from "./app.ts";

/**
 * Secrets for a Lati running without Electron's Keychain access: AES-256-GCM, with a key only this user can read, kept
 * away from the database. A copied database or backup doesn't give the token away; someone with this user's files does
 * have it.
 */
export function fileSecrets(keyFile: string): NonNullable<AppHost["secrets"]> {
  const key = (): Buffer => {
    try {
      return readFileSync(keyFile);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
      const fresh = randomBytes(32);
      writeFileSync(keyFile, fresh, { mode: 0o600, flag: "wx" });
      return fresh;
    }
  };
  return {
    encrypt: async (plain) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key(), iv);
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
    },
    decrypt: async (stored) => {
      const raw = Buffer.from(stored, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    },
  };
}
