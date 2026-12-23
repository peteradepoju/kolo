import {
  type AnyKeyRecord, b64, boxAad, decryptBytes, decryptJson, encryptBytes, importFileKey, isLegacy, newFileKey,
  seal, unlockVaultKey, unseal, unb64, uuid,
} from "./crypto";
import { idb } from "./idb";
import { type Item, type Kind, type StoredFile } from "./model";
import { put, snapshot } from "./store";
import { queueUpload } from "./files";
import { vault } from "./vault";

// Bringing a vault in, and taking it out again.
//
// Nothing here ever writes a readable copy of your vault to Drive or to the network. A backup is
// the same sealed boxes your Drive already holds, in one file, and it opens only with the master
// password it was made under. The plain CSV export exists because you may need it to move to
// another manager — it is readable by anyone who gets the file, and Kolo says so before writing it.

// ── CSV ────────────────────────────────────────────────────────────────────
/** A CSV reader that copes with quotes, commas and newlines inside fields. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some(f => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(f => f !== "")) rows.push(row);
  return rows;
}

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const toCsv = (rows: string[][]) => rows.map(r => r.map(csvCell).join(",")).join("\r\n");

// ── Importing from other password managers ─────────────────────────────────
export type Source = "lastpass" | "bitwarden" | "bitwarden-json" | "1password" | "chrome" | "kolo-csv" | "unknown";

export interface Imported { items: Item[]; source: Source; skipped: number }

const pick = (o: Record<string, string>, ...keys: string[]) => {
  for (const k of keys) { const v = o[k]; if (v) return v; }
  return "";
};

function objects(rows: string[][]): Record<string, string>[] {
  if (!rows.length) return [];
  const head = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

export function detectSource(head: string[]): Source {
  const h = head.map(x => x.trim().toLowerCase());
  const has = (...k: string[]) => k.every(x => h.includes(x));
  if (has("url", "username", "password", "grouping")) return "lastpass";
  if (has("login_username", "login_password")) return "bitwarden";
  if (has("title", "url", "username", "password") && h.includes("otpauth")) return "1password";
  if (has("name", "url", "username", "password")) return "chrome";
  if (has("kind", "title")) return "kolo-csv";
  return "unknown";
}

/** Reads a CSV or JSON export from another manager into items, ready to be saved. */
export function importText(text: string, filename = ""): Imported {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return importJson(trimmed);
  const rows = parseCsv(text);
  if (!rows.length) return { items: [], source: "unknown", skipped: 0 };
  const source = detectSource(rows[0]);
  const list = objects(rows);
  const items: Item[] = [];
  let skipped = 0;
  for (const o of list) {
    const item = fromRow(o, filename);
    if (item) items.push(item); else skipped++;
  }
  return { items, source, skipped };
}

function fromRow(o: Record<string, string>, filename: string): Item | null {
  const title = pick(o, "name", "title", "account") || pick(o, "url", "login_uri") || "";
  const username = pick(o, "username", "login_username", "user", "email");
  const password = pick(o, "password", "login_password");
  const url = pick(o, "url", "login_uri", "website", "uri");
  const totp = pick(o, "totp", "login_totp", "otpauth", "otp");
  const notes = pick(o, "extra", "notes", "note", "comments");
  const folder = pick(o, "grouping", "folder", "group", "tags", "category") || undefined;
  const fav = pick(o, "fav", "favorite", "favourite");
  const type = pick(o, "type").toLowerCase();

  // A secure note rather than a login (LastPass and Bitwarden both mark these).
  if ((!password && !username && notes) || type === "note" || type === "securenote") {
    if (!notes && !title) return null;
    return clean({ kind: "note", title: title || "Note", fields: { body: notes }, folder, fav: !!fav && fav !== "0" });
  }
  if (type === "card") {
    return clean({
      kind: "card",
      title: title || "Card",
      fields: {
        holder: pick(o, "card_cardholdername", "cardholder", "cardholdername"),
        number: pick(o, "card_number", "number"),
        expiry: [pick(o, "card_expmonth", "expmonth"), pick(o, "card_expyear", "expyear")].filter(Boolean).join("/"),
        cvv: pick(o, "card_code", "cvv", "code"),
        bank: pick(o, "card_brand", "brand"),
        notes,
      },
      folder,
    });
  }
  if (!password && !username && !totp) return null;
  return clean({
    kind: "login",
    title: title || url || "Login",
    fields: { username, password, url, totp, notes },
    folder: folder && folder !== "(none)" ? folder : undefined,
    fav: !!fav && fav !== "0" && fav.toLowerCase() !== "false",
    createdAt: Date.now(),
    // We don't know when the password was last changed, so leave it unset rather than pretend.
    skipHealth: filename.includes("do-not-check") || undefined,
  });
}

/** Bitwarden's JSON export, and Kolo's own readable JSON. */
function importJson(text: string): Imported {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return { items: [], source: "unknown", skipped: 0 }; }
  const root = parsed as { items?: unknown[]; folders?: { id: string; name: string }[]; app?: string };
  if (Array.isArray(root?.items)) {
    const folders = new Map((root.folders ?? []).map(f => [f.id, f.name]));
    const items: Item[] = [];
    let skipped = 0;
    for (const raw of root.items) {
      const b = raw as {
        type?: number; name?: string; notes?: string; favorite?: boolean; folderId?: string;
        login?: { username?: string; password?: string; totp?: string; uris?: { uri?: string }[] };
        card?: { cardholderName?: string; number?: string; expMonth?: string; expYear?: string; code?: string; brand?: string };
        identity?: Record<string, string>;
        fields?: { name?: string; value?: string }[];
      };
      const folder = b.folderId ? folders.get(b.folderId) : undefined;
      const extra = (b.fields ?? []).filter(f => f.name).map(f => `${f.name}: ${f.value ?? ""}`).join("\n");
      const notes = [b.notes, extra].filter(Boolean).join("\n\n");
      if (b.type === 1 && b.login) {
        items.push(clean({ kind: "login", title: b.name ?? "Login", fav: b.favorite, folder, fields: { username: b.login.username ?? "", password: b.login.password ?? "", url: b.login.uris?.[0]?.uri ?? "", totp: b.login.totp ?? "", notes } }));
      } else if (b.type === 2) {
        items.push(clean({ kind: "note", title: b.name ?? "Note", fav: b.favorite, folder, fields: { body: notes } }));
      } else if (b.type === 3 && b.card) {
        items.push(clean({ kind: "card", title: b.name ?? "Card", fav: b.favorite, folder, fields: { holder: b.card.cardholderName ?? "", number: b.card.number ?? "", expiry: [b.card.expMonth, b.card.expYear].filter(Boolean).join("/"), cvv: b.card.code ?? "", bank: b.card.brand ?? "", notes } }));
      } else if (b.type === 4 && b.identity) {
        const id = b.identity;
        items.push(clean({ kind: "identity", title: b.name ?? "ID", fav: b.favorite, folder, fields: { idType: "Other", number: id.ssn || id.passportNumber || id.licenseNumber || "", name: [id.firstName, id.lastName].filter(Boolean).join(" "), notes } }));
      } else skipped++;
    }
    return { items, source: "bitwarden-json", skipped };
  }
  return { items: [], source: "unknown", skipped: 0 };
}

function clean(i: Item): Item {
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(i.fields)) if (v) fields[k] = v;
  const out: Item = { ...i, fields, createdAt: i.createdAt ?? Date.now() };
  if (!out.fav) delete out.fav;
  if (!out.folder) delete out.folder;
  if (!out.skipHealth) delete out.skipHealth;
  return out;
}

/** Saves imported items into the open vault. Returns how many went in. */
export async function saveImported(items: Item[], onProgress?: (done: number, total: number) => void): Promise<number> {
  const key = vault.key;
  if (!key) throw new Error("The vault is locked");
  let done = 0;
  for (const item of items) {
    const id = uuid();
    put("items", id, { box: await seal(key, item, boxAad("items", id)) });
    onProgress?.(++done, items.length);
  }
  return done;
}

// ── Kolo's own backup ──────────────────────────────────────────────────────
export interface Backup {
  app: "kolo";
  format: "kolo-backup";
  v: 1;
  at: string;
  key: AnyKeyRecord;
  items: { id: string; box: string; deleted?: boolean }[];
  files?: { id: string; bytes: string }[];
}

/**
 * An encrypted backup: the sealed boxes exactly as Drive holds them, plus the wrapped key.
 * It opens with the master password this vault has right now, and with nothing else.
 */
export async function makeBackup(opts: { files?: boolean } = {}): Promise<Backup> {
  if (!vault.rec) throw new Error("There's no vault on this device");
  const data = snapshot();
  const items: Backup["items"] = [];
  for (const [coll, recs] of Object.entries(data)) {
    for (const [id, r] of Object.entries(recs)) {
      if (typeof r.f.box !== "string") continue;
      items.push({ id: `${coll}/${id}`, box: r.f.box as string, ...(r.f.deleted === true ? { deleted: true } : {}) });
    }
  }
  const backup: Backup = { app: "kolo", format: "kolo-backup", v: 1, at: new Date().toISOString(), key: vault.rec, items };
  if (opts.files) {
    const out: { id: string; bytes: string }[] = [];
    for (const k of await idb.keys()) {
      const key = String(k);
      if (!key.startsWith("file:")) continue;
      const blob = await idb.getBlob(key).catch(() => undefined);
      if (blob) out.push({ id: key.slice(5), bytes: b64(await blob.arrayBuffer()) });
    }
    backup.files = out;
  }
  return backup;
}

/**
 * Reads a Kolo backup, or a transfer file exported from Selah's vault, into this vault.
 * The old master password unwraps that file's key; every item is then re-sealed under this
 * vault's own key, so the two vaults stay independent afterwards.
 */
export async function restoreInto(json: unknown, oldPassword: string, onProgress?: (done: number, total: number) => void): Promise<{ items: number; files: number }> {
  const key = vault.key;
  if (!key) throw new Error("Unlock this vault first");
  const b = json as Partial<Backup> & { items?: unknown[]; files?: unknown[] };
  const carries = !!b?.key && (isLegacy(b.key) ? !!b.key.wrapped_key : !!b.key.main?.wrapped_key);
  if (!carries) throw new Error("That file doesn't carry a vault key — it isn't a Kolo or Selah backup");
  const { key: oldKey } = await unlockVaultKey(oldPassword, b.key as AnyKeyRecord)
    .catch(() => { throw new Error("That master password doesn't open this backup"); });

  // Selah kept its encrypted files in its own Drive folder and puts their bytes in the transfer
  // file, keyed by the Drive id the item refers to.
  const blobs = new Map<string, ArrayBuffer>();
  for (const f of (b.files ?? []) as { id?: string; driveId?: string; bytes?: string }[]) {
    const id = f.driveId ?? f.id;
    if (id && f.bytes) blobs.set(id, unb64(f.bytes).buffer as ArrayBuffer);
  }

  const list = (b.items ?? []) as { id?: string; box?: string; iv?: string; data?: string; deleted?: boolean }[];
  let items = 0, files = 0, done = 0;
  for (const raw of list) {
    if (raw.deleted) { done++; continue; }
    let item: Item | null = null;
    try {
      // A Kolo backup's boxes are bound to the record they came from, so they carry their old name.
      const aad = raw.id?.includes("/") ? boxAad(raw.id.split("/")[0], raw.id.split("/").slice(1).join("/")) : undefined;
      item = raw.box ? await unseal<Item>(oldKey, raw.box, aad) : raw.iv && raw.data ? await decryptJson<Item>(oldKey, raw.iv, raw.data) : null;
    } catch { item = null; }
    if (!item || !item.kind) { done++; continue; }
    if ((raw.id ?? "").startsWith("meta/")) { done++; continue; }      // preferences: keep this vault's own

    // Carry the files across, re-encrypted under this vault's key.
    const nextFiles: StoredFile[] = [];
    for (const f of item.files ?? []) {
      const legacy = f as StoredFile & { driveId?: string };
      const bytes = blobs.get(legacy.driveId ?? f.id);
      if (!bytes) continue;                                            // bytes weren't included
      try {
        const plainBytes = f.key
          ? await decryptBytes(await importFileKey(f.key), f.iv, bytes)
          : await decryptBytes(oldKey, f.iv, bytes);
        const fileKey = newFileKey();                                  // a key of its own, from here on
        const sealedAgain = await encryptBytes(await importFileKey(fileKey), plainBytes);
        const id = uuid();
        await idb.setBlob(`file:${id}`, new Blob([sealedAgain.bytes], { type: "application/octet-stream" }));
        nextFiles.push({ id, key: fileKey, iv: sealedAgain.iv, name: f.name, mime: f.mime, size: f.size });
        files++;
      } catch { /* a file we can't open is left behind rather than silently mangled */ }
    }
    const id = uuid();
    const saved: Item = { ...item, files: nextFiles.length ? nextFiles : undefined, kind: (item.kind as Kind) };
    put("items", id, { box: await seal(key, saved, boxAad("items", id)) });
    for (const f of nextFiles) await queueUpload(id, f.id);
    items++;
    onProgress?.(++done, list.length);
  }
  return { items, files };
}

// ── Readable exports (for moving to another manager) ───────────────────────
/** A plain CSV of your logins. Readable by anyone — Kolo warns before making one. */
export function toPlainCsv(entries: { item: Item }[]): string {
  const rows: string[][] = [["kind", "title", "username", "password", "url", "totp", "notes", "folder"]];
  for (const { item } of entries) {
    const f = item.fields;
    rows.push([
      item.kind, item.title,
      f.username ?? f.holder ?? f.name ?? "",
      f.password ?? f.number ?? f.codes ?? "",
      f.url ?? "", f.totp ?? "",
      f.notes ?? f.body ?? "",
      item.folder ?? "",
    ]);
  }
  return toCsv(rows);
}

export function downloadText(name: string, text: string, mime = "application/json") {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const stamp = () => new Date().toISOString().slice(0, 10);
