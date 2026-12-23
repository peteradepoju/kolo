import { useSyncExternalStore } from "react";
import { type DataSet, slimTombstones } from "./crdt";
import { createFile, download, ensureFolder, findFiles, trashFile, updateFile } from "./drive";
import { AuthNeeded, googleState, hasToken, isConnected, resumeOnNextTap } from "./google";
import { type AnyKeyRecord, isLegacy } from "./crypto";
import { applyRemote, DEVICE, flush, onLocalChange, snapshot } from "./store";
import { keyClean, keyDirty, vault } from "./vault";
import { uploadPending } from "./files";

// Drive sync. Your Drive gets a Kolo folder with three things in it:
//
//   Kolo/vault-key.json        the wrapped vault key — useless without your master password
//   Kolo/sync/device-<id>.json this device's copy of every item, as ciphertext
//   Kolo/files/<id>.bin        your attachments, each encrypted on its own
//
// Only one device ever writes a given device file, so two devices can never overwrite each other;
// merging is by stamp, item by item (crdt.ts). Because every box is already sealed, sync works
// perfectly well while the vault is locked: it moves ciphertext and never needs your key.
// Files belonging to devices not seen for 60 days are removed once this device has their contents.

export type SyncStatus = "off" | "syncing" | "synced" | "paused" | "offline" | "error";
interface SyncState { status: SyncStatus; at: number | null; error: string | null; folder: string | null; detail: string }
let st: SyncState = { status: "off", at: null, error: null, folder: null, detail: "" };
const subs = new Set<() => void>();
const set = (p: Partial<SyncState>) => { st = { ...st, ...p }; subs.forEach(f => f()); };
export const useSync = () => useSyncExternalStore(cb => { subs.add(cb); return () => subs.delete(cb); }, () => st);
export const syncState = () => st;

interface Meta { account: string; root?: string; syncDir?: string; filesDir?: string; keyFile?: string; mine?: string; seen: Record<string, string>; uploadedAt?: number }
const metaKey = "kolo:sync:meta";
function loadMeta(): Meta {
  const email = googleState().account?.email ?? "";
  try { const m = JSON.parse(localStorage.getItem(metaKey) ?? "null") as Meta | null; if (m && m.account === email) return m; } catch {}
  return { account: email, seen: {} };
}
const saveMeta = (m: Meta) => { try { localStorage.setItem(metaKey, JSON.stringify(m)); } catch {} };
export function forgetSyncMeta() { try { localStorage.removeItem(metaKey); } catch {} }

let dirty = (() => { try { return localStorage.getItem("kolo:sync:dirty") !== "0"; } catch { return true; } })();
const setDirty = (v: boolean) => { dirty = v; try { localStorage.setItem("kolo:sync:dirty", v ? "1" : "0"); } catch {} };

const STALE_MS = 60 * 86400_000;
const KEY_NAME = "vault-key.json";

/** True when Drive holds a vault for this account — what a brand-new device needs to know. */
export async function remoteKeyRecord(): Promise<AnyKeyRecord | null> {
  const m = loadMeta();
  if (!m.root) m.root = await ensureFolder("Kolo", null, "root");
  const found = await findFiles(`'${m.root}' in parents and name='${KEY_NAME}' and trashed=false`);
  if (!found.length) { saveMeta(m); return null; }
  m.keyFile = found[0].id;
  saveMeta(m);
  try { return (await (await download(found[0].id)).json()) as AnyKeyRecord; } catch { return null; }
}

async function syncKeyRecord(m: Meta) {
  // Always look, so a key changed or rotated on another device reaches this one. The record is
  // only taken when its counter is at least this device's: an older copy — a restored backup, a
  // tampered file — cannot put a retired key or an old password back in charge (vault.ts).
  const remote = await remoteKeyRecord();
  if (remote) {
    const carries = isLegacy(remote) ? !!remote.wrapped_key : !!remote.main?.wrapped_key;
    if (carries) {
      const what = await vault.acceptRemote(remote);
      if (what === "taken") keyClean();
      if (what === "stale") set({ detail: "Drive holds an older key record; this device's is newer" });
    }
  }
  if (!vault.rec) return;
  if (!keyDirty()) return;
  const body = new Blob([JSON.stringify(vault.rec, null, 2)], { type: "application/json" });
  if (!m.keyFile) {
    const found = await findFiles(`'${m.root}' in parents and name='${KEY_NAME}' and trashed=false`);
    m.keyFile = found[0]?.id;
  }
  if (m.keyFile) await updateFile(m.keyFile, body);
  else m.keyFile = (await createFile(KEY_NAME, m.root!, body, { kolo: "key" })).id;
  keyClean();
}

async function driveSync() {
  const m = loadMeta();
  if (!m.root) m.root = await ensureFolder("Kolo", null, "root");
  if (!m.syncDir) m.syncDir = await ensureFolder("sync", m.root, "sync");
  if (!m.filesDir) m.filesDir = await ensureFolder("files", m.root, "files");
  set({ folder: m.root });

  await syncKeyRecord(m);

  const files = await findFiles(`'${m.syncDir}' in parents and trashed=false`);
  const myName = `device-${DEVICE}.json`;
  m.mine = files.find(f => f.name === myName)?.id;

  let pulled = 0;
  for (const f of files) {
    if (f.name === myName || !f.name.startsWith("device-")) continue;
    if (m.seen[f.id] === f.modifiedTime) continue;
    try {
      const j = (await (await download(f.id)).json()) as { data?: DataSet };
      if (j?.data) pulled += applyRemote(j.data);
      m.seen[f.id] = f.modifiedTime;
    } catch (e) { if (e instanceof AuthNeeded) throw e; /* one broken file shouldn't stop the rest */ }
  }
  for (const id of Object.keys(m.seen)) if (!files.some(f => f.id === id)) delete m.seen[id];

  const needUpload = dirty || !m.mine || (pulled > 0 && (!m.uploadedAt || Date.now() - m.uploadedAt > 86400_000));
  if (needUpload) {
    const v = localVersion;
    const body = new Blob([JSON.stringify({ app: "kolo", v: 1, device: DEVICE, at: new Date().toISOString(), data: slimTombstones(snapshot(), 30 * 86400_000) })], { type: "application/json" });
    if (m.mine) await updateFile(m.mine, body);
    else m.mine = (await createFile(myName, m.syncDir, body, { kolo: "device", device: DEVICE })).id;
    m.uploadedAt = Date.now();
    if (v === localVersion) setDirty(false);
    // This device's file now holds everything, so files from devices long gone can go.
    for (const f of files) {
      if (f.id === m.mine || !f.name.startsWith("device-")) continue;
      if (Date.now() - Date.parse(f.modifiedTime) > STALE_MS && m.seen[f.id] === f.modifiedTime) {
        await trashFile(f.id).catch(() => {});
        delete m.seen[f.id];
      }
    }
  }
  saveMeta(m);
  // Attachments need the key (their names and IVs live inside sealed items), so only when unlocked.
  if (vault.key) await uploadPending(m.filesDir);
}

export const filesFolder = () => loadMeta().filesDir ?? null;
export const rootFolder = () => loadMeta().root ?? null;

let localVersion = 0;
onLocalChange(() => { localVersion++; setDirty(true); });
let running: Promise<void> | null = null;
let again = false;

export function syncNow(): Promise<void> {
  if (running) { again = true; return running; }
  running = (async () => {
    do { again = false; await runOnce(); } while (again);
  })().finally(() => { running = null; });
  return running;
}

async function runOnce() {
  if (!isConnected()) { set({ status: "off" }); return; }
  if (!navigator.onLine) { set({ status: "offline" }); return; }
  if (!hasToken()) { set({ status: "paused" }); if (autoResume()) resumeOnNextTap(() => void syncNow()); return; }
  set({ status: "syncing", error: null });
  try {
    await flush();
    await driveSync();
    set({ status: "synced", at: Date.now(), detail: "" });
  } catch (e) {
    if (e instanceof AuthNeeded) { set({ status: "paused", detail: "" }); if (autoResume()) resumeOnNextTap(() => void syncNow()); return; }
    if (!navigator.onLine) { set({ status: "offline", detail: "" }); return; }
    console.error(e);
    set({ status: "error", error: (e as Error).message?.slice(0, 300) ?? "Sync failed", detail: "" });
  }
}

export const autoResume = () => { try { return localStorage.getItem("kolo:autoResume") !== "0"; } catch { return true; } };
export const setAutoResume = (v: boolean) => { try { localStorage.setItem("kolo:autoResume", v ? "1" : "0"); } catch {} };

let started = false;
export function startSync() {
  if (started) return;
  started = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  onLocalChange(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void syncNow(), 2500);
  });
  window.addEventListener("online", () => void syncNow());
  window.addEventListener("offline", () => set({ status: "offline" }));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void syncNow(); });
  setInterval(() => { if (document.visibilityState === "visible") void syncNow(); }, 60_000);
  void syncNow();
}
