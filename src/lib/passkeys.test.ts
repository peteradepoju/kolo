import { describe, expect, it } from "vitest";
import { decode, encode } from "./cbor";
import { alreadyRegistered, assertPasskey, b64u, createPasskey, derSignature, matchPasskeys, type Passkey, unb64u, Unsupported } from "./passkeys";

// These tests do what a site does with what Kolo sends it: read the CBOR, pull the public key out
// of the attestation object, and check the signature over authenticatorData ‖ SHA-256(clientData).
// If any of it were wrong, a real sign-in would fail, so the tests fail here instead.

const ORIGIN = "https://shop.example";
const challenge = b64u(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]));

const creationOptions = (over: Record<string, unknown> = {}) => ({
  rp: { id: "shop.example", name: "Shop" },
  user: { id: b64u(new Uint8Array([9, 9, 9, 9])), name: "pete@example.com", displayName: "Pete" },
  challenge,
  pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  ...over,
});

/** The relying party's side: everything a server checks before trusting an assertion. */
async function verifyAsRelyingParty(attestationObjectB64u: string, assertion: { clientDataJSON: string; authenticatorData: string; signature: string }) {
  const att = decode(unb64u(attestationObjectB64u)) as Map<string, unknown>;
  const authData = att.get("authData") as Uint8Array;

  // The public key sits inside the attested credential data: 32 rpIdHash, 1 flag, 4 counter,
  // 16 aaguid, 2 length, then the id, then the COSE key.
  const idLength = new DataView(authData.buffer, authData.byteOffset + 53, 2).getUint16(0, false);
  const cose = decode(authData.subarray(55 + idLength)) as Map<number, number | Uint8Array>;
  const x = cose.get(-2) as Uint8Array, y = cose.get(-3) as Uint8Array;

  const publicKey = await crypto.subtle.importKey("jwk",
    { kty: "EC", crv: "P-256", x: b64u(x), y: b64u(y), ext: true },
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);

  const signedOver = new Uint8Array([
    ...unb64u(assertion.authenticatorData),
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", unb64u(assertion.clientDataJSON))),
  ]);
  // Back from DER to the r‖s pair WebCrypto verifies with.
  const der = unb64u(assertion.signature);
  const rLen = der[3], r = der.subarray(4, 4 + rLen);
  const sLen = der[5 + rLen], s = der.subarray(6 + rLen, 6 + rLen + sLen);
  const raw = new Uint8Array(64);
  raw.set(r.subarray(Math.max(0, r.length - 32)), 32 - Math.min(32, r.length));
  raw.set(s.subarray(Math.max(0, s.length - 32)), 64 - Math.min(32, s.length));

  return {
    ok: await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, raw, signedOver),
    credentialId: b64u(authData.subarray(55, 55 + idLength)),
    rpIdHash: authData.subarray(0, 32),
    flags: authData[32],
  };
}

describe("making a passkey", () => {
  it("produces a credential a site can verify a later sign-in against", async () => {
    const { responseJson, passkey } = await createPasskey(creationOptions(), ORIGIN);
    const made = JSON.parse(responseJson);
    expect(made.type).toBe("public-key");
    expect(made.id).toBe(passkey.credentialId);
    expect(made.response.publicKeyAlgorithm).toBe(-7);

    const client = JSON.parse(new TextDecoder().decode(unb64u(made.response.clientDataJSON)));
    expect(client).toEqual({ type: "webauthn.create", challenge, origin: ORIGIN, crossOrigin: false });

    const { responseJson: asserted } = await assertPasskey({ challenge, rpId: "shop.example" }, passkey, ORIGIN);
    const got = JSON.parse(asserted);
    const checked = await verifyAsRelyingParty(made.response.attestationObject, got.response);
    expect(checked.ok).toBe(true);
    expect(checked.credentialId).toBe(passkey.credentialId);
  });

  it("writes an attestation object of the shape the spec asks for", async () => {
    const { responseJson } = await createPasskey(creationOptions(), ORIGIN);
    const att = decode(unb64u(JSON.parse(responseJson).response.attestationObject)) as Map<string, unknown>;
    expect([...att.keys()]).toEqual(["fmt", "attStmt", "authData"]);
    expect(att.get("fmt")).toBe("none");
    expect((att.get("attStmt") as Map<string, unknown>).size).toBe(0);

    const authData = att.get("authData") as Uint8Array;
    const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("shop.example")));
    expect([...authData.subarray(0, 32)]).toEqual([...rpIdHash]);
    // user present, user verified, backup eligible, backed up, attested data included
    expect(authData[32]).toBe(0x01 | 0x04 | 0x08 | 0x10 | 0x40);
    expect(new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false)).toBe(0);
  });

  it("turns down a site that only wants keys Kolo doesn't make", async () => {
    await expect(createPasskey(creationOptions({ pubKeyCredParams: [{ type: "public-key", alg: -257 }] }), ORIGIN))
      .rejects.toBeInstanceOf(Unsupported);
  });

  it("takes the rp id from the origin when the site doesn't name one", async () => {
    const { passkey } = await createPasskey(creationOptions({ rp: { name: "Shop" } }), ORIGIN);
    expect(passkey.rpId).toBe("shop.example");
  });
});

describe("signing in with a passkey", () => {
  const made = async () => (await createPasskey(creationOptions(), ORIGIN));

  it("counts up each time, which is how a site spots a cloned authenticator", async () => {
    const { passkey } = await made();
    const first = await assertPasskey({ challenge, rpId: "shop.example" }, passkey, ORIGIN);
    expect(first.counter).toBe(1);
    const second = await assertPasskey({ challenge, rpId: "shop.example" }, { ...passkey, counter: first.counter }, ORIGIN);
    expect(second.counter).toBe(2);
    const authData = unb64u(JSON.parse(second.responseJson).response.authenticatorData);
    expect(new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false)).toBe(2);
    expect(authData[32] & 0x40).toBe(0);         // no attested credential data on an assertion
  });

  it("hands back the user handle the site gave us", async () => {
    const { passkey } = await made();
    const got = JSON.parse((await assertPasskey({ challenge, rpId: "shop.example" }, passkey, ORIGIN)).responseJson);
    expect(got.response.userHandle).toBe(passkey.userHandle);
  });

  it("signs over the origin it was asked about, so a copied challenge is no use elsewhere", async () => {
    const { passkey } = await made();
    const got = JSON.parse((await assertPasskey({ challenge, rpId: "shop.example" }, passkey, ORIGIN)).responseJson);
    const client = JSON.parse(new TextDecoder().decode(unb64u(got.response.clientDataJSON)));
    expect(client).toEqual({ type: "webauthn.get", challenge, origin: ORIGIN, crossOrigin: false });
  });

  it("refuses to sign for a site the passkey doesn't belong to", async () => {
    const { passkey } = await made();
    await expect(assertPasskey({ challenge, rpId: "evil.example" }, passkey, "https://evil.example"))
      .rejects.toThrow(/belongs to another site/i);
  });
});

describe("choosing which passkey answers", () => {
  const key = (rpId: string, credentialId: string, lastUsedAt = 0): Passkey => ({
    credentialId, rpId, userHandle: "aaaa", userName: "pete", privateKey: "", alg: -7, counter: 0, createdAt: 1, lastUsedAt,
  });

  it("offers only this site's, and only those the site allows", () => {
    const all = [key("shop.example", "a"), key("shop.example", "b"), key("bank.example", "c")];
    expect(matchPasskeys(all, { challenge, rpId: "shop.example" }, ORIGIN).map(k => k.credentialId)).toEqual(["a", "b"]);
    expect(matchPasskeys(all, { challenge, rpId: "shop.example", allowCredentials: [{ id: "b", type: "public-key" }] }, ORIGIN)
      .map(k => k.credentialId)).toEqual(["b"]);
    expect(matchPasskeys(all, { challenge, rpId: "other.example" }, ORIGIN)).toEqual([]);
  });

  it("puts the one you used last at the top", () => {
    const all = [key("shop.example", "old", 10), key("shop.example", "recent", 500)];
    expect(matchPasskeys(all, { challenge, rpId: "shop.example" }, ORIGIN)[0].credentialId).toBe("recent");
  });

  it("knows when a site already has one of ours", () => {
    const all = [key("shop.example", "a")];
    expect(alreadyRegistered(all, creationOptions({ excludeCredentials: [{ id: "a", type: "public-key" }] }), "shop.example")).toBe(true);
    expect(alreadyRegistered(all, creationOptions({ excludeCredentials: [{ id: "z", type: "public-key" }] }), "shop.example")).toBe(false);
    expect(alreadyRegistered(all, creationOptions(), "shop.example")).toBe(false);
  });
});

describe("the bits underneath", () => {
  it("round-trips CBOR", () => {
    const value = new Map<string | number, unknown>([["fmt", "none"], [1, 2], [-7, new Uint8Array([1, 2, 3])], ["list", [1, "two", new Uint8Array([3])]]]);
    expect(decode(encode(value as never))).toEqual(value);
    expect(encode(new Map([[1, 2]]) as never)).toEqual(new Uint8Array([0xa1, 0x01, 0x02]));
    expect(encode(-7 as never)).toEqual(new Uint8Array([0x26]));
    expect(encode(new Uint8Array(300) as never).length).toBe(303);
  });

  it("writes signatures in the DER form sites expect, including the awkward ones", () => {
    const high = new Uint8Array(64).fill(0x80);                 // both halves look negative
    const der = derSignature(high);
    expect(der[0]).toBe(0x30);
    expect(der[2]).toBe(0x02);
    expect(der[4]).toBe(0x00);                                   // padded to stay positive
    expect(der.length).toBe(2 + 2 + 33 + 2 + 33);

    const small = new Uint8Array(64);
    small[31] = 1; small[63] = 1;                                // r = 1, s = 1
    expect([...derSignature(small)]).toEqual([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]);
  });

  it("round-trips base64url, including the padding cases", () => {
    for (const n of [1, 2, 3, 31, 32, 64]) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      expect([...unb64u(b64u(bytes))]).toEqual([...bytes]);
    }
    expect(b64u(new Uint8Array([251, 255]))).not.toMatch(/[+/=]/);
  });
});
