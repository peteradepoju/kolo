import { ChevronRight, Download, Fingerprint, FolderOpen, Hash, KeyRound, LifeBuoy, LogOut, Moon, Puzzle, RefreshCw, ShieldCheck, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { bioSupported, useVault, vault } from "../lib/vault";
import { clientId, connect, setClientId, signOut, useGoogle } from "../lib/google";
import { folderUrl } from "../lib/drive";
import { downloadText, importText, makeBackup, restoreInto, saveImported, stamp, toPlainCsv } from "../lib/io";
import { useItems, usePrefs } from "../lib/items";
import { forgetSyncMeta, rootFolder, syncNow, useSync } from "../lib/sync";
import { idb } from "../lib/idb";
import { replaceAll } from "../lib/store";
import { getTheme, setTheme, type Theme } from "../lib/theme";
import { hasRecovery, strength, STRENGTH_WORDS } from "../lib/crypto";
import { Button, Modal, PageHeader, Section, Segmented, Spinner, StrengthBar, toast, Toggle, useConfirm } from "./ui";
import { breachCheckDisabled } from "../lib/hibp-note";
import { RecoveryKit } from "./recovery";
import { RotateKey } from "./rotate";
import { VerifyBuild } from "./verify";

export function SettingsView() {
  const g = useGoogle();
  const sync = useSync();
  const { shortcuts, rec } = useVault();
  const { prefs, setPrefs } = usePrefs();
  const { items } = useItems();
  const confirm = useConfirm();
  const [theme, setT] = useState<Theme>(getTheme());
  const [sheet, setSheet] = useState<null | "password" | "pin" | "import" | "restore" | "client" | "recovery" | "rotate" | "verify">(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const restoreFile = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ text: string; name: string } | null>(null);

  const addBiometric = async () => {
    setBusy(true);
    try { await vault.setBiometric(); toast("This device can now unlock with a fingerprint or face"); }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  const backup = async (withFiles: boolean) => {
    setBusy(true);
    try {
      const b = await makeBackup({ files: withFiles });
      downloadText(`kolo-backup-${stamp()}.json`, JSON.stringify(b), "application/json");
      toast("Backup saved. It only opens with your master password.");
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  const exportCsv = async () => {
    if (!(await confirm({
      title: "Write a readable file?",
      body: "A CSV is plain text: anyone who gets the file can read every password in it. It exists so you can move to another manager. Delete it once you have.",
      ok: "I understand, write it", danger: true,
    }))) return;
    downloadText(`kolo-passwords-${stamp()}.csv`, toPlainCsv(items ?? []), "text/csv");
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-5 md:px-6 md:py-8">
      <PageHeader title="Settings" />

      <Section title="Your Drive">
        <div className="card divide-y divide-[var(--border)]">
          <div className="flex items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-medium">{g.account ? g.account.email : "Not connected"}</p>
              <p className="text-[12.5px] text-muted">
                {g.account
                  ? sync.status === "synced" ? "Your vault syncs through a Kolo folder in this Drive." : sync.error ?? "Waiting to sync."
                  : "Without Drive, the vault lives on this device only — and nowhere else."}
              </p>
            </div>
            {g.account
              ? <Button onClick={() => void syncNow()}>Sync now</Button>
              : <Button variant="primary" onClick={() => { void connect().then(ok => { if (ok) void syncNow(); }); }}>Connect</Button>}
          </div>
          {g.account && rootFolder() && (
            <a href={folderUrl(rootFolder()!)} target="_blank" rel="noreferrer noopener" className="flex items-center gap-3 p-4 text-[14px] hover:bg-surface-2/50">
              <FolderOpen size={16} className="text-muted" /> Open the Kolo folder in Drive <ChevronRight size={15} className="ml-auto text-faint" />
            </a>
          )}
          <button onClick={() => setSheet("client")} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <KeyRound size={16} className="text-muted" /> Google client ID
            <span className="ml-auto truncate text-[12px] text-faint">{clientId() ? "set" : "not set"}</span>
          </button>
        </div>
      </Section>

      <Section title="Unlocking">
        <div className="card divide-y divide-[var(--border)]">
          <button onClick={() => setSheet("password")} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <KeyRound size={16} className="text-muted" /> Change the master password
            <ChevronRight size={15} className="ml-auto text-faint" />
          </button>
          <div className="flex items-center justify-between gap-4 p-4">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[14px]"><Fingerprint size={16} className="text-muted" /> Fingerprint or face</p>
              <p className="mt-0.5 text-[12.5px] text-muted">{shortcuts.bio ? "Set up on this device." : bioSupported() ? "Unlock with your device's own check instead of typing the password." : "This browser can't do it."}</p>
            </div>
            {shortcuts.bio
              ? <Button onClick={() => void vault.clearShortcut("bio").then(() => toast("Removed"))}>Remove</Button>
              : <Button onClick={() => void addBiometric()} disabled={busy || !bioSupported()}>{busy ? <Spinner size={15} /> : "Set up"}</Button>}
          </div>
          <div className="flex items-center justify-between gap-4 p-4">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[14px]"><Hash size={16} className="text-muted" /> Quick PIN</p>
              <p className="mt-0.5 text-[12.5px] text-muted">{shortcuts.pin ? `${shortcuts.pin.digits} digits, on this device.` : "Six digits or more. Removed after five wrong tries."}</p>
            </div>
            {shortcuts.pin
              ? <Button onClick={() => void vault.clearShortcut("pin").then(() => toast("PIN removed"))}>Remove</Button>
              : <Button onClick={() => setSheet("pin")}>Set a PIN</Button>}
          </div>
          <button onClick={() => setSheet("recovery")} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <LifeBuoy size={16} className="text-muted" />
            <span className="min-w-0 flex-1">
              Recovery kit
              <span className="block text-[12.5px] text-muted">
                {hasRecovery(rec) ? "Made. A printed key opens this vault if the password is ever lost." : "The way back in if you forget the master password."}
              </span>
            </span>
            <ChevronRight size={15} className="text-faint" />
          </button>
          <div className="flex items-center justify-between gap-4 p-4">
            <span className="text-[14px]">Lock after</span>
            <select defaultValue={vault.minutes()} onChange={e => { vault.setMinutes(Number(e.target.value)); toast("Saved"); }} aria-label="Lock after" className="field h-10 w-36">
              <option value={1}>1 minute</option>
              <option value={5}>5 minutes</option>
              <option value={15}>15 minutes</option>
              <option value={60}>1 hour</option>
              <option value={0}>Never (not advised)</option>
            </select>
          </div>
          <p className="px-4 py-3 text-[12px] text-faint">
            A shortcut keeps a second wrapped copy of your key on this device. It protects against someone picking up your
            unlocked phone — not against someone who takes the device and attacks its storage. The master password is the real lock.
            Press ⌘⇧L (or Ctrl+Shift+L) to lock at once.
          </p>
        </div>
      </Section>

      <Section title="The vault key">
        <div className="card divide-y divide-[var(--border)]">
          <button onClick={() => setSheet("rotate")} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <RefreshCw size={16} className="text-muted" />
            <span className="min-w-0 flex-1">
              Replace the vault key
              <span className="block text-[12.5px] text-muted">
                After a device is lost: re-encrypts everything, so the old key opens nothing. Changing the password doesn&apos;t do this.
              </span>
            </span>
            <ChevronRight size={15} className="text-faint" />
          </button>
          <button onClick={() => setSheet("verify")} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <ShieldCheck size={16} className="text-muted" />
            <span className="min-w-0 flex-1">
              Verify this build
              <span className="block text-[12.5px] text-muted">Check the code in this tab against the build that published it.</span>
            </span>
            <ChevronRight size={15} className="text-faint" />
          </button>
        </div>
        <p className="mt-2 px-1 text-[11.5px] text-faint">
          Key changed {vault.rotation} {vault.rotation === 1 ? "time" : "times"} · unlocking derives the key with Argon2id (64 MiB, 3 passes).
        </p>
      </Section>

      <Section title="Bring in and take out">
        <div className="card divide-y divide-[var(--border)]">
          <button onClick={() => file.current?.click()} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <Upload size={16} className="text-muted" /> Import from another manager
            <span className="ml-auto text-[12px] text-faint">LastPass, Bitwarden, 1Password, Chrome</span>
          </button>
          <button onClick={() => restoreFile.current?.click()} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <Upload size={16} className="text-muted" /> Restore a Kolo backup, or a Selah vault export
            <ChevronRight size={15} className="ml-auto text-faint" />
          </button>
          <button onClick={() => void backup(true)} disabled={busy} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <Download size={16} className="text-muted" /> Save an encrypted backup
            <span className="ml-auto text-[12px] text-faint">with files</span>
          </button>
          <button onClick={() => void backup(false)} disabled={busy} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <Download size={16} className="text-muted" /> Save an encrypted backup
            <span className="ml-auto text-[12px] text-faint">items only, small</span>
          </button>
          <button onClick={() => void exportCsv()} className="flex w-full items-center gap-3 p-4 text-left text-[14px] text-danger hover:bg-surface-2/50">
            <Download size={16} /> Export a readable CSV
            <span className="ml-auto text-[12px] opacity-70">anyone can read it</span>
          </button>
        </div>
        <input ref={file} type="file" accept=".csv,.json,text/csv,application/json" hidden aria-label="Choose a file to import"
          onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = "";
            if (f) { setPending({ text: await f.text(), name: f.name }); setSheet("import"); }
          }} />
        <input ref={restoreFile} type="file" accept=".json,application/json" hidden aria-label="Choose a backup to restore"
          onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = "";
            if (f) { setPending({ text: await f.text(), name: f.name }); setSheet("restore"); }
          }} />
      </Section>

      <Section title="Elsewhere">
        <div className="card divide-y divide-[var(--border)]">
          <div className="flex items-start gap-3 p-4">
            <Puzzle size={16} className="mt-0.5 text-muted" />
            <div className="min-w-0 flex-1">
              <p className="text-[14px] font-medium">Browser extension</p>
              <p className="mt-0.5 text-[12.5px] text-muted">
                Fills logins on sites and offers to save new ones. It syncs with this same Drive folder and asks for your master
                password on its own. Download it from the repository's releases page and load it once per browser.
              </p>
            </div>
          </div>
          <div className="flex items-center justify-between gap-4 p-4">
            <span className="flex items-center gap-2 text-[14px]"><Moon size={16} className="text-muted" /> Appearance</span>
            <Segmented value={theme} onChange={v => { setT(v); setTheme(v); }}
              options={[{ value: "system" as const, label: "Auto" }, { value: "light" as const, label: "Light" }, { value: "dark" as const, label: "Dark" }]} />
          </div>
          <div className="flex items-center justify-between gap-4 p-4">
            <div className="min-w-0">
              <p className="text-[14px]">Breach checking</p>
              <p className="mt-0.5 text-[12.5px] text-muted">{breachCheckDisabled}</p>
            </div>
            <Toggle on={prefs.breachCheck} onChange={v => void setPrefs({ breachCheck: v })} label="Breach checking" />
          </div>
        </div>
      </Section>

      <Section title="This device">
        <div className="card divide-y divide-[var(--border)]">
          <button onClick={() => { vault.lock(); }} className="flex w-full items-center gap-3 p-4 text-left text-[14px] hover:bg-surface-2/50">
            <LogOut size={16} className="text-muted" /> Lock the vault
          </button>
          <button
            onClick={async () => {
              if (!(await confirm({
                title: "Forget this device?",
                body: "Kolo clears the vault from this device: the wrapped key, every sealed item, your PIN and fingerprint, and the Google sign-in. Your Drive keeps the vault, so you can come back with your master password. Nothing is deleted from Drive.",
                ok: "Forget this device", danger: true,
              }))) return;
              await vault.forgetDevice();
              replaceAll({});
              await idb.clear().catch(() => {});
              forgetSyncMeta();
              signOut();
              toast("This device has been cleared");
            }}
            className="flex w-full items-center gap-3 p-4 text-left text-[14px] text-danger hover:bg-surface-2/50">
            <Trash2 size={16} /> Forget this device
          </button>
        </div>
        <p className="mt-3 px-1 text-[11.5px] text-faint">
          Kolo {__APP_VERSION__} · {items?.length ?? 0} items · vault created {rec?.created_at ? new Date(rec.created_at).toLocaleDateString() : "—"} ·
          no server, no analytics, no third party but your own Google Drive.
        </p>
      </Section>

      <RecoveryKit open={sheet === "recovery"} onClose={() => setSheet(null)} />
      <RotateKey open={sheet === "rotate"} onClose={() => setSheet(null)} />
      <VerifyBuild open={sheet === "verify"} onClose={() => setSheet(null)} />
      <ChangePassword open={sheet === "password"} onClose={() => setSheet(null)} />
      <SetPin open={sheet === "pin"} onClose={() => setSheet(null)} />
      <ClientId open={sheet === "client"} onClose={() => setSheet(null)} />
      <ImportSheet open={sheet === "import"} onClose={() => { setSheet(null); setPending(null); }} pending={pending} />
      <RestoreSheet open={sheet === "restore"} onClose={() => { setSheet(null); setPending(null); }} pending={pending} />
    </div>
  );
}

function ChangePassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [old, setOld] = useState(""), [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);
  const s = strength(pw);
  const go = async () => {
    if (pw.length < 10 || s < 2) { toast("The new password needs to be longer or less guessable", { tone: "error" }); return; }
    if (pw !== pw2) { toast("The two new passwords don't match", { tone: "error" }); return; }
    setBusy(true);
    try {
      await vault.changePassword(old, pw, hint);
      await syncNow();
      toast("Master password changed. Your PIN and fingerprint were cleared — set them up again if you want them.");
      onClose();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Change the master password">
      <p className="mb-3 text-[13px] text-muted">The same vault key is simply re-wrapped, so nothing has to be re-encrypted and your other devices keep working — they will ask for the new password next time they sync.</p>
      <form onSubmit={e => { e.preventDefault(); void go(); }} className="space-y-3">
        <input type="password" autoComplete="current-password" value={old} onChange={e => setOld(e.target.value)} placeholder="Current master password" aria-label="Current master password" className="field h-12" />
        <input type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} placeholder="New master password" aria-label="New master password" className="field h-12" />
        {pw && <StrengthBar value={s} label={STRENGTH_WORDS[s]} />}
        <input type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder="Type the new one again" aria-label="Confirm the new master password" className="field h-12" />
        <input value={hint} onChange={e => setHint(e.target.value)} placeholder="Hint (optional)" aria-label="Hint" className="field h-11" />
        <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy}>{busy ? <Spinner size={15} /> : "Change it"}</Button>
      </form>
    </Modal>
  );
}

function SetPin({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [pin, setPin] = useState(""), [pin2, setPin2] = useState("");
  const go = async () => {
    if (pin !== pin2) { toast("The two PINs don't match", { tone: "error" }); return; }
    try { await vault.setPin(pin); toast("PIN set for this device"); onClose(); }
    catch (e) { toast((e as Error).message, { tone: "error" }); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Set a quick PIN">
      <p className="mb-3 text-[13px] text-muted">Six to twelve digits, for this device only. Five wrong tries removes it and the master password takes over.</p>
      <form onSubmit={e => { e.preventDefault(); void go(); }} className="space-y-3">
        <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ""))} placeholder="PIN" aria-label="PIN" className="field secret h-12" />
        <input type="password" inputMode="numeric" autoComplete="off" value={pin2} onChange={e => setPin2(e.target.value.replace(/\D/g, ""))} placeholder="PIN again" aria-label="Confirm the PIN" className="field secret h-12" />
        <Button type="submit" variant="primary" className="h-12 w-full">Set the PIN</Button>
      </form>
    </Modal>
  );
}

function ClientId({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [id, setId] = useState(clientId());
  return (
    <Modal open={open} onClose={onClose} title="Google client ID">
      <p className="mb-3 text-[13px] text-muted">
        Kolo signs in to your Drive with your own Google client ID. It is public by design — there is no secret in this flow —
        and SETUP.md in the repository walks through making one. Leave it empty to keep the vault on this device only.
      </p>
      <input value={id} onChange={e => setId(e.target.value)} placeholder="000000000000-xxxx.apps.googleusercontent.com" aria-label="Google client ID" className="field h-12 text-[13px]" />
      <Button variant="primary" className="mt-3 h-11 w-full" onClick={() => { setClientId(id); toast(id ? "Saved on this device" : "Cleared"); onClose(); }}>Save</Button>
    </Modal>
  );
}

function ImportSheet({ open, onClose, pending }: { open: boolean; onClose: () => void; pending: { text: string; name: string } | null }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const parsed = pending ? importText(pending.text, pending.name) : null;
  const SOURCES: Record<string, string> = {
    lastpass: "LastPass", bitwarden: "Bitwarden (CSV)", "bitwarden-json": "Bitwarden (JSON)",
    "1password": "1Password", chrome: "Chrome or Google Passwords", "kolo-csv": "Kolo CSV", unknown: "an unfamiliar format",
  };
  const go = async () => {
    if (!parsed?.items.length) return;
    setBusy(true);
    try {
      const n = await saveImported(parsed.items, d => setDone(d));
      await syncNow();
      toast(`${n} ${n === 1 ? "item" : "items"} imported`);
      onClose();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Import">
      {!parsed ? null : !parsed.items.length ? (
        <p className="text-[13.5px] text-muted">
          Kolo couldn&apos;t find any logins in <b className="text-fg">{pending?.name}</b>. Export again as CSV (or Bitwarden&apos;s JSON) and try that file.
        </p>
      ) : (
        <>
          <p className="text-[13.5px] text-muted">
            <b className="text-fg">{parsed.items.length}</b> {parsed.items.length === 1 ? "item" : "items"} from {SOURCES[parsed.source]}
            {parsed.skipped ? `, and ${parsed.skipped} ${parsed.skipped === 1 ? "row" : "rows"} Kolo couldn't make sense of` : ""}.
            They are encrypted here before they are written anywhere.
          </p>
          <p className="mt-2 text-[12.5px] text-faint">
            Afterwards, delete the file you exported — it is readable by anyone who finds it.
          </p>
          <Button variant="primary" className="mt-4 h-12 w-full" onClick={() => void go()} disabled={busy}>
            {busy ? <><Spinner size={15} /> {done}/{parsed.items.length}</> : `Import ${parsed.items.length}`}
          </Button>
        </>
      )}
    </Modal>
  );
}

function RestoreSheet({ open, onClose, pending }: { open: boolean; onClose: () => void; pending: { text: string; name: string } | null }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<[number, number]>([0, 0]);
  const json = (() => { try { return pending ? JSON.parse(pending.text) : null; } catch { return null; } })();
  const from = json?.app === "selah-vault" ? "Selah" : "Kolo";
  const go = async () => {
    setBusy(true);
    try {
      const r = await restoreInto(json, pw, (d, t) => setDone([d, t]));
      await syncNow();
      toast(`${r.items} ${r.items === 1 ? "item" : "items"} restored${r.files ? ` and ${r.files} files` : ""}`);
      onClose();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title={`Restore from ${from}`}>
      {!json ? <p className="text-[13.5px] text-muted">That file isn&apos;t one Kolo can read.</p> : (
        <>
          <p className="text-[13.5px] text-muted">
            Type the master password this backup was made under. Kolo unwraps that file&apos;s key, decrypts each item here, and
            re-encrypts it under <i>this</i> vault&apos;s key — so the two stay separate afterwards.
          </p>
          <form onSubmit={e => { e.preventDefault(); void go(); }} className="mt-3 space-y-3">
            <input type="password" autoComplete="off" autoFocus value={pw} onChange={e => setPw(e.target.value)}
              placeholder={`Master password for this ${from} vault`} aria-label="Master password for the backup" className="field h-12" />
            <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy || !pw}>
              {busy ? <><Spinner size={15} /> {done[0]}/{done[1]}</> : "Restore"}
            </Button>
          </form>
        </>
      )}
    </Modal>
  );
}
