import { api, getToken, signOut } from "./common/auth";
import { lock, sessionKey, touch, unlock } from "./common/session";
import { items, keyRecord, saveItem } from "./common/store";
import { matches, REFUSAL_TEXT, refuseToFill } from "./common/match";
import { sync } from "./common/sync";
import { attach, detach, listen, passkeysOn, setPasskeys } from "./common/webauthn";
import { generatePassword } from "../../src/lib/crypto";
import type { Item } from "../../src/lib/model";

// The extension's engine room. It holds no secrets of its own: the vault key lives in session
// storage (memory only), everything else is the same ciphertext the web app syncs.

export type Message =
  | { type: "state" }
  | { type: "unlock"; password: string }
  | { type: "lock" }
  | { type: "sync"; interactive?: boolean }
  | { type: "signIn" }
  | { type: "signOut" }
  | { type: "forPage"; url: string }
  | { type: "fill"; id: string; tabId: number }
  | { type: "save"; url: string; username: string; password: string; id?: string }
  | { type: "generate"; length?: number }
  | { type: "passkeys"; on?: boolean }
  | { type: "touch" };

async function state() {
  const [key, rec, token, store] = await Promise.all([sessionKey(), keyRecord(), getToken(false), api.storage.local.get(["account", "syncedAt", "clientId"])]);
  return {
    unlocked: !!key,
    passkeys: await passkeysOn(),
    hasVault: !!rec,
    signedIn: !!token || !!store.account,
    account: (store.account as string) ?? "",
    clientId: (store.clientId as string) ?? "",
    syncedAt: (store.syncedAt as number) ?? null,
  };
}

async function handle(msg: Message, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case "state": return state();
    case "touch": return touch();
    case "unlock": {
      await unlock(msg.password);
      void sync();
      return state();
    }
    case "lock": { await lock(); return state(); }
    case "sync": return sync(msg.interactive);
    case "signIn": {
      const token = await getToken(true);
      if (!token) return { ok: false, reason: "That sign-in didn't finish" };
      return sync(true);
    }
    case "signOut": { await signOut(); return state(); }
    case "forPage": {
      const refused = refuseToFill(msg.url);
      if (refused) return { refused, why: REFUSAL_TEXT[refused] };
      const list = matches(await items(), msg.url);
      return list.map(e => ({ id: e.id, title: e.item.title, username: e.item.fields.username ?? "", hasTotp: !!e.item.fields.totp }));
    }
    case "fill": {
      const tab = await api.tabs.get(msg.tabId).catch(() => null);
      // Check the page again at the moment of filling: it may have navigated since the popup
      // listed it, and the password must never land anywhere but the site it belongs to.
      const refused = tab?.url ? refuseToFill(tab.url) : "not-a-web-page";
      if (refused) return { ok: false, why: REFUSAL_TEXT[refused] };
      const entry = (await items()).find(e => e.id === msg.id);
      if (!entry || !matches([entry], tab!.url!).length) return { ok: false, why: "That login isn't saved for this site." };
      await touch();
      await api.tabs.sendMessage(msg.tabId, {
        type: "kolo-fill",
        username: entry.item.fields.username ?? "",
        password: entry.item.fields.password ?? "",
      });
      return { ok: true };
    }
    case "save": {
      const list = await items();
      const existing = msg.id ? list.find(e => e.id === msg.id) : null;
      if (existing) {
        await saveItem(existing.id, { ...existing.item, fields: { ...existing.item.fields, username: msg.username, password: msg.password } });
      } else {
        const host = new URL(msg.url).hostname.replace(/^www\./, "");
        const item: Item = { kind: "login", title: host, fields: { username: msg.username, password: msg.password, url: new URL(msg.url).origin }, createdAt: Date.now(), changedAt: Date.now() };
        await saveItem(null, item);
      }
      void sync();
      return { ok: true };
    }
    case "generate": return { password: generatePassword(msg.length ?? 20) };
    case "passkeys": {
      if (msg.on === undefined) return { on: await passkeysOn() };
      const r = await setPasskeys(msg.on);
      return { ...r, state: await state() };
    }
    default: {
      void sender;
      return { ok: false };
    }
  }
}

api.runtime.onMessage.addListener((msg: Message, sender, reply) => {
  handle(msg, sender).then(reply).catch(e => reply({ error: (e as Error).message }));
  return true;                                    // the reply comes later
});

api.alarms.onAlarm.addListener(a => {
  if (a.name === "lock") void lock();
  if (a.name === "sync") void sync();
});

// Answering passkey requests has to be set up every time the worker starts, and Chrome only
// routes them here while Kolo is attached — which it only is when you have switched it on.
listen();
void passkeysOn().then(on => { if (on) void attach(); else void detach(); });

api.runtime.onInstalled.addListener(() => {
  api.alarms.create("sync", { periodInMinutes: 15 });
  void sync();
});
api.runtime.onStartup?.addListener(() => { void sync(); });
