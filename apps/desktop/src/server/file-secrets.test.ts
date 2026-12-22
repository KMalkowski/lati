import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { fileSecrets } from "./file-secrets.ts";

it("reads back what it encrypted, after a restart too, with a key only the user can read", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "lati-secrets-"));
  try {
    const file = path.join(dir, "lati", "secret.key");
    const stored = await fileSecrets(file).encrypt("tökén");
    expect(stored).not.toContain("tökén");
    expect(await fileSecrets(file).decrypt(stored)).toBe("tökén");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await expect(fileSecrets(path.join(dir, "other.key")).decrypt(stored)).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
