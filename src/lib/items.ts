import { useEffect, useMemo, useState } from "react";
import { seal, unseal, uuid } from "./crypto";
import { DEFAULT_PREFS, HISTORY_MAX, type Item, type Prefs, SECRET_FIELD } from "./model";
import { put, remove, restore, row, rows, snapshot, stampOf, subscribe, useRows } from "./store";
import { useVault, vault } from "./vault";

// The vault with the lid off: items decrypted for as long as you are unlocked, and the one
// place that writes them back. Nothing here is kept once the vault locks.

export interface Entry { id: string; item: Item; stamp: string }

const plain = new Map<string, { stamp: string; item: Item }>();

function dropCache() { plain.clear(); }

/** Decrypts every item that isn't already decrypted at its current stamp. */
async function decryptAll(key: CryptoKey): Promise<Entry[]> {
  const out: Entry[] = [];
  for (const r of rows("items")) {
    if (!r.box) continue;
    const stamp = stampOf("items", r.id);
    const hit = plain.get(r.id);
    if (hit && hit.stamp === stamp) { out.push({ id: r.id, item: hit.item, stamp }); continue; }
    try {
      const item = await unseal<Item>(key, r.box);
      plain.set(r.id, { stamp, item });
      out.push({ id: r.id, item, stamp });
    } catch {
      // A box this key can't open: an item from another vault, or a half-written sync file.
    }
  }
  return out;
}

/** Every item, decrypted, or null while the vault is locked. */
export function useItems(): { items: Entry[] | null; loading: boolean } {
  const { key } = useVault();
  const list = useRows("items");
  const sig = useMemo(() => list.map(r => `${r.id}:${stampOf("items", r.id)}`).join("|"), [list]);
  const [items, setItems] = useState<Entry[] | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!key) { dropCache(); setItems(null); return; }
    let alive = true;
    setLoading(true);
    void decryptAll(key).then(next => { if (alive) { setItems(next); setLoading(false); } });
    return () => { alive = false; };
    // sig covers the rows that matter; `list` itself changes identity more often
  }, [key, sig]);
  return { items: key ? items : null, loading };
}

export function useItem(id: string | null | undefined): Item | null {
  const { items } = useItems();
  return (id && items?.find(e => e.id === id)?.item) || null;
}

/** Writes an item back, sealed. Keeps the old secret in its history when it changed. */
export async function saveItem(id: string | null, next: Item): Promise<string> {
  const key = vault.key;
  if (!key) throw new Error("The vault is locked");
  const item: Item = { ...next, fields: { ...next.fields } };
  const secretField = SECRET_FIELD[item.kind];
  if (id && secretField) {
    const before = plain.get(id)?.item;
    const old = before?.fields?.[secretField] ?? "";
    const now = item.fields[secretField] ?? "";
    if (old && now && old !== now) {
      item.history = [{ value: old, at: before?.changedAt ?? Date.now() }, ...(before?.history ?? [])].slice(0, HISTORY_MAX);
      item.changedAt = Date.now();
    } else if (!before?.changedAt && now) {
      item.changedAt = before?.createdAt ?? Date.now();
    }
  } else if (!id) {
    item.createdAt = Date.now();
    if (secretField && item.fields[secretField]) item.changedAt = Date.now();
  }
  const rid = id ?? uuid();
  put("items", rid, { box: await seal(key, item) });
  plain.set(rid, { stamp: stampOf("items", rid), item });
  return rid;
}

export const deleteItem = (id: string) => { plain.delete(id); remove("items", id); };
export const undeleteItem = (id: string) => restore("items", id);

/** Deleted items that can still be brought back (the box is kept until sync tidies it away). */
export async function deletedItems(): Promise<Entry[]> {
  const key = vault.key;
  if (!key) return [];
  const out: Entry[] = [];
  for (const [id, r] of Object.entries(snapshot().items ?? {})) {
    if (r.f.deleted !== true || typeof r.f.box !== "string") continue;
    try { out.push({ id, item: await unseal<Item>(key, r.f.box as string), stamp: r.t.box ?? "" }); } catch {}
  }
  return out;
}

// ── Preferences (synced, and encrypted like everything else) ───────────────
const PREFS_ID = "prefs";
let prefsCache: { stamp: string; prefs: Prefs } | null = null;

export function usePrefs(): { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => Promise<void> } {
  const { key } = useVault();
  const [prefs, setLocal] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    if (!key) { setLocal(DEFAULT_PREFS); return; }
    let alive = true;
    const read = () => {
      const r = row("meta", PREFS_ID);
      const stamp = stampOf("meta", PREFS_ID);
      if (!r?.box) { setLocal(DEFAULT_PREFS); return; }
      if (prefsCache?.stamp === stamp) { setLocal(prefsCache.prefs); return; }
      void unseal<Partial<Prefs>>(key, r.box)
        .then(p => { const full = { ...DEFAULT_PREFS, ...p }; prefsCache = { stamp, prefs: full }; if (alive) setLocal(full); })
        .catch(() => {});
    };
    read();
    const off = subscribe(read);
    return () => { alive = false; off(); };
  }, [key]);
  const setPrefs = async (patch: Partial<Prefs>) => {
    const key2 = vault.key;
    if (!key2) return;
    const next = { ...prefs, ...patch };
    prefsCache = null;
    put("meta", PREFS_ID, { box: await seal(key2, next) });
    setLocal(next);
  };
  return { prefs, setPrefs };
}

/** How old the secret on an item is, in days, or null when it has never been recorded. */
export function ageDays(item: Item): number | null {
  const at = item.changedAt ?? item.createdAt;
  return at ? Math.floor((Date.now() - at) / 86_400_000) : null;
}
