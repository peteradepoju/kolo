import { describe, expect, it } from "vitest";
import {
  addRecovery, boxAad, createVaultKey, generatePassphrase, generatePassword, importFileKey, isLegacy,
  newFileKey, newRecoveryKey, openKeyring, parseRecoveryKey, rewrapVaultKey, rotateVaultKey, seal,
  strength, unlockVaultKey, unlockWithRecovery, unseal, unwrapKeyWith, wrapKeyWith, b64,
} from "./crypto";

// Argon2id costs 64 MiB a go on purpose, so these tests keep the number of derivations down.

describe("the vault key", () => {
  it("opens with the right master password and not with a wrong one", async () => {
    const { key, record } = await createVaultKey("correct horse battery staple");
    expect(record.main.kdf.kind).toBe("argon2id");
    expect(record.counter).toBe(1);
    const box = await seal(key, { hello: "world" }, boxAad("items", "a"));
    const { key: again } = await unlockVaultKey("correct horse battery staple", record);
    expect(await unseal(again, box, boxAad("items", "a"))).toEqual({ hello: "world" });
    await expect(unlockVaultKey("correct horse battery stapl", record)).rejects.toThrow(/doesn't open/i);
  });

  it("upgrades a vault made under the old PBKDF2 scheme, keeping every item readable", async () => {
    // A record in the shape Kolo wrote before Argon2id, made the way that code made it.
    const legacyKey = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", true, ["encrypt", "decrypt"]);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode("the old password"), "PBKDF2", false, ["deriveKey"]);
    const kek = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 1000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, await crypto.subtle.exportKey("raw", legacyKey));
    const legacy = { salt: b64(salt), iterations: 1000, iv: b64(iv), wrapped_key: b64(wrapped), hint: "old one" };
    expect(isLegacy(legacy)).toBe(true);

    const box = await seal(legacyKey, { secret: "kept" }, boxAad("items", "x"));
    const { key, upgrade } = await unlockVaultKey("the old password", legacy);
    expect(upgrade?.main.kdf.kind).toBe("argon2id");
    expect(upgrade?.v).toBe(2);
    expect(await unseal(key, box, boxAad("items", "x"))).toEqual({ secret: "kept" });
    // And the upgraded record opens with the same password.
    const { key: viaNew } = await unlockVaultKey("the old password", upgrade!);
    expect(await unseal(viaNew, box, boxAad("items", "x"))).toEqual({ secret: "kept" });
  });

  it("keeps every item readable after the master password changes, and raises the counter", async () => {
    const { key, record } = await createVaultKey("first password here");
    const box = await seal(key, { secret: "unchanged" }, boxAad("items", "a"));
    const next = await rewrapVaultKey(key, "second password here", record);
    expect(next.counter).toBe(record.counter + 1);
    const { key: after } = await unlockVaultKey("second password here", next);
    expect(await unseal(after, box, boxAad("items", "a"))).toEqual({ secret: "unchanged" });
    await expect(unlockVaultKey("first password here", next)).rejects.toThrow();
  });
});

describe("sealed boxes", () => {
  it("refuses a box moved onto another record", async () => {
    const { key } = await createVaultKey("a long master password");
    const box = await seal(key, { password: "bank" }, boxAad("items", "bank-entry"));
    expect(await unseal(key, box, boxAad("items", "bank-entry"))).toEqual({ password: "bank" });
    // Someone with write access to Drive swaps the ciphertext onto a different item.
    await expect(unseal(key, box, boxAad("items", "some-other-entry"))).rejects.toThrow();
    await expect(unseal(key, box, boxAad("meta", "bank-entry"))).rejects.toThrow();
  });

  it("hides how long an item is, within 256 bytes", async () => {
    const { key } = await createVaultKey("another master password");
    const short = await seal(key, { a: "x" }, boxAad("items", "a"));
    const longer = await seal(key, { a: "x".repeat(100) }, boxAad("items", "a"));
    expect(short.length).toBe(longer.length);
    const much = await seal(key, { a: "x".repeat(400) }, boxAad("items", "a"));
    expect(much.length).toBeGreaterThan(short.length);
  });

  it("still opens boxes written before binding and padding arrived", async () => {
    const { key } = await createVaultKey("yet another master password");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify({ old: true })));
    expect(await unseal(key, `${b64(iv)}.${b64(data)}`, boxAad("items", "whatever"))).toEqual({ old: true });
  });

  it("gives every box its own IV, so the same value never looks the same twice", async () => {
    const { key } = await createVaultKey("one more master password");
    expect(await seal(key, "same", boxAad("items", "a"))).not.toEqual(await seal(key, "same", boxAad("items", "a")));
  });
});

describe("rotating the vault key", () => {
  it("replaces the key, keeps the old one for old files, and counts the rotation", async () => {
    const { key, record } = await createVaultKey("the master password");
    const beforeBox = await seal(key, { n: 1 }, boxAad("items", "a"));

    const { key: fresh, record: rotated } = await rotateVaultKey("the master password", key, record);
    expect(rotated.rotation).toBe(1);
    expect(rotated.counter).toBe(record.counter + 1);
    expect(rotated.recovery).toBeUndefined();

    // The new key opens nothing sealed under the old one...
    await expect(unseal(fresh, beforeBox, boxAad("items", "a"))).rejects.toThrow();
    // ...but the retired key travels in the keyring, so old files still open.
    const [previous] = await openKeyring(rotated, fresh);
    expect(await unseal(previous, beforeBox, boxAad("items", "a"))).toEqual({ n: 1 });

    const { key: viaPassword } = await unlockVaultKey("the master password", rotated);
    const afterBox = await seal(viaPassword, { n: 2 }, boxAad("items", "b"));
    expect(await unseal(fresh, afterBox, boxAad("items", "b"))).toEqual({ n: 2 });
  });
});

describe("the recovery kit", () => {
  it("opens the vault without the master password", async () => {
    const { key, record } = await createVaultKey("a password about to be forgotten");
    const box = await seal(key, { treasure: true }, boxAad("items", "a"));
    const { record: withKit, display } = await addRecovery(key, record);
    expect(display.startsWith("KOLO-")).toBe(true);
    expect(withKit.counter).toBe(record.counter + 1);

    const viaKit = await unlockWithRecovery(display, withKit);
    expect(await unseal(viaKit, box, boxAad("items", "a"))).toEqual({ treasure: true });
  });

  it("forgives spacing, case and the usual transcription slips", async () => {
    const { key, record } = await createVaultKey("another forgotten password");
    const { record: withKit, display } = await addRecovery(key, record);
    const mangled = display.toLowerCase().replace(/-/g, " ").replace(/0/g, "O").replace(/1/g, "l");
    expect(await unlockWithRecovery(mangled, withKit)).toBeTruthy();
  });

  it("turns down a key that isn't the one, and a vault with no kit", async () => {
    const { key, record } = await createVaultKey("the password");
    const { record: withKit } = await addRecovery(key, record);
    await expect(unlockWithRecovery(newRecoveryKey().display, withKit)).rejects.toThrow(/doesn't open/i);
    await expect(unlockWithRecovery("not a key at all", withKit)).rejects.toThrow(/doesn't look like/i);
    await expect(unlockWithRecovery(newRecoveryKey().display, record)).rejects.toThrow(/no recovery kit/i);
  });

  it("round-trips its own encoding", () => {
    for (let i = 0; i < 20; i++) {
      const { bytes, display } = newRecoveryKey();
      expect([...(parseRecoveryKey(display) ?? [])]).toEqual([...bytes]);
    }
    expect(parseRecoveryKey("KOLO-TOO-SHORT")).toBeNull();
  });
});

describe("files", () => {
  it("gives each file its own key, so the vault key can be rotated without touching them", async () => {
    const raw = newFileKey();
    const fileKey = await importFileKey(raw);
    const box = await seal(fileKey, { bytes: "stand-in" });
    expect(await unseal(await importFileKey(raw), box)).toEqual({ bytes: "stand-in" });
    expect(newFileKey()).not.toBe(raw);
  });
});

describe("the quick PIN", () => {
  it("wraps the same key and is memory-hard, so stolen storage is not a free guess", async () => {
    const { key } = await createVaultKey("the master password");
    const box = await seal(key, { n: 42 }, boxAad("items", "a"));
    const wrapped = await wrapKeyWith("123456", key);
    expect(wrapped.kdf.kind).toBe("argon2id");
    expect(wrapped.kdf.memKiB).toBeGreaterThanOrEqual(65_536);
    const viaPin = await unwrapKeyWith("123456", wrapped);
    expect(await unseal(viaPin, box, boxAad("items", "a"))).toEqual({ n: 42 });
    await expect(unwrapKeyWith("123457", wrapped)).rejects.toThrow();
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
    expect(generatePassword(30, { upper: false, digits: false, symbols: false })).toMatch(/^[a-z]+$/);
  });

  it("builds a passphrase of the right shape", () => {
    const parts = generatePassphrase(4, "-", true, true).split("-");
    expect(parts).toHaveLength(5);
    expect(parts[0][0]).toMatch(/[A-Z]/);
    expect(parts[4]).toMatch(/^\d\d$/);
  });

  it("doesn't repeat itself", () => {
    expect(new Set(Array.from({ length: 200 }, () => generatePassword(16))).size).toBe(200);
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
