import { beforeEach, describe, expect, it } from "vitest";
import { b64, boxAad, createVaultKey, encryptBytes, encryptJson, seal, unseal } from "./crypto";
import { restoreInto } from "./io";
import type { Item } from "./model";
import { _reset, rows, snapshot } from "./store";
import { vault } from "./vault";

// The move from Selah, end to end: a transfer file written the way Selah writes one, opened here
// with the master password it was made under, and re-sealed under this vault's own key.

const selahItem = (over: Partial<Item> = {}): Item => ({
  kind: "login", title: "GTBank", fields: { username: "peter@example.com", password: "s3cret", url: "https://gtbank.com.ng" }, createdAt: 1_700_000_000_000, ...over,
});

async function selahExport(password: string, items: Item[], withFile = false) {
  const { key, record } = await createVaultKey(password);
  const rows = [];
  const files = [];
  for (const [i, item] of items.entries()) {
    let full = item;
    if (withFile && i === 0) {
      const enc = await encryptBytes(key, new TextEncoder().encode("photo bytes").buffer as ArrayBuffer);
      files.push({ driveId: "drive-abc", bytes: b64(enc.bytes) });
      full = { ...item, files: [{ id: "drive-abc", driveId: "drive-abc", iv: enc.iv, name: "passport.jpg", mime: "image/jpeg", size: 11 }] as Item["files"] };
    }
    const box = await encryptJson(key, full);
    rows.push({ id: `row-${i}`, iv: box.iv, data: box.data, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" });
  }
  return { app: "selah-vault", format: "kolo-transfer", v: 1, key: { ...record, hint: null }, items: rows, files };
}

async function openKoloVault(password: string) {
  const { key, record } = await createVaultKey(password);
  vault.rec = { ...record };
  vault.unlock(key);
  return key;
}

const openItem = (key: CryptoKey, id: string, box: string) => unseal<Item>(key, box, boxAad("items", id));

describe("restoring a Selah export", () => {
  beforeEach(() => { _reset({ items: {}, meta: {} }); vault.lock(); });

  it("opens with the Selah master password and re-seals under this vault's key", async () => {
    const file = await selahExport("the old selah password", [selahItem(), selahItem({ title: "NIN", kind: "identity", fields: { number: "12345678901" } })]);
    const koloKey = await openKoloVault("a different kolo password");

    const result = await restoreInto(file, "the old selah password");
    expect(result.items).toBe(2);

    const restored = await Promise.all(rows("items").map(r => openItem(koloKey, r.id, r.box!)));
    expect(restored.map(i => i.title).sort()).toEqual(["GTBank", "NIN"]);
    expect(restored.find(i => i.title === "GTBank")!.fields.password).toBe("s3cret");
  });

  it("turns down the wrong master password and writes nothing", async () => {
    const file = await selahExport("the old selah password", [selahItem()]);
    await openKoloVault("a different kolo password");
    await expect(restoreInto(file, "not the old password")).rejects.toThrow(/doesn't open/i);
    expect(rows("items")).toHaveLength(0);
  });

  it("carries a file across, re-encrypted, and queues it for this vault's Drive folder", async () => {
    const file = await selahExport("the old selah password", [selahItem()], true);
    const koloKey = await openKoloVault("a different kolo password");

    const result = await restoreInto(file, "the old selah password");
    expect(result.files).toBe(1);

    const item = await openItem(koloKey, rows("items")[0].id, rows("items")[0].box!);
    expect(item.files).toHaveLength(1);
    expect(item.files![0]).toMatchObject({ name: "passport.jpg", mime: "image/jpeg" });
    // A fresh id and a fresh IV: the bytes were re-sealed, not merely relabelled.
    expect(item.files![0].id).not.toBe("drive-abc");
    expect(item.files![0].iv).toBeTruthy();
    expect(item.files![0].key).toBeTruthy();        // and it now carries a key of its own
  });

  it("refuses a file that carries no vault key at all", async () => {
    await openKoloVault("a kolo password");
    await expect(restoreInto({ items: [] }, "anything")).rejects.toThrow(/doesn't carry a vault key/i);
  });

  it("won't restore into a locked vault", async () => {
    const file = await selahExport("the old selah password", [selahItem()]);
    await expect(restoreInto(file, "the old selah password")).rejects.toThrow(/Unlock/i);
  });

  it("leaves nothing readable in the store", async () => {
    const file = await selahExport("the old selah password", [selahItem()]);
    await openKoloVault("a kolo password");
    await restoreInto(file, "the old selah password");
    const dump = JSON.stringify(snapshot());
    expect(dump).not.toContain("s3cret");
    expect(dump).not.toContain("GTBank");
    expect(dump).not.toContain("peter@example.com");
  });

  it("round-trips a Kolo backup made with the same shape", async () => {
    const koloKey = await openKoloVault("a kolo password");
    const backup = {
      app: "kolo", format: "kolo-backup", v: 1,
      key: vault.rec!,
      items: [{ id: "items/one", box: await seal(koloKey, selahItem({ title: "From a backup" }), boxAad("items", "one")) }],
    };
    _reset({ items: {}, meta: {} });
    await restoreInto(backup, "a kolo password");
    const item = await openItem(koloKey, rows("items")[0].id, rows("items")[0].box!);
    expect(item.title).toBe("From a backup");
  });
});
