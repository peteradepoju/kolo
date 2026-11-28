# What Kolo protects, and what it doesn't

Being honest about this matters more in a password manager than anywhere else.

## The design

- **Key derivation**: PBKDF2-SHA-256, 600,000 rounds, 16-byte random salt, from your master password
  (NFKC-normalised). That derives a key-encryption key, which wraps a 256-bit vault key made by
  `crypto.getRandomValues`.
- **Encryption**: AES-GCM-256 with a fresh 96-bit IV for every write. An item is sealed whole — its
  title and kind included — so even the shape of your vault isn't readable.
- **Where the key lives**: in the tab's memory, never on disk. It is dropped when you lock, after
  your idle timeout, a minute after the app goes to the background, and on every reload.
- **What Drive sees**: the wrapped key, sealed boxes, and files named `<random id>.bin`. Nothing
  else. Google cannot read any of it, and neither can anyone who gets hold of the folder.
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

## It does not protect you against

- **A forgotten master password.** There is no recovery, no reset, no escrow. That is the point, but
  it is also a real risk: keep a written copy somewhere safe, or an encrypted backup you can open.
- **Malware or a hostile extension on your device.** Anything that can read your browser's memory,
  or type into it, can read your vault while it is unlocked.
- **Someone who takes your device and attacks its storage, if you use a PIN.** A quick PIN keeps a
  second wrapped copy of the key on that device; six digits is little to guess against for someone
  with the file and time. The PIN is removed after five wrong tries *in the app*, which doesn't stop
  an attack made outside it. The fingerprint option is stronger: the key that unwraps it comes from
  the authenticator (WebAuthn PRF) and is never stored. The master password alone has neither
  weakness.
- **A compromised GitHub Pages deployment.** The app is served from this repository; anyone who can
  push to it can serve different code. Keep the repository's access tight, and 2FA on your GitHub
  account.
- **Shoulder surfing and the clipboard.** Copied secrets are cleared after 30 seconds, but other
  apps can read the clipboard during that time.

## Reporting a problem

Open an issue in this repository. If it is a vulnerability, say so in the title and leave the
details for a private channel.
