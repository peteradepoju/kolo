import { useSyncExternalStore } from "react";
import { type Collection, type DataSet, makeStamp, mergeData, setFields } from "./crdt";
import { idb } from "./idb";

// The vault as it is stored and synced: records whose contents are already ciphertext.
//
//   record = { id, f: { box: "<iv>.<ciphertext>", deleted?: true }, t: { a stamp per field } }
//
// This layer never needs the vault key, which is why Kolo can sync, back up and tidy up while
// it is locked — it only moves sealed boxes around. Merging is by stamp (crdt.ts), so a delete
// can't be undone by an older copy, and two devices editing different items never clash.

export const COLLECTIONS = ["items", "meta"] as const;
export type CollName = (typeof COLLECTIONS)[number];

export interface Row { id: string; box?: string; deleted?: boolean }

function deviceId(): string {
  try {
    let d = localStorage.getItem("kolo:device");
    if (!d) { d = Array.from(crypto.getRandomValues(new Uint8Array(5)), x => (x % 36).toString(36)).join(""); localStorage.setItem("kolo:device", d); }
    return d;
  } catch { return "tmp" + Math.random().toString(36).slice(2, 6); }
}
export const DEVICE = typeof localStorage === "undefined" ? "test" : deviceId();

let data: DataSet = {};
const versions: Record<string, number> = {};
let globalVersion = 0;
const listeners = new Set<() => void>();
const localChangeListeners = new Set<() => void>();
const dirty = new Set<string>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let ready = false;
const cache = new Map<string, { v: number; list: Row[] }>();

function emit(colls: Iterable<string>, local: boolean) {
  for (const c of colls) { versions[c] = (versions[c] ?? 0) + 1; dirty.add(c); }
  globalVersion++;
  if (!saveTimer) saveTimer = setTimeout(() => void flush(), 250);
  listeners.forEach(l => l());
  if (local) localChangeListeners.forEach(l => l());
}

export async function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const colls = [...dirty]; dirty.clear();
  await Promise.all(colls.map(c => idb.set(`data:${c}`, data[c] ?? {}).catch(() => {})));
}

export async function loadStore() {
  const loaded: DataSet = {};
  await Promise.all(COLLECTIONS.map(async c => { loaded[c] = (await idb.get<Collection>(`data:${c}`).catch(() => undefined)) ?? {}; }));
  data = mergeData(loaded, data).data;        // keep anything written while we were loading
  ready = true;
  emit(COLLECTIONS, false);
}
export const isReady = () => ready;

/** Every live row of a collection (deleted ones left out), newest change first. */
export function rows(coll: CollName): Row[] {
  const v = versions[coll] ?? 0;
  const hit = cache.get(coll);
  if (hit && hit.v === v) return hit.list;
  const list: Row[] = [];
  for (const r of Object.values(data[coll] ?? {})) {
    const row = { ...(r.f as object), id: r.id } as Row;
    if (!row.deleted) list.push(row);
  }
  cache.set(coll, { v, list });
  return list;
}

export const row = (coll: CollName, id: string) => rows(coll).find(r => r.id === id);

/** When each row last changed, for "edited 2 days ago" and for sorting. */
export function stampOf(coll: CollName, id: string): string {
  const r = data[coll]?.[id];
  return r ? (r.t.box ?? "") : "";
}

export function put(coll: CollName, id: string, patch: Partial<Row>, opts: { stamp?: string; local?: boolean } = {}) {
  const c = data[coll] ?? {};
  const rec = c[id];
  const changed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (k === "id" || v === undefined) continue;
    if (!rec || !(k in rec.f) || rec.f[k] !== v) changed[k] = v;
  }
  if (!Object.keys(changed).length) return;
  data = { ...data, [coll]: { ...c, [id]: setFields(rec, id, changed, opts.stamp ?? makeStamp(DEVICE)) } };
  emit([coll], opts.local !== false);
}

export const remove = (coll: CollName, id: string) => put(coll, id, { deleted: true });
export const restore = (coll: CollName, id: string) => put(coll, id, { deleted: false });

/** Everything, including deleted rows: what sync uploads. */
export const snapshot = (): DataSet => data;

/** Merges another device's copy in. Not a local change, so it doesn't mark us out of date. */
export function applyRemote(incoming: DataSet): number {
  const r = mergeData(data, incoming);
  if (!r.changed.length) return 0;
  data = r.data;
  emit(new Set(r.changed.map(x => x.coll)), false);
  return r.changed.length;
}

/** Replaces everything — used when you sign out, or restore a backup. */
export function replaceAll(next: DataSet) {
  data = next;
  emit(COLLECTIONS, true);
}

export const onLocalChange = (fn: () => void) => { localChangeListeners.add(fn); return () => { localChangeListeners.delete(fn); }; };
export const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const version = () => globalVersion;

export const useRows = (coll: CollName) => useSyncExternalStore(subscribe, () => rows(coll));
export const useVersion = () => useSyncExternalStore(subscribe, version);

/** For tests. */
export function _reset(d: DataSet = {}) {
  data = d;
  for (const c of COLLECTIONS) versions[c] = (versions[c] ?? 0) + 1;
  cache.clear();
  ready = true;
}
