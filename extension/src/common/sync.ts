import type { DataSet } from "../../../src/lib/crdt";
import type { KeyRecord } from "../../../src/lib/crypto";
import { api, NeedsSignIn } from "./auth";
import { createFile, download, ensureFolder, findFiles, updateFile } from "./drive";
import { device, isDirty, markClean, mergeIn, setKeyRecord, snapshotForUpload } from "./store";

// The same folder, the same file names and the same merge as the web app — the extension is just
// another device. Everything it sends and receives is already sealed, so it syncs whether or not
// the vault happens to be unlocked.

const KEY_NAME = "vault-key.json";
interface Meta { root?: string; syncDir?: string; mine?: string; seen: Record<string, string> }

async function meta(): Promise<Meta> {
  const got = await api.storage.local.get("syncMeta");
  return (got.syncMeta as Meta) ?? { seen: {} };
}
const setMeta = (m: Meta) => api.storage.local.set({ syncMeta: m });

export interface SyncResult { ok: boolean; reason?: string; at?: number }

export async function sync(interactive = false): Promise<SyncResult> {
  try {
    const m = await meta();
    if (!m.root) m.root = await ensureFolder("Kolo", null, "root");
    if (!m.syncDir) m.syncDir = await ensureFolder("sync", m.root, "sync");

    // The wrapped key: this browser needs it before it can be unlocked at all.
    const keyFiles = await findFiles(`'${m.root}' in parents and name='${KEY_NAME}' and trashed=false`);
    if (keyFiles.length) {
      try {
        const rec = (await (await download(keyFiles[0].id)).json()) as KeyRecord;
        if (rec?.wrapped_key) await setKeyRecord(rec);
      } catch { /* a half-written file; next time */ }
    }

    const dev = await device();
    const myName = `device-ext-${dev}.json`;
    const files = await findFiles(`'${m.syncDir}' in parents and trashed=false`);
    m.mine = files.find(f => f.name === myName)?.id;

    for (const f of files) {
      if (f.name === myName || !f.name.startsWith("device-")) continue;
      if (m.seen[f.id] === f.modifiedTime) continue;
      try {
        const j = (await (await download(f.id)).json()) as { data?: DataSet };
        if (j?.data) await mergeIn(j.data);
        m.seen[f.id] = f.modifiedTime;
      } catch { /* skip a file we can't read */ }
    }
    for (const id of Object.keys(m.seen)) if (!files.some(f => f.id === id)) delete m.seen[id];

    if (await isDirty() || !m.mine) {
      const body = new Blob([JSON.stringify({ app: "kolo", v: 1, device: `ext-${dev}`, at: new Date().toISOString(), data: await snapshotForUpload() })], { type: "application/json" });
      if (m.mine) await updateFile(m.mine, body);
      else m.mine = (await createFile(myName, m.syncDir, body, { kolo: "device", device: `ext-${dev}` })).id;
      await markClean();
    }
    await setMeta(m);
    await api.storage.local.set({ syncedAt: Date.now() });
    return { ok: true, at: Date.now() };
  } catch (e) {
    if (e instanceof NeedsSignIn) {
      if (interactive) return { ok: false, reason: "Sign in to Google to sync this browser" };
      return { ok: false, reason: "signin" };
    }
    return { ok: false, reason: (e as Error).message };
  }
}
