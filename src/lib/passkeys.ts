import { type CborValue, encode } from "./cbor";

// Kolo as an authenticator.
//
// A passkey is a key pair: the site keeps the public half, and whoever holds the private half can
// prove it. Normally that private half lives in your phone's secure element or your browser
// profile. Here it lives in your vault — encrypted like everything else, synced like everything
// else, and therefore yours to move between devices rather than Apple's or Google's to hold.
//
// This file is the authenticator: it makes credentials and signs challenges. It does not talk to
// the browser; the extension does that (extension/src/common/webauthn.ts), because only an
// extension can stand in front of a site's WebAuthn call.
//
// Everything follows the WebAuthn level 2 spec: ES256 (P-256, SHA-256) keys, an attestation object
// with no attestation statement, and an ASN.1 DER signature over authenticatorData ‖ SHA-256 of the
// client data. The one judgement call is the AAGUID below.

/** Kolo's authenticator id, so a site can say "a passkey from Kolo" rather than "unknown". */
const AAGUID = new Uint8Array([0x6b, 0x6f, 0x6c, 0x6f, 0x76, 0x61, 0x75, 0x6c, 0x74, 0x70, 0x61, 0x73, 0x73, 0x6b, 0x65, 0x79]);

const FLAG = { up: 0x01, uv: 0x04, be: 0x08, bs: 0x10, at: 0x40 };

export interface Passkey {
  credentialId: string;        // base64url
  rpId: string;
  rpName?: string;
  userHandle: string;          // base64url
  userName: string;
  userDisplayName?: string;
  privateKey: string;          // base64 PKCS#8 — sealed inside the item like everything else
  alg: -7;
  counter: number;
  createdAt: number;
  lastUsedAt?: number;
}

// ── base64url ──────────────────────────────────────────────────────────────
export const b64u = (bytes: Uint8Array | ArrayBuffer) => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const unb64u = (s: string) => {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
};

const utf8 = (s: string) => new TextEncoder().encode(s);
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));

// ── The pieces a site checks ───────────────────────────────────────────────

function authenticatorData(rpIdHash: Uint8Array, flags: number, counter: number, attested?: Uint8Array): Uint8Array {
  const head = new Uint8Array(37);
  head.set(rpIdHash, 0);
  head[32] = flags;
  new DataView(head.buffer).setUint32(33, counter, false);     // big-endian, as the spec says
  if (!attested) return head;
  const out = new Uint8Array(head.length + attested.length);
  out.set(head, 0);
  out.set(attested, head.length);
  return out;
}

async function attestedCredentialData(credentialId: Uint8Array, publicKey: CryptoKey): Promise<Uint8Array> {
  const jwk = await crypto.subtle.exportKey("jwk", publicKey);
  const cose = new Map<number, number | Uint8Array>([
    [1, 2],                       // kty: EC2
    [3, -7],                      // alg: ES256
    [-1, 1],                      // crv: P-256
    [-2, unb64u(jwk.x!)],         // x
    [-3, unb64u(jwk.y!)],         // y
  ]);
  const key = encode(cose);
  const out = new Uint8Array(16 + 2 + credentialId.length + key.length);
  out.set(AAGUID, 0);
  new DataView(out.buffer).setUint16(16, credentialId.length, false);
  out.set(credentialId, 18);
  out.set(key, 18 + credentialId.length);
  return out;
}

const clientData = (type: "webauthn.create" | "webauthn.get", challenge: string, origin: string) =>
  utf8(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

/** WebCrypto gives r‖s; WebAuthn wants the ASN.1 DER form, so the site's library can read it. */
export function derSignature(raw: Uint8Array): Uint8Array {
  const trim = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b.subarray(i);
    return v[0] & 0x80 ? concatBytes([new Uint8Array([0]), v]) : v;   // keep it positive
  };
  const r = trim(raw.subarray(0, 32)), s = trim(raw.subarray(32, 64));
  const body = concatBytes([new Uint8Array([0x02, r.length]), r, new Uint8Array([0x02, s.length]), s]);
  return concatBytes([new Uint8Array([0x30, body.length]), body]);
}

const concatBytes = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// ── What the browser asks for, and what it gets back ───────────────────────

export interface CreationOptions {
  rp: { id?: string; name?: string };
  user: { id: string; name: string; displayName?: string };
  challenge: string;
  pubKeyCredParams?: { type: string; alg: number }[];
  excludeCredentials?: { id: string; type: string }[];
  authenticatorSelection?: { userVerification?: string; residentKey?: string };
  extensions?: { remoteDesktopClientOverride?: { origin?: string } };
}

export interface RequestOptions {
  challenge: string;
  rpId?: string;
  allowCredentials?: { id: string; type: string }[];
  userVerification?: string;
  extensions?: { remoteDesktopClientOverride?: { origin?: string } };
}

export class Unsupported extends Error {}

/** Makes a passkey for a site. Returns what the browser expects, and what to keep in the vault. */
export async function createPasskey(options: CreationOptions, origin: string): Promise<{ responseJson: string; passkey: Passkey }> {
  const algs = (options.pubKeyCredParams ?? []).map(p => p.alg);
  if (algs.length && !algs.includes(-7)) throw new Unsupported("This site wants a kind of key Kolo doesn't make");

  const rpId = options.rp.id ?? new URL(origin).hostname;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const credentialId = crypto.getRandomValues(new Uint8Array(32));
  const attested = await attestedCredentialData(credentialId, pair.publicKey);
  const authData = authenticatorData(await sha256(utf8(rpId)), FLAG.up | FLAG.uv | FLAG.be | FLAG.bs | FLAG.at, 0, attested);
  const clientDataJSON = clientData("webauthn.create", options.challenge, origin);

  // "none": Kolo makes no claim about the hardware it is running on, because there isn't any.
  const attestationObject = encode(new Map<string, CborValue>([
    ["fmt", "none"],
    ["attStmt", new Map<string, CborValue>()],
    ["authData", authData],
  ]));

  const passkey: Passkey = {
    credentialId: b64u(credentialId),
    rpId,
    rpName: options.rp.name,
    userHandle: options.user.id,
    userName: options.user.name,
    userDisplayName: options.user.displayName,
    privateKey: b64uToB64(b64u(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)))),
    alg: -7,
    counter: 0,
    createdAt: Date.now(),
  };

  const responseJson = JSON.stringify({
    id: passkey.credentialId,
    rawId: passkey.credentialId,
    type: "public-key",
    authenticatorAttachment: "platform",
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64u(clientDataJSON),
      attestationObject: b64u(attestationObject),
      transports: ["internal", "hybrid"],
      publicKeyAlgorithm: -7,
      publicKey: b64u(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
      authenticatorData: b64u(authData),
    },
  });
  return { responseJson, passkey };
}

/** Signs a site's challenge with a passkey from the vault. */
export async function assertPasskey(options: RequestOptions, passkey: Passkey, origin: string): Promise<{ responseJson: string; counter: number }> {
  const rpId = options.rpId ?? new URL(origin).hostname;
  if (rpId !== passkey.rpId) throw new Error("That passkey belongs to another site");

  const counter = passkey.counter + 1;
  const authData = authenticatorData(await sha256(utf8(rpId)), FLAG.up | FLAG.uv | FLAG.be | FLAG.bs, counter);
  const clientDataJSON = clientData("webauthn.get", options.challenge, origin);

  const key = await crypto.subtle.importKey("pkcs8", unb64u(b64ToB64u(passkey.privateKey)) as unknown as BufferSource,
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const signed = concatBytes([authData, await sha256(clientDataJSON)]);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, signed as unknown as BufferSource));

  const responseJson = JSON.stringify({
    id: passkey.credentialId,
    rawId: passkey.credentialId,
    type: "public-key",
    authenticatorAttachment: "platform",
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64u(clientDataJSON),
      authenticatorData: b64u(authData),
      signature: b64u(derSignature(raw)),
      userHandle: passkey.userHandle,
    },
  });
  return { responseJson, counter };
}

/** The passkeys that may answer this request, newest first. */
export function matchPasskeys(all: Passkey[], options: RequestOptions, origin: string): Passkey[] {
  const rpId = options.rpId ?? (() => { try { return new URL(origin).hostname; } catch { return ""; } })();
  const allowed = options.allowCredentials?.length ? new Set(options.allowCredentials.map(c => c.id)) : null;
  return all
    .filter(p => p.rpId === rpId && (!allowed || allowed.has(p.credentialId)))
    .sort((a, b) => (b.lastUsedAt ?? b.createdAt) - (a.lastUsedAt ?? a.createdAt));
}

/** True when this site already has one of these passkeys, which means "don't make another". */
export const alreadyRegistered = (all: Passkey[], options: CreationOptions, rpId: string) =>
  (options.excludeCredentials ?? []).some(c => all.some(p => p.rpId === rpId && p.credentialId === c.id));

// The private key is stored as ordinary base64 (it travels inside the sealed item either way).
const b64uToB64 = (s: string) => s.replace(/-/g, "+").replace(/_/g, "/");
const b64ToB64u = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
