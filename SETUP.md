# Setting up Kolo

Kolo is hosted on GitHub Pages only. Google is used for signing in and for Drive storage. There is
no server, no Vercel, no database, and no client secret.

## 1. Publish on GitHub Pages

1. Push this repository to GitHub as `kolo`.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Every push to `main` builds, tests and publishes to `https://<your-user>.github.io/kolo/`
   ([.github/workflows/deploy.yml](.github/workflows/deploy.yml)). The repository name becomes the
   path automatically.

A private repository can still publish Pages on a paid plan; on the free plan the repository has to
be public. The code being public costs you nothing: the security rests on your master password, not
on the code being secret.

## 2. Google Cloud (one time, free)

1. Go to https://console.cloud.google.com/ and create a project, e.g. "Kolo".
2. **APIs & Services → Library**: enable the **Google Drive API**.
3. **Google Auth Platform → Branding** (the OAuth consent screen): app name *Kolo*, your support
   email, the app's address `https://<your-user>.github.io/kolo/`, privacy policy
   `https://<your-user>.github.io/kolo/privacy.html`. Audience: **External**.
4. **Data access → Add scopes**: `openid`, `email`, `profile`, and
   `https://www.googleapis.com/auth/drive.file`. That last one is non-sensitive — it only ever sees
   files Kolo itself made — so verification is light.
5. **Clients → Create client → Web application**:
   - Authorised JavaScript origins: `https://<your-user>.github.io` and, for development,
     `http://localhost:5173`.
   - No redirect URIs are needed for the web app (Kolo uses Google's pop-up token flow).
   - For the browser extension, add one redirect URI per browser once you have loaded it:
     `https://<extension-id>.chromiumapp.org/` for Chrome and Edge, and the URL Firefox prints in
     the extension's own setup screen.
   - Copy the **Client ID**. It is public by design; there is no client secret to keep.
6. In the GitHub repository: **Settings → Secrets and variables → Actions → Variables → New
   repository variable**: `VITE_GOOGLE_CLIENT_ID` = the client ID. Re-run the deploy workflow.
   (Or leave it out and paste the client ID in Kolo under Settings → Google client ID; it is then
   stored on that device only.)

For local development:

```bash
cp .env.example .env.local   # then fill in VITE_GOOGLE_CLIENT_ID
```

## 3. Going public: Google verification

While the app is in **Testing**, only the test users you add (up to 100) can sign in, and Google
shows a warning screen first. For your own use that is perfectly fine and you can stop here. To
remove the warning, publish the app: with `drive.file` alone, Google only checks your branding
(name, logo, homepage, privacy policy), which usually takes a few days.

## 4. The browser extension

The extension is built by `npm run build` into `extension/dist/`. It is not in any store, so you
install it yourself:

- **Chrome / Edge**: `chrome://extensions` → Developer mode → **Load unpacked** →
  `extension/dist/chrome`. Note the extension ID it is given and add the matching
  `https://<extension-id>.chromiumapp.org/` redirect URI in Google Cloud (step 2.5).
- **Firefox**: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** →
  `extension/dist/firefox/manifest.json`. A temporary add-on goes away when Firefox restarts; to
  keep it, sign the `.xpi` at https://addons.mozilla.org (Submit → "On your own") and install the
  signed file.

Each build also attaches the zips to the GitHub Actions run, so you can download them rather than
building locally.

## 5. Passkeys (Chrome and Edge)

Open the Kolo popup and press **Handle passkeys**. From then on, a site that asks for a passkey
gets one from your vault, and signing in happens there too.

Two things worth knowing before you switch it on:

- While Kolo is handling passkeys it answers **every** WebAuthn request in that browser, including
  Chrome's own saved passkeys and any security key you plug in. Chrome's API has no way to take
  only some, so passkeys you made before Kolo will not be offered until you switch it off again.
- The vault has to be unlocked at the moment a site asks. If it is locked, the site is told no and
  the Kolo icon shows a red `!`; unlock and try the site again.

Firefox has no equivalent API, so this part is Chrome and Edge only. Filling passwords works in
Firefox as usual.
