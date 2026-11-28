import { useSyncExternalStore } from "react";
import { createVaultKey, type KeyRecord, rewrapVaultKey, unlockVaultKey, unwrapKeyWith, type WrappedKey, wrapKeyWith, b64 } from "./crypto";
import { idb } from "./idb";

// The lock on the front door.
//
// The unlocked vault key lives only in this tab's memory: it is dropped when you lock, after your
// idle timeout, a minute after the app goes into the background, and on every reload. It is never
// written to disk, and there is no way to read it out of here from another site or another tab.
//
// The wrapped key (useless without the master password) is kept on the device so the vault opens
// offline, and in your Drive so a new device only needs the master password.

const KEY_REC = "keyrec";
const SHORTCUTS = "shortcuts";
const PRF_SALT = new TextEncoder().encode("kolo/unlock/v1");
const PIN_TRIES = 5;

export type Shortcut = "pin" | "bio";
interface Shortcuts {
  pin?: { wrapped: WrappedKey; tries: number; digits: number };
  bio?: { wrapped: WrappedKey; credId: string; label: string };
}

class Session {
  key: CryptoKey | null = null;
  /** Set once the key record has been read, so the UI knows whether a vault exists at all. */
  rec: KeyRecord | null | undefined = undefined;
  shortcuts: Shortcuts = {};
  private listeners = new Set<() => void>();
  private idle: ReturnType<typeof setTimeout> | null = null;
  private hiddenAt = 0;
  private snap: { key: CryptoKey | null; rec: KeyRecord | null | undefined; shortcuts: Shortcuts; at: number } = { key: null, rec: undefined, shortcuts: {}, at: 0 };

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  get = () => this.snap;
  private emit() {
    this.snap = { key: this.key, rec: this.rec, shortcuts: this.shortcuts, at: Date.now() };
    this.listeners.forEach(l => l());
  }

  get unlocked() { return !!this.key; }

  /** Minutes of inactivity before the vault locks itself. */
  minutes() { try { return Number(localStorage.getItem("kolo:autolock") ?? "5") || 5; } catch { return 5; } }
  setMinutes(m: number) { try { localStorage.setItem("kolo:autolock", String(m)); } catch {} this.touch(); }

  async load() {
    this.rec = (await idb.get<KeyRecord>(KEY_REC).catch(() => undefined)) ?? null;
    this.shortcuts = (await idb.get<Shortcuts>(SHORTCUTS).catch(() => undefined)) ?? {};
    this.emit();
  }

  /** The wrapped key as Drive and the device should hold it. */
  async setRecord(rec: KeyRecord, opts: { upload?: boolean } = {}) {
    this.rec = rec;
    await idb.set(KEY_REC, rec).catch(() => {});
    if (opts.upload !== false) try { localStorage.setItem("kolo:key:dirty", "1"); } catch {}
    this.emit();
  }
  static keyDirty() { try { return localStorage.getItem("kolo:key:dirty") === "1"; } catch { return false; } }
  static keyClean() { try { localStorage.removeItem("kolo:key:dirty"); } catch {} }

  async create(password: string, hint?: string) {
    const { key, record } = await createVaultKey(password);
    await this.setRecord({ ...record, hint: hint?.trim() || null, created_at: new Date().toISOString() });
    this.unlock(key);
  }

  async unlockWithPassword(password: string) {
    if (!this.rec) throw new Error("There's no vault on this device yet");
    const key = await unlockVaultKey(password, this.rec).catch(() => { throw new Error("That master password doesn't open this vault"); });
    this.unlock(key);
  }

  unlock(key: CryptoKey) { this.key = key; this.touch(); this.emit(); }

  lock() {
    this.key = null;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    this.emit();
  }

  touch() {
    if (!this.key) return;
    if (this.idle) clearTimeout(this.idle);
    const m = this.minutes();
    if (m > 0) this.idle = setTimeout(() => this.lock(), m * 60_000);
  }

  /** Changing the master password re-wraps the same vault key, so no item is re-encrypted. */
  async changePassword(oldPw: string, newPw: string, hint?: string) {
    if (!this.rec) throw new Error("There's no vault on this device yet");
    const next = await rewrapVaultKey(oldPw, newPw, this.rec).catch(() => { throw new Error("That current master password isn't right") });
    await this.setRecord({ ...next, hint: hint?.trim() || null, created_at: this.rec.created_at });
    await this.clearShortcuts();     // old shortcuts wrapped the key under the old secret's salt
  }

  // ── Quick unlock on this device ─────────────────────────────────────────
  // Both shortcuts keep a second wrapped copy of the vault key on this device only. That is a
  // real trade: someone who can read this device's storage can try PINs against that copy as
  // fast as their machine allows. Biometric unlock is the stronger of the two, because the key
  // that unwraps it comes out of the authenticator and is never stored. Neither ever leaves here.

  private async saveShortcuts() { await idb.set(SHORTCUTS, this.shortcuts).catch(() => {}); this.emit(); }

  async setPin(pin: string) {
    if (!this.key) throw new Error("Unlock the vault first");
    if (!/^\d{6,12}$/.test(pin)) throw new Error("Use 6 to 12 digits");
    this.shortcuts = { ...this.shortcuts, pin: { wrapped: await wrapKeyWith(pin, this.key), tries: 0, digits: pin.length } };
    await this.saveShortcuts();
  }

  async unlockWithPin(pin: string) {
    const s = this.shortcuts.pin;
    if (!s) throw new Error("No PIN is set on this device");
    try {
      this.unlock(await unwrapKeyWith(pin, s.wrapped));
      if (s.tries) { this.shortcuts = { ...this.shortcuts, pin: { ...s, tries: 0 } }; await this.saveShortcuts(); }
    } catch {
      const tries = s.tries + 1;
      if (tries >= PIN_TRIES) {
        await this.clearShortcut("pin");
        throw new Error("Too many wrong PINs. The PIN has been removed — use your master password.");
      }
      this.shortcuts = { ...this.shortcuts, pin: { ...s, tries } };
      await this.saveShortcuts();
      throw new Error(`Wrong PIN. ${PIN_TRIES - tries} ${PIN_TRIES - tries === 1 ? "try" : "tries"} left before it's removed.`);
    }
  }

  async clearShortcut(which: Shortcut) {
    const next = { ...this.shortcuts };
    delete next[which];
    this.shortcuts = next;
    await this.saveShortcuts();
  }
  async clearShortcuts() { this.shortcuts = {}; await this.saveShortcuts(); }

  /** Face ID / fingerprint / Windows Hello, through WebAuthn's PRF extension. */
  async setBiometric(label = "This device") {
    if (!this.key) throw new Error("Unlock the vault first");
    if (!bioSupported()) throw new Error("This browser can't do biometric unlock");
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { name: "Kolo", id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "kolo", displayName: "Kolo vault" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required", residentKey: "required" },
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
        timeout: 120_000,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new Error("Your device didn't finish setting that up");
    const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
    const credId = b64(new Uint8Array(cred.rawId));
    if (!ext.prf?.enabled) {
      throw new Error("Your device set up the fingerprint but won't release a key to encrypt with (no WebAuthn PRF). Use a PIN instead.");
    }
    // The secret comes from the authenticator, not from here, so ask for it once now.
    const secret = await prfSecret(credId);
    this.shortcuts = { ...this.shortcuts, bio: { wrapped: await wrapKeyWith(secret, this.key, 100_000), credId, label } };
    await this.saveShortcuts();
  }

  async unlockWithBiometric() {
    const s = this.shortcuts.bio;
    if (!s) throw new Error("Biometric unlock isn't set up on this device");
    const secret = await prfSecret(s.credId);
    this.unlock(await unwrapKeyWith(secret, s.wrapped).catch(() => { throw new Error("That didn't open the vault. Use your master password."); }));
  }

  /** Forgets everything about this device's vault: the wrapped key and both shortcuts. */
  async forgetDevice() {
    this.lock();
    this.shortcuts = {};
    this.rec = null;
    await Promise.all([idb.del(KEY_REC).catch(() => {}), idb.del(SHORTCUTS).catch(() => {})]);
    this.emit();
  }

  bind() {
    if (typeof window === "undefined") return;
    const act = () => this.touch();
    for (const ev of ["pointerdown", "keydown", "scroll", "touchstart"]) window.addEventListener(ev, act, { passive: true, capture: true });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.hiddenAt = Date.now();
      else if (this.key && this.hiddenAt && Date.now() - this.hiddenAt > 60_000) this.lock();
    });
    // Panic: lock everywhere at once, and from a keyboard shortcut.
    window.addEventListener("keydown", e => {
      if (e.key.toLowerCase() === "l" && (e.metaKey || e.ctrlKey) && e.shiftKey) { e.preventDefault(); this.lock(); }
    }, true);
  }
}

export const vault = new Session();
if (typeof window !== "undefined") vault.bind();
export const keyDirty = () => Session.keyDirty();
export const keyClean = () => Session.keyClean();

export function useVault() { return useSyncExternalStore(vault.subscribe, vault.get, () => vault.get()); }
export function useUnlocked() { return !!useVault().key; }

/** WebAuthn needs a secure context, which means https — or localhost, while you develop. */
export const bioSupported = () =>
  typeof window !== "undefined"
  && !!window.PublicKeyCredential
  && !!navigator.credentials
  && (location.protocol === "https:" || location.hostname === "localhost");

/** Asks the authenticator for this vault's PRF bytes. The device checks you first (Face ID, fingerprint). */
async function prfSecret(credId: string): Promise<string> {
  const id = Uint8Array.from(atob(credId), c => c.charCodeAt(0));
  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: "public-key", id: id as unknown as BufferSource }],
      userVerification: "required",
      extensions: { prf: { eval: { first: PRF_SALT as unknown as BufferSource } } } as AuthenticationExtensionsClientInputs,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!assertion) throw new Error("That was cancelled");
  const res = assertion.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
  const first = res.prf?.results?.first;
  if (!first) throw new Error("Your device didn't release a key this time. Use your master password.");
  return b64(new Uint8Array(first));
}
