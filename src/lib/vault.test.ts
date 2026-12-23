import { beforeEach, describe, expect, it } from "vitest";
import { createVaultKey, type KeyRecord, rewrapVaultKey } from "./crypto";
import { vault } from "./vault";

// Rollback protection: Drive is yours, but it is also the one place an attacker (or a restored
// backup, or a sync gone wrong) could put an *older* key record back. The counter rises on every
// write, and a record that claims a lower one is never taken.

const fresh = async (password = "the master password") => (await createVaultKey(password)).record;

describe("taking a key record from Drive", () => {
  beforeEach(async () => { await vault.forgetDevice(); });

  it("takes one when the device has none", async () => {
    const remote = await fresh();
    expect(await vault.acceptRemote(remote)).toBe("taken");
    expect(vault.record?.counter).toBe(remote.counter);
  });

  it("takes a newer one", async () => {
    const first = await fresh();
    await vault.acceptRemote(first);
    const { key } = await createVaultKey("another");
    const newer: KeyRecord = await rewrapVaultKey(key, "a new master password", first);
    expect(newer.counter).toBeGreaterThan(first.counter);
    expect(await vault.acceptRemote(newer)).toBe("taken");
    expect(vault.record?.counter).toBe(newer.counter);
  });

  it("refuses an older one, so a password you changed cannot come back", async () => {
    const first = await fresh();
    const { key } = await createVaultKey("another");
    const newer = await rewrapVaultKey(key, "a new master password", first);
    await vault.acceptRemote(newer);
    expect(await vault.acceptRemote(first)).toBe("stale");
    expect(vault.record?.counter).toBe(newer.counter);
  });

  it("does nothing when it is the copy the device already has", async () => {
    const rec = await fresh();
    await vault.acceptRemote(rec);
    expect(await vault.acceptRemote(rec)).toBe("same");
  });

  it("refuses a legacy record once a v2 one is in place", async () => {
    const rec = await fresh();
    await vault.acceptRemote(rec);
    const legacy = { salt: "c2FsdA==", iterations: 600_000, iv: "aXY=", wrapped_key: "a2V5" };
    expect(await vault.acceptRemote(legacy)).toBe("stale");
    expect(vault.record?.counter).toBe(rec.counter);
  });

  it("locks the vault when the key itself was replaced elsewhere", async () => {
    const rec = await fresh();
    await vault.acceptRemote(rec);
    const { key } = await createVaultKey("x");
    vault.unlock(key);
    expect(vault.unlocked).toBe(true);
    await vault.acceptRemote({ ...rec, rotation: rec.rotation + 1, counter: rec.counter + 1 });
    expect(vault.unlocked).toBe(false);    // the key in memory is no longer the vault's key
  });
});
