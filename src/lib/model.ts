// What a vault item is. Everything in `Item` is encrypted before it is stored or synced:
// the title and the kind included, so even the shape of your vault stays private.

export type Kind = "login" | "card" | "identity" | "recovery" | "note" | "file" | "passkey";

export interface StoredFile {
  id: string;            // the name of the encrypted blob in Drive and on the device
  driveId?: string;      // where it ended up in Drive (absent until it has been uploaded)
  iv: string;            // this file's own IV
  /**
   * This file's own key, base64, kept inside the sealed item. Rotating the vault key then costs
   * nothing for files. Files written before this have no key and were encrypted with the vault
   * key of their day, which is kept in the key record's keyring so they still open.
   */
  key?: string;
  name: string;
  mime: string;
  size: number;          // the plaintext size, in bytes
}

/** A password Kolo replaced, so a bad change can be undone. Oldest last. */
export interface PastValue { value: string; at: number }

export interface Item {
  kind: Kind;
  /** For a passkey: the key pair itself, sealed inside the item like everything else. */
  passkey?: Passkey;
  title: string;
  fav?: boolean;
  folder?: string;
  fields: Record<string, string>;
  files?: StoredFile[];
  /** Previous passwords (logins) or numbers (cards), newest first, at most HISTORY_MAX. */
  history?: PastValue[];
  /** When the secret field last changed, for "this password is getting old". */
  changedAt?: number;
  createdAt?: number;
  /** Left out of the password-health report on purpose ("I know, it's a throwaway"). */
  skipHealth?: boolean;
}

import type { Passkey } from "./passkeys";

export const HISTORY_MAX = 12;

/** Vault-wide preferences. Synced, and encrypted like everything else. */
export interface Prefs {
  ageMonths: number;        // warn about passwords older than this (0 = never)
  breachCheck: boolean;     // ask Have I Been Pwned about password hashes (k-anonymity)
  genLength: number;
  genUpper: boolean;
  genDigits: boolean;
  genSymbols: boolean;
  genWords: number;
  genMode: "password" | "passphrase";
}
export const DEFAULT_PREFS: Prefs = {
  ageMonths: 12,
  breachCheck: false,
  genLength: 20,
  genUpper: true,
  genDigits: true,
  genSymbols: true,
  genWords: 4,
  genMode: "password",
};

/** The secret field that counts as "the password" for history, health and autofill. */
export const SECRET_FIELD: Record<Kind, string | null> = {
  login: "password",
  card: "number",
  identity: "number",
  recovery: "codes",
  note: null,
  file: null,
  passkey: null,
};

export const KINDS: { kind: Kind; label: string; hint: string; madeByExtension?: boolean }[] = [
  { kind: "login", label: "Password", hint: "A website or app login, with its 2FA codes" },
  { kind: "card", label: "Bank card", hint: "Card number, expiry, CVV, PIN" },
  { kind: "identity", label: "ID & documents", hint: "NIN, BVN, passport, licence — with photos" },
  { kind: "recovery", label: "Recovery codes", hint: "Backup codes, passkey and seed-phrase backups" },
  { kind: "note", label: "Secure note", hint: "Anything private, in writing" },
  { kind: "file", label: "Photos & files", hint: "Private pictures, videos, documents" },
  { kind: "passkey", label: "Passkey", hint: "Sign in with no password at all", madeByExtension: true },
];

export interface FieldDef {
  key: string;
  label: string;
  secret?: boolean;
  multiline?: boolean;
  placeholder?: string;
  type?: "url" | "totp" | "password" | "select";
  options?: string[];
  mono?: boolean;
}

export const FIELDS: Record<Kind, FieldDef[]> = {
  login: [
    { key: "username", label: "Username or email", placeholder: "you@example.com" },
    { key: "password", label: "Password", secret: true, type: "password", mono: true },
    { key: "url", label: "Website", type: "url", placeholder: "https://…" },
    { key: "totp", label: "2FA secret (authenticator)", secret: true, type: "totp", placeholder: "Secret key or otpauth:// link", mono: true },
    { key: "notes", label: "Notes", multiline: true },
  ],
  card: [
    { key: "holder", label: "Name on card" },
    { key: "number", label: "Card number", secret: true, mono: true, placeholder: "5399 •••• •••• ••••" },
    { key: "expiry", label: "Expiry", placeholder: "MM/YY", mono: true },
    { key: "cvv", label: "CVV", secret: true, mono: true },
    { key: "pin", label: "PIN", secret: true, mono: true },
    { key: "bank", label: "Bank", placeholder: "e.g. GTBank, Access, Kuda" },
    { key: "notes", label: "Notes", multiline: true },
  ],
  identity: [
    { key: "idType", label: "Type", type: "select", options: ["NIN", "BVN", "International passport", "Driver's licence", "Voter's card", "TIN", "Other"] },
    { key: "number", label: "Number", secret: true, mono: true },
    { key: "name", label: "Full name" },
    { key: "issued", label: "Issued", placeholder: "e.g. 12/03/2022" },
    { key: "expiry", label: "Expires" },
    { key: "notes", label: "Notes", multiline: true },
  ],
  recovery: [
    { key: "service", label: "For", placeholder: "e.g. Google account, Binance, iCloud" },
    { key: "codes", label: "Codes or phrase", secret: true, multiline: true, mono: true },
    { key: "notes", label: "Notes", multiline: true },
  ],
  note: [{ key: "body", label: "Note", multiline: true }],
  file: [{ key: "notes", label: "Notes", multiline: true }],
  // A passkey has no fields to type: the extension makes it and the item sheet shows what it is.
  passkey: [{ key: "notes", label: "Notes", multiline: true }],
};

export const emptyItem = (kind: Kind): Item => ({ kind, title: "", fields: {}, createdAt: Date.now() });

export function hostOf(url: string) {
  try { return new URL(url.includes("://") ? url : `https://${url}`).hostname.replace(/^www\./, ""); } catch { return url; }
}

/** The one line shown under an item's name in the list. */
export function subtitle(i: Item): string {
  const f = i.fields;
  switch (i.kind) {
    case "login": return f.username || (f.url ? hostOf(f.url) : "");
    case "card": return [f.bank, f.number ? `•••• ${f.number.replace(/\D/g, "").slice(-4)}` : ""].filter(Boolean).join(" · ");
    case "identity": return [f.idType, f.name].filter(Boolean).join(" · ");
    case "recovery": return f.service ?? "";
    case "note": return (f.body ?? "").replace(/\s+/g, " ").slice(0, 70);
    case "file": return `${i.files?.length ?? 0} file${i.files?.length === 1 ? "" : "s"}`;
    case "passkey": return [i.passkey?.userName, i.passkey?.rpId].filter(Boolean).join(" · ");
  }
}

/** Letters for the little tile in the list, when there's no favicon to show. */
export function initials(title: string) {
  const parts = title.trim().split(/[\s.\-_]+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}
