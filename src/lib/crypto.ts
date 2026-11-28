// Kolo's cryptography. Everything happens in your browser; nothing readable ever leaves it.
//
//   master password ─PBKDF2-SHA-256 (600,000 rounds, random salt)→ key-encryption key
//   key-encryption key ─AES-GCM→ wraps a random 256-bit vault key
//   vault key ─AES-GCM (a fresh 96-bit IV every time)→ every item, every file
//
// Google Drive only ever holds ciphertext. There is no server. Without the master password
// nothing can be decrypted: not by Google, not by anyone who takes your laptop, not by us.
// The scheme is the one Selah's vault used, so an export from Selah opens here unchanged.

export const ITERATIONS = 600_000;

export const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const buf = (b: Uint8Array) => b as unknown as BufferSource;

async function kek(password: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** The wrapped vault key. Safe to store anywhere: it is useless without the master password. */
export interface WrappedKey { salt: string; iterations: number; iv: string; wrapped_key: string }
export interface KeyRecord extends WrappedKey { hint?: string | null; created_at?: string }

const importRaw = (raw: Uint8Array, usages: KeyUsage[] = ["encrypt", "decrypt"]) =>
  crypto.subtle.importKey("raw", buf(raw), "AES-GCM", true, usages);

/** A brand-new vault key, wrapped with the master password. */
export async function createVaultKey(password: string): Promise<{ key: CryptoKey; record: WrappedKey }> {
  const raw = rand(32), salt = rand(16), iv = rand(12);
  const k = await kek(password, salt, ITERATIONS);
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, k, buf(raw));
  const key = await importRaw(raw);
  raw.fill(0);
  return { key, record: { salt: b64(salt), iterations: ITERATIONS, iv: b64(iv), wrapped_key: b64(wrapped) } };
}

/** Unwraps the vault key. Throws if the master password is wrong (AES-GCM checks its own tag). */
export async function unlockVaultKey(password: string, r: WrappedKey): Promise<CryptoKey> {
  const k = await kek(password, unb64(r.salt), r.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(r.iv)) }, k, buf(unb64(r.wrapped_key))));
  const key = await importRaw(raw);
  raw.fill(0);
  return key;
}

/** Re-wraps the same vault key under a new master password, so items don't need re-encrypting. */
export async function rewrapVaultKey(oldPassword: string, newPassword: string, r: WrappedKey): Promise<WrappedKey> {
  const k = await kek(oldPassword, unb64(r.salt), r.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(r.iv)) }, k, buf(unb64(r.wrapped_key))));
  const salt = rand(16), iv = rand(12);
  const k2 = await kek(newPassword, salt, ITERATIONS);
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, k2, buf(raw));
  raw.fill(0);
  return { salt: b64(salt), iterations: ITERATIONS, iv: b64(iv), wrapped_key: b64(wrapped) };
}

// ── Wrapping the vault key under something other than the master password ──
// A quick PIN and a device biometric both work the same way: wrap the vault key with a key
// derived from (or released by) the shortcut, and keep that wrapped copy on this device only.
// A PIN is short, so the wrapped copy is thrown away after a few wrong tries — that, not the
// PBKDF2 cost, is what makes four digits safe.

export async function wrapKeyWith(secret: string, key: CryptoKey, iterations = ITERATIONS): Promise<WrappedKey> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  const salt = rand(16), iv = rand(12);
  const k = await kek(secret, salt, iterations);
  const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, k, buf(raw));
  raw.fill(0);
  return { salt: b64(salt), iterations, iv: b64(iv), wrapped_key: b64(wrapped) };
}

export const unwrapKeyWith = (secret: string, r: WrappedKey) => unlockVaultKey(secret, r);

// ── Items and files ────────────────────────────────────────────────────────
export interface Box { iv: string; data: string }

export async function encryptJson(key: CryptoKey, value: unknown): Promise<Box> {
  const iv = rand(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { iv: b64(iv), data: b64(data) };
}
export async function decryptJson<T>(key: CryptoKey, iv: string, data: string): Promise<T> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unb64(iv)) }, key, buf(unb64(data)));
  return JSON.parse(new TextDecoder().decode(plain)) as T;
}

/** One string that carries its own IV, for a record field: "<iv>.<ciphertext>". */
export async function seal(key: CryptoKey, value: unknown): Promise<string> {
  const { iv, data } = await encryptJson(key, value);
  return `${iv}.${data}`;
}
export async function unseal<T>(key: CryptoKey, sealed: string): Promise<T> {
  const dot = sealed.indexOf(".");
  if (dot < 0) throw new Error("Not sealed");
  return decryptJson<T>(key, sealed.slice(0, dot), sealed.slice(dot + 1));
}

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
