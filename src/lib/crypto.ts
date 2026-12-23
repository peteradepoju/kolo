import { argon2id } from "hash-wasm";

// Kolo's cryptography. Everything happens in your browser; nothing readable ever leaves it.
//
//   master password ─Argon2id (64 MiB, 3 passes)→ key-encryption key
//   key-encryption key ─AES-GCM→ wraps a random 256-bit vault key
//   vault key ─AES-GCM (a fresh 96-bit IV every time)→ every item; every file gets its own key
//
// Argon2id replaced PBKDF2-SHA-256 because SHA-256 is cheap on a graphics card and memory is not:
// 64 MiB per guess is what turns a stolen copy of the vault from a cracking job into a dead end.
// Vaults made under the old scheme still open, and are upgraded the moment they do (see vault.ts).
//
// Every sealed box is bound to the record it belongs to (AES-GCM additional data), so someone who
// can write to your Drive can't move your bank password's ciphertext onto another entry. Plaintext
// is padded to 256-byte steps first, so the length of a box says almost nothing about its contents.

export const PBKDF2_ITERATIONS = 600_000;           // the old scheme, still read
export const ARGON2 = { memKiB: 65_536, time: 3, lanes: 1 } as const;
/** A PIN is short, so it gets the same memory-hard treatment; a PRF secret is already random. */
export const ARGON2_PIN = { memKiB: 65_536, time: 3, lanes: 1 } as const;

export const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const buf = (b: Uint8Array) => b as unknown as BufferSource;
const utf8 = (s: string) => new TextEncoder().encode(s);

// ── Key derivation ─────────────────────────────────────────────────────────

export type KdfKind = "argon2id" | "pbkdf2";
export interface Kdf {
  kind: KdfKind;
  salt: string;
  memKiB?: number;
  time?: number;
  lanes?: number;
  iterations?: number;
}

export const newKdf = (kind: KdfKind = "argon2id"): Kdf =>
  kind === "argon2id"
    ? { kind, salt: b64(rand(16)), ...ARGON2 }
    : { kind, salt: b64(rand(16)), iterations: PBKDF2_ITERATIONS };

/** The key that wraps the vault key. Slow on purpose: this is what a guessing attack has to pay. */
async function kek(password: string, kdf: Kdf): Promise<CryptoKey> {
  const salt = unb64(kdf.salt);
  const normalised = password.normalize("NFKC");
  if (kdf.kind === "argon2id") {
    const raw = await argon2id({
      password: normalised,
      salt,
      memorySize: kdf.memKiB ?? ARGON2.memKiB,
      iterations: kdf.time ?? ARGON2.time,
      parallelism: kdf.lanes ?? ARGON2.lanes,
      hashLength: 32,
      outputType: "binary",
    });
    const key = await crypto.subtle.importKey("raw", buf(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
    raw.fill(0);
    return key;
  }
  const base = await crypto.subtle.importKey("raw", utf8(normalised), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: kdf.iterations ?? PBKDF2_ITERATIONS },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

// ── The key record ─────────────────────────────────────────────────────────

/** A vault key wrapped under something: a password, a PIN, a recovery key. */
export interface Wrapped { kdf: Kdf; iv: string; wrapped_key: string }

/** What Drive and the device hold. Useless without the master password or the recovery key. */
export interface KeyRecord {
  v: 2;
  main: Wrapped;
  /** The same vault key under the recovery key from your printed kit. */
  recovery?: { iv: string; wrapped_key: string };
  /** Vault keys this vault used before a rotation, each wrapped under the current one. */
  keyring?: { iv: string; wrapped_key: string }[];
  /** Rises each time the vault key is replaced. */
  rotation: number;
  /** Rises on every write. A copy claiming a lower number is an older copy — see vault.ts. */
  counter: number;
  hint?: string | null;
  created_at?: string;
}

/** The shape Kolo wrote before Argon2id. Read, upgraded, never written. */
export interface LegacyKeyRecord {
  salt: string;
  iterations: number;
  iv: string;
  wrapped_key: string;
  hint?: string | null;
  created_at?: string;
}
export type AnyKeyRecord = KeyRecord | LegacyKeyRecord;

export const isLegacy = (r: AnyKeyRecord): r is LegacyKeyRecord =>
  !!r && (r as KeyRecord).v !== 2 && typeof (r as LegacyKeyRecord).wrapped_key === "string";

const importVaultKey = (raw: Uint8Array) =>
  crypto.subtle.importKey("raw", buf(raw), "AES-GCM", true, ["encrypt", "decrypt"]);

async function wrapKey(key: CryptoKey, under: CryptoKey): Promise<{ iv: string; wrapped_key: string }> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const iv = rand(12);
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, under, buf(raw));
  raw.fill(0);
  return { iv: b64(iv), wrapped_key: b64(wrapped) };
}

async function unwrapKey(box: { iv: string; wrapped_key: string }, under: CryptoKey): Promise<CryptoKey> {
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(box.iv)) }, under, buf(unb64(box.wrapped_key))));
  const key = await importVaultKey(raw);
  raw.fill(0);
  return key;
}

/** A brand-new vault key, wrapped with the master password. */
export async function createVaultKey(password: string): Promise<{ key: CryptoKey; record: KeyRecord }> {
  const key = await importVaultKey(rand(32));
  const kdf = newKdf("argon2id");
  const main = { kdf, ...(await wrapKey(key, await kek(password, kdf))) };
  return { key, record: { v: 2, main, rotation: 0, counter: 1, created_at: new Date().toISOString() } };
}

export class WrongPassword extends Error {
  constructor(message = "That master password doesn't open this vault") { super(message); }
}

/**
 * Unwraps the vault key. `upgrade` is the record to save when the vault was made under the old
 * scheme: the same key, re-wrapped with Argon2id, so one unlock moves a vault across.
 */
export async function unlockVaultKey(password: string, record: AnyKeyRecord): Promise<{ key: CryptoKey; upgrade?: KeyRecord }> {
  if (isLegacy(record)) {
    const kdf: Kdf = { kind: "pbkdf2", salt: record.salt, iterations: record.iterations };
    const key = await unwrapKey(record, await kek(password, kdf)).catch(() => { throw new WrongPassword(); });
    const next = newKdf("argon2id");
    const main = { kdf: next, ...(await wrapKey(key, await kek(password, next))) };
    return { key, upgrade: { v: 2, main, rotation: 0, counter: 1, hint: record.hint ?? null, created_at: record.created_at } };
  }
  const key = await unwrapKey(record.main, await kek(password, record.main.kdf)).catch(() => { throw new WrongPassword(); });
  if (record.main.kdf.kind === "argon2id") return { key };
  const next = newKdf("argon2id");                       // a v2 record still on PBKDF2
  const main = { kdf: next, ...(await wrapKey(key, await kek(password, next))) };
  return { key, upgrade: { ...record, main, counter: record.counter + 1 } };
}

/** Re-wraps the same vault key under a new master password; no item is re-encrypted. */
export async function rewrapVaultKey(key: CryptoKey, newPassword: string, record: KeyRecord, hint?: string | null): Promise<KeyRecord> {
  const kdf = newKdf("argon2id");
  const main = { kdf, ...(await wrapKey(key, await kek(newPassword, kdf))) };
  return { ...record, main, hint: hint === undefined ? record.hint : hint, counter: record.counter + 1 };
}

/** A fresh vault key, with every key it replaces kept (wrapped under it) so old files still open. */
export async function rotateVaultKey(password: string, oldKey: CryptoKey, record: KeyRecord): Promise<{ key: CryptoKey; record: KeyRecord }> {
  const key = await importVaultKey(rand(32));
  const kdf = newKdf("argon2id");
  const main = { kdf, ...(await wrapKey(key, await kek(password, kdf))) };
  const previous: CryptoKey[] = [oldKey, ...(await openKeyring(record, oldKey))];
  const keyring = await Promise.all(previous.map(k => wrapKey(k, key)));
  return {
    key,
    record: { ...record, main, keyring, recovery: undefined, rotation: record.rotation + 1, counter: record.counter + 1 },
  };
}

/** The vault keys this vault used before its last rotation, newest first. */
export async function openKeyring(record: AnyKeyRecord, key: CryptoKey): Promise<CryptoKey[]> {
  if (isLegacy(record) || !record.keyring?.length) return [];
  const out: CryptoKey[] = [];
  for (const box of record.keyring) {
    try { out.push(await unwrapKey(box, key)); } catch { /* not ours to open */ }
  }
  return out;
}

// ── The recovery kit ───────────────────────────────────────────────────────
// A second way in that needs no server and gives Kolo no power it didn't have: 256 random bits,
// shown once, printed, kept somewhere physical. It wraps the same vault key the password wraps.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 32 random bytes as groups of five letters: KOLO-XXXXX-XXXXX-… */
export function newRecoveryKey(): { bytes: Uint8Array; display: string } {
  const bytes = rand(32);
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  bits = bits.padEnd(260, "0");          // 256 bits is 52 base-32 characters with four to spare
  let out = "";
  for (let i = 0; i + 5 <= bits.length; i += 5) out += CROCKFORD[parseInt(bits.slice(i, i + 5), 2)];
  const groups = out.match(/.{1,5}/g) ?? [];
  return { bytes, display: `KOLO-${groups.join("-")}` };
}

/** Reads a kit back, forgiving spacing, case, and the usual O/0 and I/L/1 mix-ups. */
export function parseRecoveryKey(text: string): Uint8Array | null {
  const clean = text.toUpperCase().replace(/^KOLO/, "").replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0").replace(/[IL]/g, "1").replace(/U/g, "V");
  if (clean.length < 52) return null;
  let bits = "";
  for (const c of clean.slice(0, 52)) {
    const i = CROCKFORD.indexOf(c);
    if (i < 0) return null;
    bits += i.toString(2).padStart(5, "0");
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return bytes;
}

/** The recovery key is already 256 random bits, so it is stretched by HKDF rather than Argon2id. */
async function recoveryKek(bytes: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", buf(bytes), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0) as unknown as BufferSource, info: utf8("kolo/recovery/v1") },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}

export async function addRecovery(key: CryptoKey, record: KeyRecord): Promise<{ record: KeyRecord; display: string }> {
  const { bytes, display } = newRecoveryKey();
  const recovery = await wrapKey(key, await recoveryKek(bytes));
  bytes.fill(0);
  return { record: { ...record, recovery, counter: record.counter + 1 }, display };
}

export async function unlockWithRecovery(text: string, record: AnyKeyRecord): Promise<CryptoKey> {
  const bytes = parseRecoveryKey(text);
  if (!bytes) throw new Error("That doesn't look like a Kolo recovery key");
  if (isLegacy(record) || !record.recovery) throw new Error("This vault has no recovery kit");
  const key = await unwrapKey(record.recovery, await recoveryKek(bytes)).catch(() => {
    throw new Error("That recovery key doesn't open this vault");
  });
  bytes.fill(0);
  return key;
}

export const hasRecovery = (r: AnyKeyRecord | null | undefined) => !!r && !isLegacy(r) && !!r.recovery;

// ── Wrapping under a PIN or a device key ───────────────────────────────────

export interface ShortcutWrap extends Wrapped { kdf: Kdf }

export async function wrapKeyWith(secret: string, key: CryptoKey, kind: KdfKind = "argon2id", params = ARGON2_PIN): Promise<ShortcutWrap> {
  const kdf: Kdf = kind === "argon2id"
    ? { kind, salt: b64(rand(16)), ...params }
    : { kind, salt: b64(rand(16)), iterations: 100_000 };
  return { kdf, ...(await wrapKey(key, await kek(secret, kdf))) };
}

export async function unwrapKeyWith(secret: string, w: ShortcutWrap): Promise<CryptoKey> {
  return unwrapKey(w, await kek(secret, w.kdf));
}

// ── Items ──────────────────────────────────────────────────────────────────
// A sealed box is "v2.<iv>.<ciphertext>". The record it belongs to is mixed into the tag as
// additional data, so a box cannot be moved to another record, and the plaintext is padded to
// 256-byte steps, so its length leaks little. Boxes written before this (<iv>.<ct>) still open.

const PAD_TO = 256;

function pad(bytes: Uint8Array): Uint8Array {
  const total = Math.ceil((bytes.length + 4) / PAD_TO) * PAD_TO;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  return out;
}

function unpad(bytes: Uint8Array): Uint8Array {
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (len > bytes.length - 4) throw new Error("Padding is not what it should be");
  return bytes.subarray(4, 4 + len);
}

export interface Box { iv: string; data: string }

export async function encryptJson(key: CryptoKey, value: unknown): Promise<Box> {
  const iv = rand(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, key, buf(utf8(JSON.stringify(value))));
  return { iv: b64(iv), data: b64(data) };
}
export async function decryptJson<T>(key: CryptoKey, iv: string, data: string): Promise<T> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(iv)) }, key, buf(unb64(data)));
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/** One string carrying its own IV, bound to `aad` — pass the record's own name. */
export async function seal(key: CryptoKey, value: unknown, aad?: string): Promise<string> {
  const iv = rand(12);
  const padded = pad(utf8(JSON.stringify(value)));
  const params: AesGcmParams = { name: "AES-GCM", iv: buf(iv), ...(aad ? { additionalData: buf(utf8(aad)) } : {}) };
  const data = await crypto.subtle.encrypt(params, key, buf(padded));
  padded.fill(0);
  return `v2.${b64(iv)}.${b64(data)}`;
}

export async function unseal<T>(key: CryptoKey, sealed: string, aad?: string): Promise<T> {
  if (sealed.startsWith("v2.")) {
    const rest = sealed.slice(3);
    const dot = rest.indexOf(".");
    if (dot < 0) throw new Error("Not sealed");
    const params: AesGcmParams = { name: "AES-GCM", iv: buf(unb64(rest.slice(0, dot))), ...(aad ? { additionalData: buf(utf8(aad)) } : {}) };
    const plain = new Uint8Array(await crypto.subtle.decrypt(params, key, buf(unb64(rest.slice(dot + 1)))));
    return JSON.parse(new TextDecoder().decode(unpad(plain))) as T;
  }
  const dot = sealed.indexOf(".");                       // written before padding and binding
  if (dot < 0) throw new Error("Not sealed");
  return decryptJson<T>(key, sealed.slice(0, dot), sealed.slice(dot + 1));
}

/** The name a record's box is bound to. */
export const boxAad = (collection: string, id: string) => `kolo/${collection}/${id}`;

// ── Files ──────────────────────────────────────────────────────────────────
// Each file gets a key of its own, kept inside the sealed item. Rotating the vault key then costs
// nothing for files: the item is re-sealed and the file keys travel with it.

export const newFileKey = () => b64(rand(32));
export const importFileKey = (raw: string) => importVaultKey(unb64(raw));

export async function encryptBytes(key: CryptoKey, bytes: ArrayBuffer): Promise<{ iv: string; bytes: ArrayBuffer }> {
  const iv = rand(12);
  return { iv: b64(iv), bytes: await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, key, bytes) };
}
export const decryptBytes = (key: CryptoKey, iv: string, bytes: ArrayBuffer) =>
  crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(iv)) }, key, bytes);

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : b64(rand(16)).replace(/[^a-z0-9]/gi, "").slice(0, 22));
// ── Passwords ──────────────────────────────────────────────────────────────
const SETS = {
  lower: "abcdefghijkmnopqrstuvwxyz",   // no l
  upper: "ABCDEFGHJKLMNPQRSTUVWXYZ",    // no I, O
  digits: "23456789",                   // no 0, 1
  symbols: "!@#$%^&*-_=+?",
};
export interface GenOpts { upper: boolean; digits: boolean; symbols: boolean }

/** A random password from the browser's secure generator, with no look-alike characters. */
export function generatePassword(length = 20, opts: GenOpts = { upper: true, digits: true, symbols: true }) {
  const pool = SETS.lower + (opts.upper ? SETS.upper : "") + (opts.digits ? SETS.digits : "") + (opts.symbols ? SETS.symbols : "");
  const must = [SETS.lower, opts.upper && SETS.upper, opts.digits && SETS.digits, opts.symbols && SETS.symbols].filter(Boolean) as string[];
  const out = must.slice(0, Math.max(1, Math.min(length, must.length))).map(pickFrom);
  while (out.length < length) out.push(pickFrom(pool));
  for (let i = out.length - 1; i > 0; i--) { const j = randBelow(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
  return out.join("");
}

/** A passphrase: a few short words with a separator, easy to type on a phone. */
export function generatePassphrase(words = 4, sep = "-", capitalise = false, digit = false) {
  const list = WORDS;
  const out: string[] = [];
  for (let i = 0; i < words; i++) {
    const w = list[randBelow(list.length)];
    out.push(capitalise ? w[0].toUpperCase() + w.slice(1) : w);
  }
  let s = out.join(sep);
  if (digit) s += sep + String(randBelow(90) + 10);
  return s;
}

function randBelow(n: number) {
  const r = new Uint32Array(1);
  const limit = Math.floor(0x100000000 / n) * n;     // reject the tail, so every value is equally likely
  do crypto.getRandomValues(r); while (r[0] >= limit);
  return r[0] % n;
}
const pickFrom = (set: string) => set[randBelow(set.length)];

/** Rough strength, 0 (very weak) … 4 (excellent), from how much guessing it would take. */
export function strength(pw: string) {
  if (!pw) return 0;
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/\d/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 30;
  const bits = pw.length * Math.log2(Math.max(pool, 1))
    - (/(.)\1{2,}/.test(pw) ? 10 : 0)
    - (/^(password|qwerty|123456|abc|letmein|admin|welcome)/i.test(pw) ? 30 : 0);
  return bits < 36 ? 0 : bits < 50 ? 1 : bits < 65 ? 2 : bits < 85 ? 3 : 4;
}
export const STRENGTH_WORDS = ["Very weak", "Weak", "Fair", "Strong", "Excellent"] as const;

// A small, plain word list for passphrases (nothing here is secret; the randomness is).
const WORDS = ("able acorn amber anchor apple april arrow autumn bacon badge balloon banjo basket beacon beetle birch biscuit blanket " +
"bloom bottle branch brave bridge bronze bubble bundle cactus camera candle canoe canvas carbon carpet castle cattle cedar cello chalk " +
"cherry chimney cinder circle citrus clover cobalt cocoa coffee comet copper coral cotton cradle crane crayon cricket crimson crystal " +
"dahlia daisy damson dawn delta denim desert diamond domino donkey dragon drizzle dune eagle ember emerald enamel engine evening fabric " +
"falcon fennel fern fiddle flint flower forest fossil fountain garden garlic gentle ginger glacier granite grape gravel hamlet harbour " +
"harvest hazel heather hedge hollow honey hornet ice indigo ink iris island ivory jacket jasmine jelly jigsaw jungle juniper kettle " +
"kitten lagoon lamp lantern lavender ledger lemon lentil lilac linen lobster locket lotus lumber magnet mango maple marble marigold " +
"meadow melon mentor meteor mingle mint mirror mitten mosaic moss mulberry mushroom music nectar needle nest nickel noodle nutmeg " +
"oasis oatmeal ocean olive onion opal orange orchard orchid otter oyster paddle palm pansy papaya parcel parsley pasture peach peanut " +
"pebble pelican pencil pepper petal pewter piano pigeon pillow pine plateau plum pocket pollen pond poplar poppy pottery prairie " +
"pretzel pumpkin quartz quince quiver radish rafter rain raisin rattle raven ribbon river robin rocket rosemary rubble rudder saddle " +
"saffron sage salmon sandal sapphire satin scarlet seaweed sesame shadow shelter sherbet shingle silver siren sketch slate sleigh " +
"smoke socket sorrel spark sparrow spindle spruce squash stable starling stencil stone stork stream sugar summit sunset swallow " +
"sycamore table tangerine teapot temple thimble thistle thunder timber tinsel toffee tomato topaz torch tortoise tulip tundra turnip " +
"umbrella valley vanilla velvet vessel village vinegar violet walnut walrus wander waffle wheat whisper willow window winter wisteria " +
"wombat wonder yarrow yeast yellow yoghurt zebra zinnia").split(" ");
export const WORD_COUNT = WORDS.length;
