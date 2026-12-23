import { boxAad, decryptBytes, encryptBytes, importFileKey, newFileKey, unseal, uuid } from "./crypto";
import { createFile, download, trashFile } from "./drive";
import { idb } from "./idb";
import { saveItem } from "./items";
import { row } from "./store";
import type { Item, StoredFile } from "./model";
import { vault } from "./vault";

// Private photos, videos and documents. A file is encrypted on this device before it goes
// anywhere, and lands in Drive as "<random id>.bin" — no name, no preview, nothing to read.
// The real name, type and size are kept inside the sealed item, not on the file in Drive.
//
// Each file has a key of its own, and that key lives inside the sealed item. So the vault key can
// be rotated by re-sealing items alone: not one byte of any attachment has to be fetched, decrypted
// and uploaded again.

const LOCAL = (id: string) => `file:${id}`;
const QUEUE = "pending-files";
interface Pending { fileId: string; itemId: string }

const queue = async (): Promise<Pending[]> => (await idb.get<Pending[]>(QUEUE).catch(() => undefined)) ?? [];
const setQueue = (q: Pending[]) => idb.set(QUEUE, q).catch(() => {});

/** The largest file worth putting in a vault like this; bigger ones belong in Drive itself. */
export const MAX_FILE = 25 * 1024 * 1024;

/** Encrypts a file, keeps it on this device, and returns what to store in the item. */
export async function prepareFile(file: File): Promise<StoredFile> {
  if (!vault.key) throw new Error("The vault is locked");
  if (file.size > MAX_FILE) throw new Error(`${file.name} is larger than 25 MB`);
  const raw = newFileKey();
  const { iv, bytes } = await encryptBytes(await importFileKey(raw), await file.arrayBuffer());
  const id = uuid();
  await idb.setBlob(LOCAL(id), new Blob([bytes], { type: "application/octet-stream" }));
  return { id, key: raw, iv, name: file.name, mime: file.type || "application/octet-stream", size: file.size };
}

/** Lines a file up to be uploaded on the next sync. */
export async function queueUpload(itemId: string, fileId: string) {
  const q = await queue();
  if (!q.some(p => p.fileId === fileId)) await setQueue([...q, { fileId, itemId }]);
}

/** Called by sync: sends the encrypted blobs that haven't reached Drive yet. */
export async function uploadPending(folderId: string | undefined) {
  if (!folderId) return;
  const q = await queue();
  if (!q.length) return;
  const left: Pending[] = [];
  for (const p of q) {
    const blob = await idb.getBlob(LOCAL(p.fileId)).catch(() => undefined);
    if (!blob) continue;                                   // the item was deleted before it went up
    const item = await readItem(p.itemId);
    const sf = item?.files?.find(f => f.id === p.fileId);
    if (!item || !sf) continue;                            // ditto: nothing refers to it any more
    if (sf.driveId) continue;
    try {
      const made = await createFile(`${p.fileId}.bin`, folderId, blob, { kolo: "file" });
      await saveItem(p.itemId, { ...item, files: item.files!.map(f => (f.id === p.fileId ? { ...f, driveId: made.id } : f)) });
    } catch {
      left.push(p);                                         // try again next time
    }
  }
  await setQueue(left);
}

async function readItem(id: string): Promise<Item | null> {
  const key = vault.key;
  if (!key) return null;
  const r = row("items", id);
  if (!r?.box) return null;
  try { return await unseal<Item>(key, r.box, boxAad("items", id)); } catch { return null; }
}

/** The file itself, decrypted: from this device if it's here, otherwise from Drive. */
export async function fileBlob(f: StoredFile): Promise<Blob | null> {
  if (!vault.key) return null;
  let enc = await idb.getBlob(LOCAL(f.id)).catch(() => undefined);
  if (!enc && f.driveId) {
    enc = await (await download(f.driveId)).blob();
    await idb.setBlob(LOCAL(f.id), enc).catch(() => {});   // keep it for offline use
  }
  if (!enc) return null;
  const bytes = await enc.arrayBuffer();
  if (f.key) return new Blob([await decryptBytes(await importFileKey(f.key), f.iv, bytes)], { type: f.mime });
  // Written before per-file keys: try the vault key, then the ones it replaced.
  for (const k of vault.keys()) {
    try { return new Blob([await decryptBytes(k, f.iv, bytes)], { type: f.mime }); } catch { /* the next one */ }
  }
  return null;
}

/** Opens or downloads a file for the person looking at it. */
export async function saveFileToDisk(f: StoredFile) {
  const blob = await fileBlob(f);
  if (!blob) throw new Error("That file isn't on this device, and Drive couldn't be reached");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = f.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Removes a file from this device and from Drive. */
export async function forgetFile(f: StoredFile) {
  await idb.delBlob(LOCAL(f.id)).catch(() => {});
  const q = await queue();
  await setQueue(q.filter(p => p.fileId !== f.id));
  if (f.driveId) await trashFile(f.driveId).catch(() => {});
}

export const prettySize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
