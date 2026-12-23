import { b64, unb64, unlockVaultKey } from "../../../src/lib/crypto";
import { setKeyRecord } from "./store";
import { api } from "./auth";
import { keyRecord } from "./store";

// Where the unlocked key lives while the extension is open.
//
// Manifest V3 stops the background worker whenever it feels like it, so a key held in a variable
// would vanish mid-task. It goes in session storage instead, which the browser keeps in memory
// only: it is never written to disk, it is gone when the browser closes, and content scripts
// cannot read it. An alarm clears it after the idle timeout, exactly like the web app.

const SESSION_KEY = "vaultKey";
export const DEFAULT_LOCK_MINUTES = 15;

export async function sessionKey(): Promise<CryptoKey | null> {
  const got = await api.storage.session.get(SESSION_KEY);
  const raw = got[SESSION_KEY] as string | undefined;
  if (!raw) return null;
  try {
    return await crypto.subtle.importKey("raw", unb64(raw) as unknown as BufferSource, "AES-GCM", true, ["encrypt", "decrypt"]);
  } catch { return null; }
}

export async function unlock(password: string): Promise<void> {
  const rec = await keyRecord();
  if (!rec) throw new Error("This browser hasn't got your vault yet — connect Google first");
  const { key, upgrade } = await unlockVaultKey(password, rec).catch(() => { throw new Error("That master password doesn't open this vault"); });
  // A vault still on the old PBKDF2 scheme moves to Argon2id here too, so whichever client opens
  // it first does the upgrade and the other picks the new record up on its next sync.
  if (upgrade) await setKeyRecord(upgrade);
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  await api.storage.session.set({ [SESSION_KEY]: b64(raw) });
  raw.fill(0);
  await touch();
}

export async function lock(): Promise<void> {
  await api.storage.session.remove(SESSION_KEY);
  await api.alarms.clear("lock");
}

export const isUnlocked = async () => !!(await sessionKey());

export async function lockMinutes(): Promise<number> {
  const got = await api.storage.local.get("lockMinutes");
  return typeof got.lockMinutes === "number" ? got.lockMinutes : DEFAULT_LOCK_MINUTES;
}
export const setLockMinutes = (m: number) => api.storage.local.set({ lockMinutes: m });

/** Pushes the auto-lock back; called whenever you actually use the extension. */
export async function touch() {
  const m = await lockMinutes();
  await api.alarms.clear("lock");
  if (m > 0) api.alarms.create("lock", { delayInMinutes: m });
}
