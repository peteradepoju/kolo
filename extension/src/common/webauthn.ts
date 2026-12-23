import {
  alreadyRegistered, assertPasskey, createPasskey, type CreationOptions, matchPasskeys, type Passkey,
  type RequestOptions, Unsupported,
} from "../../../src/lib/passkeys";
import type { Item } from "../../../src/lib/model";
import { api } from "./auth";
import { items, saveItem } from "./store";
import { isUnlocked, touch } from "./session";
import { sync } from "./sync";

// Kolo standing in for the browser's own passkey machinery.
//
// chrome.webAuthenticationProxy lets an extension answer a site's WebAuthn call. While Kolo is
// attached it answers *every* one in this browser — Chrome's own passkeys and plugged-in security
// keys included — so it is off until you turn it on, and the popup says what turning it on means.
//
// The signing itself is in src/lib/passkeys.ts, shared with the app and tested there.

const ON = "passkeysOn";

export const passkeysOn = async () => (await api.storage.local.get(ON))[ON] === true;

export async function setPasskeys(on: boolean): Promise<{ on: boolean; error?: string }> {
  await api.storage.local.set({ [ON]: on });
  if (!on) { await detach(); return { on: false }; }
  const error = await attach();
  if (error) { await api.storage.local.set({ [ON]: false }); return { on: false, error } }
  return { on: true };
}

const proxy = () => (api as unknown as { webAuthenticationProxy?: typeof chrome.webAuthenticationProxy }).webAuthenticationProxy;

export async function attach(): Promise<string | undefined> {
  const p = proxy();
  if (!p) return "This browser has no way to let an extension answer passkey requests.";
  try {
    await p.attach();
    return undefined;
  } catch (e) {
    // Chrome refuses when another password manager is already attached.
    return (e as Error).message || "Another extension is already handling passkeys here.";
  }
}

export async function detach() {
  try { await proxy()?.detach(); } catch { /* it wasn't attached */ }
}

/** Everything in the vault that is a passkey, with the item it came from. */
async function allPasskeys(): Promise<{ id: string; item: Item; passkey: Passkey }[]> {
  return (await items())
    .filter(e => e.item.kind === "passkey" && e.item.passkey)
    .map(e => ({ id: e.id, item: e.item, passkey: e.item.passkey! }));
}

/** The site asking, as Chrome reports it to a proxying extension. */
const originOf = (options: { extensions?: { remoteDesktopClientOverride?: { origin?: string } } }, fallback = "") =>
  options.extensions?.remoteDesktopClientOverride?.origin ?? fallback;

const locked = { name: "NotAllowedError", message: "Kolo is locked. Open Kolo, unlock it, and try again." };

export function listen() {
  const p = proxy();
  if (!p) return;

  p.onIsUvpaaRequest.addListener(async d => {
    // "Is there a built-in authenticator that can check who the user is?" — yes, when Kolo is on.
    p.completeIsUvpaaRequest({ requestId: d.requestId, isUvpaa: await passkeysOn() });
  });

  p.onCreateRequest.addListener(async d => {
    const done = (r: chrome.webAuthenticationProxy.CreateResponseDetails) => p.completeCreateRequest(r);
    try {
      if (!(await isUnlocked())) { await nudge(); return done({ requestId: d.requestId, error: locked }); }
      const options = JSON.parse(d.requestDetailsJson) as CreationOptions;
      const origin = originOf(options);
      if (!origin) return done({ requestId: d.requestId, error: { name: "NotAllowedError", message: "Kolo couldn't tell which site asked." } });

      const rpId = options.rp.id ?? new URL(origin).hostname;
      const mine = (await allPasskeys()).map(x => x.passkey);
      if (alreadyRegistered(mine, options, rpId)) {
        // The spec's way of saying "you already have one of these".
        return done({ requestId: d.requestId, error: { name: "InvalidStateError", message: "This site already has a passkey from Kolo." } });
      }

      const { responseJson, passkey } = await createPasskey(options, origin);
      const item: Item = {
        kind: "passkey",
        title: options.rp.name || rpId,
        fields: { username: passkey.userName, url: `https://${rpId}` },
        passkey,
        createdAt: Date.now(),
      };
      await saveItem(null, item);
      await touch();
      void sync();
      done({ requestId: d.requestId, responseJson });
    } catch (e) {
      done({
        requestId: d.requestId,
        error: e instanceof Unsupported
          ? { name: "NotSupportedError", message: (e as Error).message }
          : { name: "NotAllowedError", message: (e as Error).message || "Kolo couldn't make that passkey." },
      });
    }
  });

  p.onGetRequest.addListener(async d => {
    const done = (r: chrome.webAuthenticationProxy.GetResponseDetails) => p.completeGetRequest(r);
    try {
      if (!(await isUnlocked())) { await nudge(); return done({ requestId: d.requestId, error: locked }); }
      const options = JSON.parse(d.requestDetailsJson) as RequestOptions;
      const origin = originOf(options);
      const found = await allPasskeys();
      const [best] = matchPasskeys(found.map(x => x.passkey), options, origin);
      if (!best) {
        return done({ requestId: d.requestId, error: { name: "NotAllowedError", message: "Kolo has no passkey for this site." } });
      }
      const { responseJson, counter } = await assertPasskey(options, best, origin);
      const holder = found.find(x => x.passkey.credentialId === best.credentialId)!;
      await saveItem(holder.id, { ...holder.item, passkey: { ...best, counter, lastUsedAt: Date.now() } });
      await touch();
      void sync();
      done({ requestId: d.requestId, responseJson });
    } catch (e) {
      done({ requestId: d.requestId, error: { name: "NotAllowedError", message: (e as Error).message || "Kolo couldn't sign in with that passkey." } });
    }
  });
}

/** Ask to be unlocked, without stealing focus from whatever the person was doing. */
async function nudge() {
  try {
    await api.action.setBadgeText({ text: "!" });
    await api.action.setBadgeBackgroundColor({ color: "#C0392B" });
    await api.action.setTitle({ title: "Kolo is locked — a site asked for a passkey" });
    setTimeout(() => { void api.action.setBadgeText({ text: "" }); void api.action.setTitle({ title: "Kolo" }); }, 30_000);
  } catch { /* badges are a nicety */ }
}
