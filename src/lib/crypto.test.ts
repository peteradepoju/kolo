import { describe, expect, it } from "vitest";
import {
  createVaultKey, generatePassphrase, generatePassword, rewrapVaultKey, seal, strength, unlockVaultKey, unseal, unwrapKeyWith, wrapKeyWith,
} from "./crypto";

describe("the vault key", () => {
  it("opens with the right master password and not with a wrong one", async () => {
    const { key, record } = await createVaultKey("correct horse battery staple");
    const box = await seal(key, { hello: "world" });
    const again = await unlockVaultKey("correct horse battery staple", record);
    expect(await unseal(again, box)).toEqual({ hello: "world" });
    await expect(unlockVaultKey("correct horse battery stapl", record)).rejects.toBeTruthy();
  });

  it("keeps every item readable after the master password changes", async () => {
    const { key, record } = await createVaultKey("first password here");
    const box = await seal(key, { secret: "unchanged" });
    const next = await rewrapVaultKey("first password here", "second password here", record);
    const after = await unlockVaultKey("second password here", next);
    expect(await unseal(after, box)).toEqual({ secret: "unchanged" });
    await expect(unlockVaultKey("first password here", next)).rejects.toBeTruthy();
  });

  it("wraps the same key under a PIN without re-encrypting anything", async () => {
    const { key, record } = await createVaultKey("a long master password");
    const box = await seal(key, { n: 42 });
    const wrapped = await wrapKeyWith("123456", key, 1000);
    const viaPin = await unwrapKeyWith("123456", wrapped);
    expect(await unseal(viaPin, box)).toEqual({ n: 42 });
    await expect(unwrapKeyWith("123457", wrapped)).rejects.toBeTruthy();
    expect(record.iterations).toBe(600_000);
  });

  it("gives every sealed box its own IV, so the same value never looks the same twice", async () => {
    const { key } = await createVaultKey("another master password");
    const a = await seal(key, "same");
    const b = await seal(key, "same");
    expect(a).not.toEqual(b);
  });
});

describe("making up passwords", () => {
  it("is the length asked for and leaves out look-alike characters", () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword(24);
      expect(pw).toHaveLength(24);
      expect(pw).not.toMatch(/[lIO01]/);
    }
  });

  it("includes each kind of character that was asked for", () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword(12, { upper: true, digits: true, symbols: true });
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/\d/);
      expect(pw).toMatch(/[!@#$%^&*\-_=+?]/);
    }
  });

  it("leaves out what wasn't asked for", () => {
    const pw = generatePassword(30, { upper: false, digits: false, symbols: false });
    expect(pw).toMatch(/^[a-z]+$/);
  });

  it("builds a passphrase of the right shape", () => {
    const p = generatePassphrase(4, "-", true, true);
    const parts = p.split("-");
    expect(parts).toHaveLength(5);
    expect(parts[0][0]).toMatch(/[A-Z]/);
    expect(parts[4]).toMatch(/^\d\d$/);
  });

  it("doesn't repeat itself", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generatePassword(16)));
    expect(seen.size).toBe(200);
  });
});

describe("judging a password", () => {
  it("ranks the obvious ones low and long random ones high", () => {
    expect(strength("")).toBe(0);
    expect(strength("password1")).toBeLessThanOrEqual(1);
    expect(strength("aaaaaaaaaa")).toBeLessThanOrEqual(1);
    expect(strength(generatePassword(24))).toBe(4);
    expect(strength("Tr0ub4dor&3")).toBeGreaterThan(strength("123456"));
  });
});
