import { type Collection, type DataSet, makeStamp, mergeData, setFields, slimTombstones } from "../../../src/lib/crdt";
import { type AnyKeyRecord, boxAad, seal, unseal, uuid } from "../../../src/lib/crypto";
import type { Item } from "../../../src/lib/model";
import { api } from "./auth";
import { sessionKey } from "./session";

// The extension keeps its own copy of the vault — the same sealed boxes, in extension storage —
// so it works with the web app closed, on a plane, in a tab that never visits GitHub Pages.
// It is a full client, not a remote control.

const DATA = "data";
const KEYREC = "keyrec";

export async function loadData(): Promise<DataSet> {
  const got = await api.storage.local.get(DATA);
  return (got[DATA] as DataSet) ?? { items: {} };
}
export const saveData = (data: DataSet) => api.storage.local.set({ [DATA]: data });

export async function keyRecord(): Promise<AnyKeyRecord | null> {
  const got = await api.storage.local.get(KEYREC);
  return (got[KEYREC] as AnyKeyRecord) ?? null;
}
export const setKeyRecord = (rec: AnyKeyRecord) => api.storage.local.set({ [KEYREC]: rec });

export async function device(): Promise<string> {
  const got = await api.storage.local.get("device");
  if (got.device) return got.device as string;
  const d = "x" + Array.from(crypto.getRandomValues(new Uint8Array(4)), x => (x % 36).toString(36)).join("");
  await api.storage.local.set({ device: d });
  return d;
}

export async function mergeIn(incoming: DataSet): Promise<number> {
  const base = await loadData();
  const { data, changed } = mergeData(base, incoming);
  if (changed.length) await saveData(data);
  return changed.length;
}

/** Everything the extension knows, ready to be written to its own file in Drive. */
export async function snapshotForUpload(): Promise<DataSet> {
  return slimTombstones(await loadData(), 30 * 86400_000);
}

export interface Entry { id: string; item: Item }

/** Every item, decrypted — only possible while the extension is unlocked. */
export async function items(): Promise<Entry[]> {
  const key = await sessionKey();
  if (!key) return [];
  const data = await loadData();
  const out: Entry[] = [];
  for (const [id, rec] of Object.entries(data.items ?? {})) {
    if (rec.f.deleted === true || typeof rec.f.box !== "string") continue;
    try { out.push({ id, item: await unseal<Item>(key, rec.f.box as string, boxAad("items", id)) }); } catch { /* another vault's box */ }
  }
  return out;
}

/** Writes an item back, sealed and stamped, exactly as the web app would. */
export async function saveItem(id: string | null, item: Item): Promise<string> {
  const key = await sessionKey();
  if (!key) throw new Error("The vault is locked");
  const data = await loadData();
  const coll: Collection = { ...(data.items ?? {}) };
  const rid = id ?? uuid();
  coll[rid] = setFields(coll[rid], rid, { box: await seal(key, item, boxAad("items", rid)) }, makeStamp(await device()));
  await saveData({ ...data, items: coll });
  await api.storage.local.set({ dirty: true });
  return rid;
}

export const markClean = () => api.storage.local.set({ dirty: false });
export async function isDirty() {
  const got = await api.storage.local.get("dirty");
  return got.dirty !== false;
}
