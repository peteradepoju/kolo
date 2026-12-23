# Kolo

A password manager for one person. Passwords, bank cards, IDs, recovery codes, private notes and
files — locked with one master password and kept in **your own Google Drive**.

- **No server.** Kolo is plain files on GitHub Pages and runs entirely in your browser. There is no
  Kolo account, no database, no Vercel, no analytics.
- **Encrypted before it leaves.** Your master password derives the key (Argon2id, 64 MiB, 3 passes)
  that unwraps a 256-bit AES-GCM vault key. Every item and every file is sealed with it on your
  device, bound to the record it belongs to and padded so its length gives nothing away. Drive only
  ever holds ciphertext.
- **Checkable.** Every build is reproducible and publishes the hash of every file it made;
  Settings → Verify this build re-hashes the code in your tab and shows you the same fingerprint
  the build log printed.
- **Nobody can open it for you.** Not Google, not the author of this repository. Print a recovery
  kit and you hold the only way back in; lose both that and the password, and the vault stays shut.

Live: https://peteradepoju.github.io/kolo/

## What's in it

| Area | What you get |
| --- | --- |
| Items | Logins (with 2FA), bank cards, IDs (NIN, BVN, passport, licence), recovery codes and seed phrases, secure notes, private photos/videos/documents |
| Everyday | Search, folders, favourites, copy username or password straight from the list, clipboard cleared after 30 seconds |
| 2FA | Authenticator codes from the secrets in your vault (RFC 6238), all on one screen, worked out offline |
| Generator | Random passwords or word passphrases, unbiased, with look-alike characters left out |
| Health | Weak, reused and ageing passwords, with who shares what; optional breach check that never sends a password |
| History | Previous passwords per item, so a bad change can be undone |
| Unlocking | Master password (Argon2id), plus fingerprint/face (WebAuthn PRF) or a quick PIN on a device you trust; auto-lock on idle, on background, and ⌘⇧L to lock at once |
| If it goes wrong | A printed recovery kit opens the vault without the password; replacing the vault key re-encrypts everything, so a key copied off a lost device stops working |
| Sync | Your own Drive, device by device, merged field by field — no edit is lost and a delete never comes back |
| Bring and take | Import from LastPass, Bitwarden, 1Password and Chrome; restore a Selah vault export; encrypted backups; a readable CSV when you need to leave |
| Extension | Chrome, Edge and Firefox: fills logins and offers to save new ones, with its own unlock; refuses plain HTTP and look-alike domains |
| Passkeys | Kolo can be your passkey provider in Chrome and Edge: sites register against your vault, and the key syncs with everything else (off until you switch it on) |
| Everywhere | Installs as an app, works offline, light and dark |

## How it is put together

```
your master password ──Argon2id, 64 MiB, 3 passes──▶ key-encryption key
                                                      │ AES-GCM
                          random 256-bit vault key ◀──┘ (wrapped, kept in Drive and on the device)
                                  │ AES-GCM, a fresh IV every time, bound to the record
                                  ▼
                    every item, every preference, and each file's own key
```

What lands in Drive is a `Kolo` folder with the wrapped key, one small JSON file per device holding
sealed boxes, and your attachments as `<random id>.bin`. Because everything is already sealed, Kolo
can sync, back up and tidy up **while it is locked** — the key is only needed to read an item, and
it only ever exists in the tab's memory.

Merging is by hybrid logical clock, item by item ([src/lib/crdt.ts](src/lib/crdt.ts)), so two
devices editing different items never clash and a deleted item can't be resurrected by an older
copy. Google is asked for exactly one permission, `drive.file`, which can only see files Kolo made.

[docs/CRYPTO.md](docs/CRYPTO.md) is the specification — what is derived from what, with which
parameters, and why. [SECURITY.md](SECURITY.md) is the honest list of what this does and does not
protect against.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173/kolo/
npm test
npm run build      # dist/, ready for GitHub Pages
```

Without a Google client ID, Kolo runs on that device only. To connect Drive, see [SETUP.md](SETUP.md).

## Coming from Selah

Selah's vault became this app. In Selah: **Vault → ⋯ → Export for Kolo**, which writes one encrypted
file. Here: **Settings → Restore a Kolo backup, or a Selah vault export**, and give it the master
password that vault used. Items and files are decrypted on your device and re-encrypted under this
vault's own key.
