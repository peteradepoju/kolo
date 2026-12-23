import { hostOf } from "../../../src/lib/model";
import type { Entry } from "./store";

// Which saved logins belong to the page in front of you.
//
// Matching is on the registrable domain, so an item saved for example.com fills on
// accounts.example.com — but never on example.com.evil.test, which is the trick that catches
// managers matching on "contains". Nothing is filled without the host lining up exactly.

// A short public-suffix list: the parts after which a name belongs to someone else. Without
// "github.io" in here, a password saved for alice.github.io would be offered to bob.github.io,
// which is a different person's site. This is the busiest corner of the real list, not all of it.
const PUBLIC_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "co.za", "com.ng", "org.ng", "gov.ng", "edu.ng", "com.gh",
  "com.au", "net.au", "org.au", "co.nz", "com.br", "co.in", "co.jp", "co.kr", "com.sg", "com.my",
  "com.mx", "com.ar", "co.il", "com.tr", "com.cn", "com.hk", "com.tw", "co.ke", "com.eg",
  // Hosting where every customer gets a subdomain:
  "github.io", "gitlab.io", "pages.dev", "workers.dev", "vercel.app", "netlify.app", "web.app",
  "firebaseapp.com", "herokuapp.com", "onrender.com", "fly.dev", "glitch.me", "repl.co",
  "blogspot.com", "wordpress.com", "myshopify.com", "sharepoint.com", "zendesk.com", "atlassian.net",
]);

/** example.co.uk from shop.example.co.uk; example.com from accounts.example.com. */
export function registrable(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const parts = h.split(".");
  if (parts.length <= 2) return h;
  const lastTwo = parts.slice(-2).join(".");
  return PUBLIC_SUFFIXES.has(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
}

/**
 * Two hosts belong to the same site when their registrable domain is identical — so a login saved
 * for example.com fills on accounts.example.com and the other way round, which is what every
 * password manager does and what people expect. A name that merely *contains* the site, such as
 * example.com.evil.test, has a different registrable domain and is refused.
 */
export const sameSite = (a: string, b: string) => !!a && !!b && registrable(a) === registrable(b);

/**
 * Why a page is not safe to fill into. Kolo refuses rather than warns: a password manager that
 * types a password into the wrong place is worse than one that does nothing.
 */
export type Refusal = "not-a-web-page" | "insecure" | "look-alike-name";

export function refuseToFill(pageUrl: string): Refusal | null {
  let url: URL;
  try { url = new URL(pageUrl); } catch { return "not-a-web-page"; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "not-a-web-page";
  if (url.protocol !== "https:") {
    // http://localhost is where people develop; everything else in the clear is a trap.
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (!(url.protocol === "http:" && local)) return "insecure";
  }
  // A name written in another alphabet can be drawn to look exactly like a familiar one
  // (аррӏе.com in Cyrillic). The browser shows it as punycode; a saved item never matches that,
  // but refusing outright means a near-miss can't be filled by accident either.
  if (url.hostname.split(".").some(part => part.startsWith("xn--"))) return "look-alike-name";
  return null;
}

export const REFUSAL_TEXT: Record<Refusal, string> = {
  "not-a-web-page": "This isn't a web page Kolo can fill.",
  insecure: "This page isn't using HTTPS, so anything typed into it travels in the clear.",
  "look-alike-name": "This site's name is written in another alphabet and may be imitating a site you know.",
};

/** The logins saved for this page, best match first. Empty when the page is refused outright. */
export function matches(entries: Entry[], pageUrl: string): Entry[] {
  if (refuseToFill(pageUrl)) return [];
  let host: string;
  try { host = new URL(pageUrl).hostname; } catch { return []; }
  const out = entries.filter(e => {
    if (e.item.kind !== "login") return false;
    const url = e.item.fields.url;
    return !!url && sameSite(hostOf(url), host);
  });
  // An item whose host matches in full (accounts.example.com, not just example.com) first.
  return out.sort((a, b) => Number(hostOf(b.item.fields.url ?? "") === host) - Number(hostOf(a.item.fields.url ?? "") === host));
}
