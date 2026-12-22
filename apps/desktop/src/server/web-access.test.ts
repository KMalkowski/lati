import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CODE_MS, REUSABLE_MS, SESSION_MS, WebAccess } from "./web-access.ts";

let dir: string;
let file: string;
let now: number;
const open = () => new WebAccess(file, () => now);
const wrong = (code: string) => (code === "00000000" ? "00000001" : "00000000");

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "lati-access-"));
  file = path.join(dir, "sessions.json");
  now = 1_000_000;
});
afterEach(() => rmSync(dir, { recursive: true }));

describe("one-time codes", () => {
  it("sign one browser in, once, and it stays signed in after a restart", () => {
    const access = open();
    const code = access.newCode();
    const token = access.signIn(`${code.slice(0, 4)} ${code.slice(4)}`)!;
    expect(token).toBeTruthy();
    expect(access.signIn(code)).toBeNull();
    expect(open().allows(token)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toContain(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    now += SESSION_MS;
    expect(open().allows(token)).toBe(false);
  });

  it("expire, are replaced by a newer one, and are cancelled by five wrong tries", () => {
    const access = open();
    expect(access.signIn("")).toBeNull();
    const old = access.newCode();
    now += CODE_MS;
    expect(access.signIn(old)).toBeNull();
    const code = access.newCode();
    for (let i = 0; i < 5; i++) expect(access.signIn(wrong(code))).toBeNull();
    expect(access.signIn(code)).toBeNull();
  });

  it("a reusable one signs in many browsers for 30 days, across restarts and wrong tries, until replaced", () => {
    const access = open();
    const code = access.newReusableCode();
    expect(readFileSync(file, "utf8")).not.toContain(code);
    for (let i = 0; i < 10; i++) expect(access.signIn("wrong")).toBeNull();
    const first = access.signIn(code)!;
    const later = open();
    expect(later.signIn(` ${code.slice(0, 4).toUpperCase()}-${code.slice(4)}`)).toBeTruthy();
    expect(later.allows(first)).toBe(true);
    expect(later.allows(code)).toBe(false);
    now += REUSABLE_MS;
    expect(later.signIn(code)).toBeNull();
    const old = later.newReusableCode();
    const fresh = later.newReusableCode();
    expect(later.signIn(old)).toBeNull();
    expect(later.signIn(fresh)).toBeTruthy();
    later.revokeAll();
    expect(later.signIn(fresh)).toBeNull();
  });

  it("signing everyone out ends sessions and the open code", () => {
    const access = open();
    const token = access.signIn(access.newCode())!;
    const code = access.newCode();
    access.revokeAll();
    expect(access.allows(token)).toBe(false);
    expect(access.signIn(code)).toBeNull();
    expect(access.allows("constructor")).toBe(false);
  });
});
