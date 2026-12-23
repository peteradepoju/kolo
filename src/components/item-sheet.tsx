import { Check, Clock, Copy, Download, ExternalLink, Eye, EyeOff, FileText, Film, Image as ImageIcon, Pencil, Plus, RefreshCw, ShieldCheck, Star, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copySecret } from "../lib/clipboard";
import { generatePassword, strength } from "../lib/crypto";
import { fileBlob, forgetFile, MAX_FILE, prepareFile, prettySize, queueUpload, saveFileToDisk } from "../lib/files";
import { deleteItem, saveItem, usePrefs } from "../lib/items";
import { FIELDS, type FieldDef, hostOf, type Item, type Kind, KINDS, SECRET_FIELD, type StoredFile } from "../lib/model";
import { parseTotp, totp } from "../lib/totp";
import { syncNow } from "../lib/sync";
import { Button, cx, IconBtn, Modal, Spinner, StrengthBar, toast, useConfirm } from "./ui";
import { KindIcon } from "./kind-icon";

// One item, open. Secrets stay hidden until asked for, and a copied one leaves the clipboard
// again half a minute later.

export function ItemSheet({ open, onClose, id, item, newKind }: { open: boolean; onClose: () => void; id: string | null; item: Item | null; newKind: Kind | null }) {
  return (
    <Modal open={open} onClose={onClose} bare>
      {open && (id && item
        ? <View key={id} id={id} item={item} onClose={onClose} />
        : newKind
          ? <Edit id={null} item={{ kind: newKind, title: "", fields: {}, files: [] }} onDone={onClose} onCancel={onClose} />
          : null)}
    </Modal>
  );
}

const kindLabel = (k: Kind) => KINDS.find(x => x.kind === k)!.label;

function View({ id, item, onClose }: { id: string; item: Item; onClose: () => void }) {
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState<StoredFile | null>(null);
  const [history, setHistory] = useState(false);
  if (editing) return <Edit id={id} item={item} onDone={() => setEditing(false)} onCancel={() => setEditing(false)} />;
  const defs = FIELDS[item.kind].filter(f => item.fields[f.key]);
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className="grid size-10 place-items-center rounded-xl bg-surface-2 text-accent"><KindIcon kind={item.kind} size={20} /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-medium">{item.title || kindLabel(item.kind)}</p>
          <p className="text-[12px] text-muted">{kindLabel(item.kind)}{item.folder ? ` · ${item.folder}` : ""}</p>
        </div>
        <IconBtn label={item.fav ? "Remove from favourites" : "Add to favourites"} onClick={() => void saveItem(id, { ...item, fav: !item.fav })} className={item.fav ? "text-warning" : ""}>
          <Star size={17} className={item.fav ? "fill-current" : ""} />
        </IconBtn>
        <IconBtn label="Edit" onClick={() => setEditing(true)}><Pencil size={16} /></IconBtn>
        <IconBtn label="Close" onClick={onClose}><X size={17} /></IconBtn>
      </div>

      <div className="space-y-2 p-4">
        {item.kind === "passkey" && item.passkey && <PasskeyPanel passkey={item.passkey} />}
        {defs.map(f => <FieldView key={f.key} def={f} value={item.fields[f.key]} />)}
        {!defs.length && !item.files?.length && <p className="py-6 text-center text-[13px] text-muted">Nothing saved here yet. Tap the pencil to fill it in.</p>}

        {!!item.files?.length && (
          <div className="pt-1">
            <p className="mb-1.5 text-[12px] font-medium text-muted">Files</p>
            <div className="grid grid-cols-3 gap-2">
              {item.files.map(f => <Tile key={f.id} file={f} onOpen={() => setViewing(f)} />)}
            </div>
          </div>
        )}

        {!!item.history?.length && (
          <div className="pt-1">
            <button onClick={() => setHistory(h => !h)} className="flex items-center gap-1.5 text-[12.5px] text-muted hover:text-fg">
              <Clock size={14} /> {item.history.length} previous {item.history.length === 1 ? "value" : "values"}
            </button>
            {history && (
              <div className="mt-2 space-y-1.5">
                {item.history.map((h, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-xl border border-border px-3 py-2">
                    <span className="secret min-w-0 flex-1 text-[13px] text-muted">{h.value}</span>
                    <span className="text-[11px] text-faint whitespace-nowrap">{new Date(h.at).toLocaleDateString()}</span>
                    <IconBtn label="Copy this old value" onClick={() => void copySecret(h.value, "Old value copied")}><Copy size={14} /></IconBtn>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <Viewer file={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

/**
 * A passkey has nothing to copy: the private half never leaves the vault, and the extension is
 * what proves you hold it. So this shows what it is and where it works, and nothing to type.
 */
function PasskeyPanel({ passkey }: { passkey: NonNullable<Item["passkey"]> }) {
  const when = (n?: number) => (n ? new Date(n).toLocaleDateString() : "never");
  return (
    <div className="rounded-xl border border-accent/30 bg-accent-soft p-3">
      <p className="flex items-center gap-2 text-[13px] font-medium text-accent-strong dark:text-accent">
        <ShieldCheck size={15} /> Passkey — nothing to type, nothing to phish
      </p>
      <dl className="mt-2 space-y-1 text-[12.5px] text-muted">
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-faint">Site</dt><dd className="truncate">{passkey.rpId}</dd></div>
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-faint">Account</dt><dd className="truncate">{passkey.userName || passkey.userDisplayName || "—"}</dd></div>
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-faint">Made</dt><dd>{when(passkey.createdAt)}</dd></div>
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-faint">Last used</dt><dd>{when(passkey.lastUsedAt)}</dd></div>
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-faint">Sign-ins</dt><dd className="tabular">{passkey.counter}</dd></div>
      </dl>
      <p className="mt-2 text-[11.5px] text-faint">
        Works wherever this vault is, through the Kolo extension. Deleting it here means that site can no longer sign you in with it.
      </p>
    </div>
  );
}

function FieldView({ def, value }: { def: FieldDef; value: string }) {
  const [show, setShow] = useState(!def.secret);
  if (def.type === "totp") return <TotpField secret={value} />;
  const shown = show ? value : def.multiline ? "•••••• (hidden)" : "•".repeat(Math.min(16, Math.max(8, value.length)));
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2.5">
      <p className="text-[11px] font-medium text-faint">{def.label}</p>
      <div className="flex items-start gap-1">
        <p className={cx("min-w-0 flex-1 whitespace-pre-wrap break-words py-0.5 text-[15px]", def.mono && "secret")}>{shown}</p>
        {def.secret && <IconBtn label={show ? `Hide ${def.label}` : `Show ${def.label}`} onClick={() => setShow(!show)}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</IconBtn>}
        {def.type === "url" && (
          <a href={value.includes("://") ? value : `https://${value}`} target="_blank" rel="noreferrer noopener" aria-label="Open the website"
            className="inline-grid size-9 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-fg"><ExternalLink size={15} /></a>
        )}
        <IconBtn label={`Copy ${def.label}`} onClick={() => void copySecret(value, `${def.label} copied`)}><Copy size={15} /></IconBtn>
      </div>
    </div>
  );
}

export function TotpField({ secret, compact }: { secret: string; compact?: boolean }) {
  const [code, setCode] = useState<{ code: string; remaining: number; period: number } | null>(null);
  const cfg = parseTotp(secret);
  useEffect(() => {
    if (!cfg) return;
    let alive = true;
    const tick = () => void totp(cfg).then(c => alive && setCode(c));
    tick();
    const t = setInterval(tick, 1000);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret]);
  if (!cfg) return <div className="rounded-xl border border-danger/40 px-3 py-2.5 text-[12px] text-danger">That 2FA secret isn&apos;t one Kolo can read</div>;
  return (
    <div className={cx("flex items-center gap-3 rounded-xl border border-accent/30 bg-accent-soft px-3", compact ? "py-2" : "py-2.5")}>
      <div className="flex-1 min-w-0">
        {!compact && <p className="text-[11px] font-medium text-faint">2FA code</p>}
        <p className={cx("secret font-medium text-accent-strong dark:text-accent", compact ? "text-[20px]" : "text-[24px]")}>
          {code ? `${code.code.slice(0, 3)} ${code.code.slice(3)}` : "··· ···"}
        </p>
      </div>
      {code && (
        <svg viewBox="0 0 36 36" className="size-9 -rotate-90 flex-none" role="img" aria-label={`${code.remaining} seconds left`}>
          <circle cx="18" cy="18" r="15" fill="none" stroke="var(--border)" strokeWidth="3" />
          <circle cx="18" cy="18" r="15" fill="none" stroke={code.remaining <= 5 ? "var(--danger)" : "var(--accent)"} strokeWidth="3"
            strokeDasharray={94.2} strokeDashoffset={94.2 * (1 - code.remaining / code.period)} strokeLinecap="round" />
        </svg>
      )}
      <IconBtn label="Copy the 2FA code" onClick={() => code && void copySecret(code.code, "Code copied")}><Copy size={16} /></IconBtn>
    </div>
  );
}

function Tile({ file, onOpen, onRemove }: { file: StoredFile; onOpen: () => void; onRemove?: () => void }) {
  const isImg = file.mime.startsWith("image/"), isVid = file.mime.startsWith("video/");
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => {
    if (!isImg) return;
    let url: string | null = null, alive = true;
    void fileBlob(file).then(b => {
      if (!b || !alive) return;
      url = URL.createObjectURL(b);
      setThumb(url);
    }).catch(() => {});
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.id]);
  return (
    <div className="relative">
      <button type="button" onClick={onOpen} title={`${file.name} · ${prettySize(file.size)}`}
        className="block aspect-square w-full overflow-hidden rounded-xl border border-border bg-surface-2">
        {thumb
          ? <img src={thumb} alt="" className="size-full object-cover" />
          : <span className="grid size-full place-items-center text-muted">{isVid ? <Film size={22} /> : isImg ? <ImageIcon size={22} /> : <FileText size={22} />}</span>}
        {!isImg && <span className="absolute inset-x-0 bottom-0 truncate bg-black/55 px-1.5 py-0.5 text-[10px] text-white">{file.name}</span>}
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${file.name}`} className="absolute right-1 top-1 grid size-7 place-items-center rounded-full bg-black/60 text-white">
          <X size={14} />
        </button>
      )}
    </div>
  );
}

/** Decrypts a file and shows it. The readable copy exists only in this tab's memory. */
function Viewer({ file, onClose }: { file: StoredFile | null; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return;
    let alive = true, made: string | null = null;
    setUrl(null); setError("");
    void (async () => {
      try {
        const blob = await fileBlob(file);
        if (!blob) throw new Error("That file isn't on this device, and Drive couldn't be reached");
        made = URL.createObjectURL(blob);
        if (alive) setUrl(made); else URL.revokeObjectURL(made);
      } catch (e) { if (alive) setError((e as Error).message); }
    })();
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [file]);
  if (!file) return null;
  return (
    <div className="fixed inset-0 z-[80] flex flex-col bg-black/95" role="dialog" aria-label={file.name}>
      <div className="flex items-center gap-2 px-3 py-2 text-white safe-top">
        <p className="min-w-0 flex-1 truncate text-[13px]">{file.name} · {prettySize(file.size)}</p>
        <button onClick={() => void saveFileToDisk(file)} aria-label="Save a copy" className="grid size-10 place-items-center rounded-full hover:bg-white/10"><Download size={18} /></button>
        <button onClick={onClose} aria-label="Close" className="grid size-10 place-items-center rounded-full hover:bg-white/10"><X size={20} /></button>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center p-2">
        {error ? <p className="text-[13px] text-red-300">{error}</p>
          : !url ? <div className="text-center text-white/70"><Spinner /><p className="mt-2 text-[12px]">Decrypting…</p></div>
          : file.mime.startsWith("image/") ? <img src={url} alt={file.name} className="max-h-full max-w-full object-contain" />
          : file.mime.startsWith("video/") ? <video src={url} controls autoPlay playsInline className="max-h-full max-w-full" />
          : file.mime.startsWith("audio/") ? <audio src={url} controls autoPlay />
          : file.mime === "application/pdf" ? <iframe src={url} title={file.name} className="size-full rounded bg-white" />
          : <a href={url} download={file.name} className="rounded-full bg-white px-4 py-2 text-[14px] font-medium text-black">Save {file.name}</a>}
      </div>
    </div>
  );
}

function Edit({ id, item, onDone, onCancel }: { id: string | null; item: Item; onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState(item.title);
  const [folder, setFolder] = useState(item.folder ?? "");
  const [fields, setFields] = useState<Record<string, string>>(item.fields);
  const [files, setFiles] = useState<StoredFile[]>(item.files ?? []);
  const [working, setWorking] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [skipHealth, setSkipHealth] = useState(!!item.skipHealth);
  const dropped = useRef<StoredFile[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const confirm = useConfirm();
  const { prefs } = usePrefs();
  const set = (k: string, v: string) => setFields(f => ({ ...f, [k]: v }));

  const add = async (list: File[]) => {
    for (const f of list) {
      if (f.size > MAX_FILE) { toast(`${f.name} is larger than 25 MB`, { tone: "error" }); continue; }
      setWorking(w => [...w, f.name]);
      try { const sf = await prepareFile(f); setFiles(fs => [...fs, sf]); }
      catch (e) { toast((e as Error).message, { tone: "error" }); }
      finally { setWorking(w => w.filter(n => n !== f.name)); }
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const clean = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      const name = title.trim() || (item.kind === "login" && clean.url ? hostOf(clean.url) : kindLabel(item.kind));
      const savedId = await saveItem(id, {
        ...item, title: name, folder: folder.trim() || undefined, fields: clean,
        files: files.length ? files : undefined, skipHealth: skipHealth || undefined,
      });
      for (const f of files) if (!f.driveId) await queueUpload(savedId, f.id);
      for (const f of dropped.current) await forgetFile(f).catch(() => {});
      toast(id ? "Saved" : "Added to your vault");
      void syncNow();
      onDone();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setSaving(false); }
  };

  const secretField = SECRET_FIELD[item.kind];

  return (
    <form onSubmit={e => { e.preventDefault(); void save(); }} className="flex flex-col">
      <div className="space-y-3 p-4">
        <p className="flex items-center gap-2 text-[13px] font-medium text-muted">
          <KindIcon kind={item.kind} size={16} /> {id ? "Edit" : "New"} {kindLabel(item.kind).toLowerCase()}
        </p>
        <input autoFocus={!id} value={title} onChange={e => setTitle(e.target.value)} aria-label="Name"
          placeholder={item.kind === "login" ? "Name, e.g. Gmail, GTBank app" : item.kind === "card" ? "e.g. GTBank Mastercard" : item.kind === "file" ? "e.g. Family photos" : "Name"}
          className="field h-12 text-[16px] font-medium" />
        {FIELDS[item.kind].map(f => (
          <FieldInput key={f.key} def={f} value={fields[f.key] ?? ""} onChange={v => set(f.key, v)} genLength={prefs.genLength} />
        ))}
        <input value={folder} onChange={e => setFolder(e.target.value)} aria-label="Folder" placeholder="Folder (optional), e.g. Work, Family" className="field h-11 text-[14px]" />

        <div>
          <p className="mb-1.5 text-[12px] font-medium text-muted">{item.kind === "file" ? "Photos, videos and files" : "Attachments (optional)"}</p>
          <div className="grid grid-cols-3 gap-2">
            {files.map(f => (
              <Tile key={f.id} file={f} onOpen={() => {}} onRemove={() => { setFiles(files.filter(x => x.id !== f.id)); dropped.current.push(f); }} />
            ))}
            {working.map(n => (
              <div key={n} className="grid aspect-square place-items-center rounded-xl border border-dashed border-border text-center text-[11px] text-muted">
                <span><Spinner size={16} className="mx-auto mb-1" />Encrypting…</span>
              </div>
            ))}
            <button type="button" onClick={() => picker.current?.click()} className="grid aspect-square place-items-center rounded-xl border border-dashed border-border-strong text-muted hover:bg-surface-2">
              <span className="flex flex-col items-center gap-1 text-[12px]"><Plus size={20} /> Add</span>
            </button>
          </div>
          <input ref={picker} type="file" multiple hidden aria-label="Add files"
            onChange={e => { const l = [...(e.target.files ?? [])]; e.target.value = ""; void add(l); }} />
          <p className="mt-1.5 text-[11px] text-faint">Encrypted here first. Drive only ever sees a file with a random name and no readable contents.</p>
        </div>

        {secretField === "password" && (
          <label className="flex items-start gap-2.5 text-[12.5px] text-muted">
            <input type="checkbox" checked={skipHealth} onChange={e => setSkipHealth(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
            Leave this one out of the password health report
          </label>
        )}
      </div>

      <div className="sticky bottom-0 flex items-center gap-2 border-t border-border bg-surface px-4 py-3 safe-bottom">
        {id && (
          <Button type="button" variant="ghost" className="text-danger" onClick={async () => {
            if (!(await confirm({ title: "Delete this item?", body: "It goes from every device the next time they sync. Files attached to it are removed from Drive too.", ok: "Delete", danger: true }))) return;
            for (const f of item.files ?? []) await forgetFile(f).catch(() => {});
            deleteItem(id);
            toast("Deleted");
            void syncNow();
            onDone();
          }}><Trash2 size={14} /> Delete</Button>
        )}
        <span className="flex-1" />
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" className="min-w-28" disabled={saving || working.length > 0}>
          {saving ? <Spinner size={15} /> : <Check size={15} />} {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function FieldInput({ def, value, onChange, genLength }: { def: FieldDef; value: string; onChange: (v: string) => void; genLength: number }) {
  const [show, setShow] = useState(false);
  const cls = cx("field", def.mono && "secret");
  if (def.type === "select") return (
    <label className="block text-[12px] font-medium text-muted">{def.label}
      <select value={value} onChange={e => onChange(e.target.value)} className={cx(cls, "mt-1 h-11")}>
        <option value="">Choose…</option>
        {def.options!.map(o => <option key={o}>{o}</option>)}
      </select>
    </label>
  );
  if (def.multiline) return (
    <label className="block text-[12px] font-medium text-muted">{def.label}
      <textarea value={value} onChange={e => onChange(e.target.value)} rows={def.key === "body" ? 8 : 3} placeholder={def.placeholder} className={cx(cls, "mt-1")} />
    </label>
  );
  const s = def.type === "password" ? strength(value) : -1;
  return (
    <label className="block text-[12px] font-medium text-muted">{def.label}
      <div className="mt-1 flex gap-1.5">
        <input type={def.secret && !show ? "password" : def.type === "url" ? "url" : "text"} value={value} onChange={e => onChange(e.target.value)}
          placeholder={def.placeholder} autoComplete={def.type === "password" ? "new-password" : "off"}
          inputMode={["number", "cvv", "pin"].includes(def.key) ? "numeric" : undefined} className={cx(cls, "h-11 min-w-0 flex-1")} />
        {def.secret && (
          <button type="button" onClick={() => setShow(!show)} aria-label={show ? `Hide ${def.label}` : `Show ${def.label}`}
            className="grid size-11 shrink-0 place-items-center rounded-xl border border-border text-muted hover:bg-surface-2">{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
        )}
        {def.type === "password" && (
          <button type="button" onClick={() => { onChange(generatePassword(genLength)); setShow(true); }} aria-label="Make up a strong password" title="Make up a strong password"
            className="grid size-11 shrink-0 place-items-center rounded-xl border border-border text-accent hover:bg-surface-2"><RefreshCw size={16} /></button>
        )}
      </div>
      {s >= 0 && value && <div className="mt-1.5"><StrengthBar value={s} label={["Very weak", "Weak", "Fair", "Strong", "Excellent"][s]} /></div>}
    </label>
  );
}
