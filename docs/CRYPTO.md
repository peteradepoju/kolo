# How Kolo encrypts things

Written so that someone who doesn't trust it can check it. Every file named here is in this
repository, and the test suite exercises each claim on this page.

## The shape of it

```
master password ──Argon2id(64 MiB, t=3, p=1, 16-byte salt)──▶ key-encryption key (256-bit)
                                                                │ AES-GCM
                                   random 256-bit vault key ◀───┘ wrapped; kept in Drive and on the device
                                              │
            ┌─────────────────────────────────┼──────────────────────────────┐
            │ AES-GCM, fresh 96-bit IV        │                              │
            ▼                                 ▼                              ▼
      every item                        every preference              every file's own key
   (title and kind inside)                                        (files: AES-GCM under that key)
```

The vault key is what actually encrypts your data. The master password only ever wraps it, which is
why changing the password is instant — and why it does **not** help if the key itself leaked. For
that there is rotation, below.

## The key record

`src/lib/crypto.ts`. One JSON object, kept at `Kolo/vault-key.json` in your Drive and in IndexedDB:

| Field | What it is |
| --- | --- |
| `v` | `2`. Records without it are the original PBKDF2 shape and are upgraded on first unlock |
| `main` | the vault key wrapped under the master password, with the KDF and its parameters |
| `recovery` | the same vault key wrapped under the recovery kit's key (absent until you make one) |
| `keyring` | vault keys retired by rotation, each wrapped under the current one |
| `rotation` | rises each time the vault key is replaced |
| `counter` | rises on every write — see rollback, below |
| `hint` | your own words, if you set one |

Nothing in it is secret: without the master password or the recovery key it is a few hundred bytes
of noise.

## Key derivation

**Argon2id**, 64 MiB of memory, 3 passes, 1 lane, 16 random bytes of salt, via `hash-wasm`. Memory
hardness is the point: PBKDF2-SHA-256 — what Kolo used before, and what the vault it inherited from
Selah used — is cheap to run on a graphics card, and 64 MiB a guess is not. A vault made under the
old scheme still opens and is re-wrapped with Argon2id the first time it does, keeping the same
vault key, so no item has to be re-encrypted (`unlockVaultKey` returns an `upgrade` record).

The quick PIN gets the same parameters. That is deliberate: a six-digit PIN has about 20 bits in it,
so the only thing standing between a stolen device's storage and the vault is how long each guess
takes. The biometric path doesn't need stretching — the secret comes out of the authenticator
(WebAuthn PRF) and is already random — so it uses a cheap KDF.

## Items

Each item is sealed whole: `v2.<iv>.<ciphertext>`, AES-GCM-256, fresh 96-bit IV each write.

- **Bound to its record.** The additional data is `kolo/<collection>/<id>`, so a box lifted out of
  one record and dropped into another fails to open. Without this, anyone able to write to your
  Drive could move your bank entry's ciphertext onto an entry whose password they knew, and watch
  what you did next.
- **Padded.** The plaintext is padded to 256-byte steps before encryption, so the size of a box says
  little about what is inside.
- **Whole.** Title, kind, fields, history — all inside the ciphertext. Drive sees record ids and
  timestamps and nothing else.

Boxes written in the older `<iv>.<ciphertext>` form still open, and are re-sealed in the new form
next time the item is saved.

## Files

Each attachment has a 256-bit key of its own, stored inside the sealed item, and lands in Drive as
`<random id>.bin`. Nothing about the name, type or size is visible there. Because the file key
travels inside the item, rotating the vault key costs nothing for attachments.

Files written before per-file keys existed were encrypted with the vault key of the day, which is
why rotation keeps old keys in the `keyring`.

## Rotation

`rotateVault` in `src/lib/items.ts`. Makes a new vault key, re-seals every item and preference under
it, keeps the retired key (wrapped under the new one) so pre-per-file-key attachments still open,
clears the PIN and biometric shortcuts, and invalidates the recovery kit.

This is the only operation that takes a leaked vault key out of circulation. Changing the master
password does not: it re-wraps the same key.

## The recovery kit

256 random bits, shown once, encoded in Crockford base-32 as `KOLO-XXXXX-…` and meant for paper.
HKDF-SHA-256 stretches it (it is already random, so no slow KDF is needed) and the result wraps the
same vault key. Kolo keeps only the wrapped copy. Nothing is escrowed anywhere; losing both the
password and the sheet still means the vault is shut for good.

## Rollback

Drive is yours, which also means an older copy of the key file can reappear there — from a restore,
a sync gone wrong, or someone with access to the account. `counter` rises on every write, and a
record claiming a lower one is refused (`vault.acceptRemote`, tested in `src/lib/vault.test.ts`).
Without it, an old key record could put a password you have already changed back in charge.

## Where keys live

The unlocked vault key exists only in the tab's memory. It is dropped on lock, after the idle
timeout, a minute after the app goes to the background, on reload, and on Cmd/Ctrl+Shift+L. It is
never written to disk by the web app. The extension has to survive Manifest V3 stopping its worker,
so it keeps the key in `chrome.storage.session`, which lives in memory, is cleared when the browser
closes, and is not reachable from content scripts.

## What the network sees

Google sign-in and Drive, and — only when you switch it on — the first five characters of a
password's SHA-1 hash sent to Have I Been Pwned. The page's Content-Security-Policy allows exactly
those hosts and no others. Kolo does not fetch site icons: asking a favicon service for them would
hand over a list of every site you keep a password for.

## Passkeys

A passkey is a key pair: the site keeps the public half, and whoever holds the private half can
prove it. In Kolo the private half is an ES256 (P-256) key, generated by WebCrypto, stored inside
a sealed vault item — so it syncs, backs up and rotates like everything else, and is yours to move
rather than Apple's or Google's to hold.

`src/lib/passkeys.ts` is the authenticator:

- **Registration** returns an attestation object — CBOR of `{fmt: "none", attStmt: {}, authData}` —
  where `authData` is `SHA-256(rpId) ‖ flags ‖ counter ‖ aaguid ‖ credentialId ‖ COSE key`. The
  attestation format is `none` because Kolo makes no claim about hardware it doesn't have.
- **Sign-in** signs `authData ‖ SHA-256(clientDataJSON)` with ECDSA-P-256-SHA-256 and returns the
  signature in ASN.1 DER, which is what relying parties parse.
- **The counter** rises on every assertion. A site that sees it go backwards is looking at a copy.
- **The origin** comes from the request Chrome hands the extension, and goes into the signed client
  data, so an assertion is worthless on any other site. A passkey is refused outright if its `rpId`
  isn't the one asking: phishing has nothing to work with.

`src/lib/passkeys.test.ts` verifies this the way a server does — it reads the CBOR back, pulls the
public key out of the attestation object, and checks a real signature against it.

The browser side is `extension/src/common/webauthn.ts`, over `chrome.webAuthenticationProxy`
(Chrome 115+; Firefox has no equivalent, so passkeys are Chrome and Edge only for now). While that
proxy is attached, **every** WebAuthn request in the browser comes to Kolo — Chrome's own passkeys
and plugged-in security keys included. That is how the API works and it cannot be narrowed, so it
is off until you switch it on in the extension's popup, and the popup says exactly that. A locked
vault answers `NotAllowedError` rather than silently failing.

## Checking the build

Every build writes `build.json` — the SHA-256 of each file it produced — and the workflow prints a
fingerprint over those hashes onto the run's summary page, where the person who pushed cannot
quietly rewrite it. **Settings → Verify this build** re-fetches each file, hashes what the browser
actually received, and shows the same fingerprint. The two should match for ever.

The build is reproducible, so you can make the comparison yourself rather than taking the log's
word for it. Three things go into the output besides the source: the commit, the path it is served
at, and the Google client ID, which is public and is compiled in deliberately — a swapped one would
send your sign-in to someone else's Google app, and the verify screen shows which one this copy
carries.

```bash
git checkout <the commit the app reports>
GITHUB_SHA=<that commit> BASE_PATH=/kolo/ VITE_GOOGLE_CLIENT_ID=<the id the app shows> npm ci && npm run build
```

The fingerprint printed at the end should equal the one in the Actions summary and the one in the
app. What this cannot do is stop a bad build from being published: it makes one detectable, by you,
before you type your master password into it.

## Primitives, and what they come from

| Purpose | Primitive | Implementation |
| --- | --- | --- |
| Key derivation | Argon2id | `hash-wasm` (WASM build of the reference implementation) |
| Legacy key derivation | PBKDF2-SHA-256, 600k | WebCrypto |
| Recovery key stretching | HKDF-SHA-256 | WebCrypto |
| Encryption | AES-GCM-256 | WebCrypto |
| Randomness | `crypto.getRandomValues` | the browser |
| 2FA codes | HMAC-SHA-1/256/512 (RFC 6238) | WebCrypto |
| Breach check | SHA-1 prefix (k-anonymity) | WebCrypto |

No cryptography is implemented by hand here. The one piece of bit-twiddling Kolo does write — the
base-32 encoding of the recovery kit — carries no secrecy of its own and is round-trip tested.
