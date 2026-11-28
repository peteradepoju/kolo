// Signing in from an extension.
//
// A browser extension can't use Google's pop-up JavaScript library, so it asks the browser to run
// the OAuth flow for it (chrome.identity / browser.identity). The client ID is the same public one
// the web app uses; there is no client secret anywhere. The token lasts about an hour and is kept
// in memory-only session storage, never on disk.

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const SCOPES = ["openid", "email", "profile", "https://www.googleapis.com/auth/drive.file"].join(" ");

export interface Token { access: string; exp: number }

export const api = (globalThis as unknown as { browser?: typeof chrome }).browser ?? chrome;

export async function clientId(): Promise<string> {
  const { clientId } = await api.storage.local.get("clientId");
  return (clientId as string) ?? "";
}
export const setClientId = (id: string) => api.storage.local.set({ clientId: id.trim() });

export async function account(): Promise<string> {
  const { account } = await api.storage.local.get("account");
  return (account as string) ?? "";
}

async function cached(): Promise<Token | null> {
  const { token } = await api.storage.session.get("token");
  const t = token as Token | undefined;
  return t && t.exp > Date.now() + 30_000 ? t : null;
}

/**
 * A Google access token. `interactive` opens the browser's own sign-in window, which can only
 * happen from a click — the background worker asks for a silent one and gives up quietly.
 */
export async function getToken(interactive: boolean): Promise<string | null> {
  const hit = await cached();
  if (hit) return hit.access;
  const id = await clientId();
  if (!id) return null;
  const redirect = api.identity.getRedirectURL();
  const url = new URL(AUTH);
  url.searchParams.set("client_id", id);
  url.searchParams.set("response_type", "token");
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("prompt", interactive ? "consent" : "none");
  const saved = await account();
  if (saved) url.searchParams.set("login_hint", saved);

  let redirected: string | undefined;
  try {
    redirected = await api.identity.launchWebAuthFlow({ url: url.toString(), interactive });
  } catch { return null; }
  if (!redirected) return null;
  const hash = new URLSearchParams(new URL(redirected).hash.slice(1));
  const access = hash.get("access_token");
  if (!access) return null;
  const token: Token = { access, exp: Date.now() + (Number(hash.get("expires_in")) || 3600) * 1000 };
  await api.storage.session.set({ token });
  if (!saved) {
    try {
      const who = await (await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { authorization: `Bearer ${access}` } })).json();
      if (who?.email) await api.storage.local.set({ account: who.email });
    } catch { /* the email is only used as a hint next time */ }
  }
  return access;
}

export class NeedsSignIn extends Error { constructor() { super("Sign in to Google again"); } }

export async function gfetch(url: string, init: RequestInit = {}, interactive = false): Promise<Response> {
  const token = await getToken(interactive);
  if (!token) throw new NeedsSignIn();
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    await api.storage.session.remove("token");
    throw new NeedsSignIn();
  }
  return res;
}

export async function gjson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await gfetch(url, init);
  if (!res.ok) throw new Error(`Google ${res.status}`);
  return res.status === 204 ? (undefined as T) : (res.json() as Promise<T>);
}

export async function signOut() {
  await api.storage.session.remove("token");
  await api.storage.local.remove("account");
}
