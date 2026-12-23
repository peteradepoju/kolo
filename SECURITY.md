# What Kolo protects, and what it doesn't

Being honest about this matters more in a password manager than anywhere else.

[docs/CRYPTO.md](docs/CRYPTO.md) is the full specification. This page is about what it does and
does not protect you from.

## The design

- **Key derivation**: Argon2id, 64 MiB, 3 passes, 16-byte random salt, from your master password
  (NFKC-normalised). That derives a key-encryption key, which wraps a 256-bit vault key made by
  `crypto.getRandomValues`. Vaults made under the older PBKDF2-SHA-256 scheme are upgraded the
  first time they are opened.
- **Encryption**: AES-GCM-256 with a fresh 96-bit IV for every write. An item is sealed whole — its
  title and kind included — padded to 256-byte steps, and bound to the record it belongs to, so a
  box cannot be moved onto another entry by anyone who can write to your Drive.
- **Where the key lives**: in the tab's memory, never on disk. It is dropped when you lock, after
  your idle timeout, a minute after the app goes to the background, and on every reload.
- **What Drive sees**: the wrapped key, sealed boxes, and files named `<random id>.bin`. Nothing
  else. Google cannot read any of it, and neither can anyone who gets hold of the folder.
- **Rollback**: the key record carries a counter that rises on every write, and an older copy is
  refused — a restored backup cannot put a password you have already changed back in charge.
- **What the network sees**: Google sign-in and Drive, and — only if you switch it on — the first
  five characters of a password's SHA-1 hash sent to Have I Been Pwned. Kolo deliberately does not
  fetch site favicons, because asking for them would reveal every site you keep a password for.

## It protects you against

- Someone reading your Drive, including Google, a leaked backup, or anyone you accidentally share
  the folder with.
- Someone taking your laptop or phone while Kolo is locked: what is on disk is ciphertext, and the
  master password is needed to turn it into anything.
- A site you use being breached: one unique password per site means nothing else is affected, and
  the health report tells you which passwords you have reused.
- **A key that has leaked** — if a device was lost or you think the vault key could have been
  copied, Settings → Replace the vault key makes a new one and re-encrypts everything under it.
  Changing the master password alone does not do this; it re-wraps the same key.
- **Forgetting the master password**, if you made a recovery kit: 256 bits on paper that wrap the
  same vault key. Nothing is escrowed, and Kolo keeps only the wrapped copy.
- **Being filled on the wrong site**: the extension matches on the registrable domain, refuses
  pages served over plain HTTP, refuses names written in another alphabet, and checks the tab again
  at the moment of filling in case it navigated after you opened the popup.

- **Phishing, if you use passkeys.** A passkey signs over the origin that asked, and Kolo refuses
  any site whose `rpId` doesn't match the one it was made for. A copied link to a look-alike domain
  gets nothing, because there is no password to type in the first place.

## It does not protect you against

- **A forgotten master password.** There is no recovery, no reset, no escrow. That is the point, but
  it is also a real risk: keep a written copy somewhere safe, or an encrypted backup you can open.
- **Malware or a hostile extension on your device.** Anything that can read your browser's memory,
  or type into it, can read your vault while it is unlocked.
- **Someone who takes your device and attacks its storage, if you use a PIN.** A quick PIN keeps a
  second wrapped copy of the key on that device. It is wrapped with Argon2id at full strength, so
  each guess costs 64 MiB and a few hundred milliseconds rather than nothing — but six digits is
  still only about 20 bits, so given the file and enough time it falls. The PIN is removed after
  five wrong tries *in the app*, which doesn't stop an attack made outside it. The fingerprint
  option is stronger: the key that unwraps it comes from the authenticator (WebAuthn PRF) and is
  never stored. The master password alone has neither weakness.
- **A compromised GitHub Pages deployment — but it is now noisy.** The app is served from this
  repository, so anyone who can push to it can serve different code, and that code would see your
  master password. Kolo cannot prevent this. What it does is make the swap detectable: every build
  is reproducible and writes `build.json`, the SHA-256 of every file it produced, and prints a
  fingerprint into the GitHub Actions log, which the person pushing cannot quietly rewrite.
  **Settings → Verify this build** re-hashes the code actually running in your tab and shows the
  same fingerprint. If the two ever differ, do not unlock. Keep the repository's access tight, and
  2FA on your GitHub account.
- **Other WebAuthn credentials, while Kolo is handling passkeys.** Chrome's proxy API is
  all-or-nothing: with it attached, Kolo answers every passkey request in that browser, so passkeys
  stored in Chrome itself and security keys stop being offered until you switch it off. That is why
  it is off by default.
- **Shoulder surfing and the clipboard.** Copied secrets are cleared after 30 seconds, but other
  apps can read the clipboard during that time.
- **A dependency turning hostile.** Kolo keeps few of them and none in the crypto path beyond
  `hash-wasm`, but `npm` is `npm`. The lockfile is committed and the build is reproducible, so a
  changed dependency changes the fingerprint.

## Reporting a problem

Open an issue in this repository. If it is a vulnerability, say so in the title and leave the
details for a private channel.
