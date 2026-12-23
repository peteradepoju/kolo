import { Fingerprint, KeyRound, LifeBuoy, Lock, ShieldCheck, Delete } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { hasRecovery, strength, STRENGTH_WORDS } from "../lib/crypto";
import { connect, useGoogle } from "../lib/google";
import { remoteKeyRecord, syncNow } from "../lib/sync";
import { useVault, vault } from "../lib/vault";
import { Button, Spinner, StrengthBar, toast } from "./ui";

// The front door. Until this screen is passed, the app holds nothing but ciphertext.

export function Gate({ children }: { children: React.ReactNode }) {
  const { rec, key } = useVault();
  if (rec === undefined) return <div className="grid min-h-dvh place-items-center"><Spinner size={26} /></div>;
  if (rec === null) return <Welcome />;
  if (!key) return <Unlock />;
  return <>{children}</>;
}

function Frame({ children, title, sub }: { children: React.ReactNode; title: string; sub?: string }) {
  return (
    <div className="grid min-h-dvh place-items-center px-5 py-10">
      <div className="w-full max-w-sm fade-up">
        <div className="mb-6 text-center">
          <span className="mx-auto grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent"><Lock size={26} /></span>
          <h1 className="mt-3 text-2xl font-medium">{title}</h1>
          {sub && <p className="mt-1 text-[13px] text-muted">{sub}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Nothing on this device yet: either make a vault, or go and find the one in your Drive. */
function Welcome() {
  const [mode, setMode] = useState<"choose" | "create">("choose");
  const g = useGoogle();
  const [looking, setLooking] = useState(false);

  const findExisting = async () => {
    setLooking(true);
    try {
      if (!g.account && !(await connect())) return;
      const rec = await remoteKeyRecord();
      if (!rec) { toast("No vault was found in that Drive. Create one below.", { tone: "error" }); return; }
      await vault.setRecord(rec, { upload: false });
      toast("Vault found. Your master password opens it.");
    } catch (e) {
      toast((e as Error).message, { tone: "error" });
    } finally { setLooking(false); }
  };

  if (mode === "create") return <Setup onBack={() => setMode("choose")} />;
  return (
    <Frame title="Kolo" sub="Your passwords, cards, IDs and private files — locked with one master password.">
      <div className="space-y-2.5">
        <Button variant="primary" className="h-12 w-full" onClick={() => void findExisting()} disabled={looking}>
          {looking ? <Spinner size={16} /> : null} I already have a vault in my Drive
        </Button>
        <Button className="h-12 w-full" onClick={() => setMode("create")}>Create a new vault</Button>
      </div>
      <ul className="mt-6 space-y-2 text-[12.5px] text-muted">
        <li className="flex gap-2"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-success" /> Everything is encrypted on this device before it is saved or synced.</li>
        <li className="flex gap-2"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-success" /> There is no server. Your Drive holds the only copy, and it can't be read without your password.</li>
        <li className="flex gap-2"><KeyRound size={15} className="mt-0.5 shrink-0 text-warning" /> <span><b className="text-fg">Forget the master password and the vault stays shut</b> — there is no reset, by design.</span></li>
      </ul>
    </Frame>
  );
}

function Setup({ onBack }: { onBack: () => void }) {
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [hint, setHint] = useState("");
  const [ack, setAck] = useState(false), [busy, setBusy] = useState(false);
  const s = strength(pw);

  const create = async () => {
    if (pw.length < 10) { toast("Use at least 10 characters — a short sentence works well", { tone: "error" }); return; }
    if (s < 2) { toast("That password is too easy to guess for the key to everything", { tone: "error" }); return; }
    if (pw !== pw2) { toast("The two passwords don't match", { tone: "error" }); return; }
    if (!ack) { toast("Please tick the box: a forgotten master password can't be recovered", { tone: "error" }); return; }
    if (hint && pw.toLowerCase().includes(hint.toLowerCase())) { toast("The hint mustn't contain the password", { tone: "error" }); return; }
    setBusy(true);
    try {
      await vault.create(pw, hint);
      toast("Your vault is ready");
      void syncNow();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <Frame title="Create your vault" sub="One password protects everything inside. Make it long and make it memorable.">
      <form onSubmit={e => { e.preventDefault(); void create(); }} className="space-y-3">
        <input type="password" autoComplete="new-password" autoFocus value={pw} onChange={e => setPw(e.target.value)} placeholder="Master password" aria-label="Master password" className="field h-12 text-[16px]" />
        {pw && <StrengthBar value={s} label={STRENGTH_WORDS[s]} />}
        <input type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} placeholder="Type it again" aria-label="Confirm master password" className="field h-12 text-[16px]" />
        <input value={hint} onChange={e => setHint(e.target.value)} placeholder="A hint, if you want one (optional)" aria-label="Hint" className="field h-11 text-[15px]" />
        <label className="flex items-start gap-2.5 rounded-xl bg-surface-2/70 p-3 text-[12.5px] text-muted">
          <input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
          <span>I understand that nobody — not Google, not Kolo, not its author — can open this vault or reset this password for me.</span>
        </label>
        <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy}>{busy ? <><Spinner size={16} /> Deriving your key…</> : "Create the vault"}</Button>
        <Button type="button" variant="ghost" className="w-full" onClick={onBack}>Back</Button>
      </form>
    </Frame>
  );
}

function Unlock() {
  const { rec, shortcuts } = useVault();
  const [pw, setPw] = useState(""), [busy, setBusy] = useState(false), [wrong, setWrong] = useState(false);
  const [mode, setMode] = useState<"password" | "pin" | "recovery">(shortcuts.pin ? "pin" : "password");
  const bioTried = useRef(false);

  // If this device has a fingerprint set up, offer it straight away rather than making you ask.
  useEffect(() => {
    if (!shortcuts.bio || bioTried.current) return;
    bioTried.current = true;
    void vault.unlockWithBiometric().catch(() => {});
  }, [shortcuts.bio]);

  const open = async (fn: () => Promise<void>) => {
    setBusy(true); setWrong(false);
    try { await fn(); void syncNow(); }
    catch (e) { setWrong(true); toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <Frame title="Welcome back" sub={rec?.hint ? `Hint: ${rec.hint}` : undefined}>
      {mode === "recovery" ? (
        <form onSubmit={e => { e.preventDefault(); void open(() => vault.unlockWithRecoveryKey(pw)); }} className="space-y-3">
          <p className="text-[12.5px] text-muted">
            Type the key from your printed recovery kit. Spacing and case don&apos;t matter.
          </p>
          <textarea autoFocus value={pw} onChange={e => setPw(e.target.value)} rows={3} placeholder="KOLO-XXXXX-XXXXX-…"
            aria-label="Recovery key" className={`field secret text-[14px] ${wrong ? "shake border-danger" : ""}`} />
          <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy || !pw}>
            {busy ? <><Spinner size={16} /> Unlocking…</> : "Unlock with the kit"}
          </Button>
          <p className="text-[11.5px] text-faint">
            Afterwards, set a new master password in Settings — anyone holding this sheet can open the vault.
          </p>
        </form>
      ) : mode === "pin" && shortcuts.pin ? (
        <PinPad digits={shortcuts.pin.digits} busy={busy} wrong={wrong} onDone={pin => void open(() => vault.unlockWithPin(pin))} />
      ) : (
        <form onSubmit={e => { e.preventDefault(); void open(() => vault.unlockWithPassword(pw)); }} className="space-y-3">
          <input type="password" autoComplete="current-password" autoFocus value={pw} onChange={e => setPw(e.target.value)} placeholder="Master password"
            aria-label="Master password" className={`field h-12 text-[16px] ${wrong ? "shake border-danger" : ""}`} />
          <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy || !pw}>{busy ? <><Spinner size={16} /> Unlocking…</> : "Unlock"}</Button>
        </form>
      )}
      <div className="mt-4 flex flex-col items-center gap-1.5 text-[13px]">
        {shortcuts.bio && (
          <button className="inline-flex items-center gap-2 text-accent hover:underline" onClick={() => void open(() => vault.unlockWithBiometric())}>
            <Fingerprint size={16} /> Use {shortcuts.bio.label.toLowerCase() === "this device" ? "fingerprint or face" : shortcuts.bio.label}
          </button>
        )}
        {shortcuts.pin && (
          <button className="text-muted hover:text-fg" onClick={() => { setWrong(false); setPw(""); setMode(m => (m === "pin" ? "password" : "pin")); }}>
            {mode === "pin" ? "Use the master password instead" : "Use the quick PIN instead"}
          </button>
        )}
        {hasRecovery(rec) && (
          <button className="inline-flex items-center gap-1.5 text-muted hover:text-fg"
            onClick={() => { setWrong(false); setPw(""); setMode(m => (m === "recovery" ? "password" : "recovery")); }}>
            <LifeBuoy size={14} /> {mode === "recovery" ? "Back to the master password" : "I've forgotten it — use my recovery kit"}
          </button>
        )}
      </div>
    </Frame>
  );
}

/** A keypad, because a PIN on a phone shouldn't mean the keyboard. */
function PinPad({ digits, busy, wrong, onDone }: { digits: number; busy: boolean; wrong: boolean; onDone: (pin: string) => void }) {
  const [pin, setPin] = useState("");
  useEffect(() => { if (wrong) setPin(""); }, [wrong]);
  const push = (d: string) => {
    const next = (pin + d).slice(0, digits);
    setPin(next);
    if (next.length === digits) { onDone(next); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) push(e.key);
      else if (e.key === "Backspace") setPin(p => p.slice(0, -1));
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  return (
    <div className={wrong ? "shake" : ""}>
      <div className="mb-5 flex justify-center gap-2.5" aria-label={`${pin.length} of ${digits} digits entered`}>
        {Array.from({ length: digits }, (_, i) => (
          <span key={i} className={`size-3 rounded-full transition-colors ${i < pin.length ? "bg-accent" : "bg-surface-3"}`} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(d => (
          <button key={d} disabled={busy} onClick={() => push(d)} className="h-14 rounded-2xl border border-border bg-surface text-[20px] font-medium hover:bg-surface-2 active:scale-95 transition">{d}</button>
        ))}
        <span />
        <button disabled={busy} onClick={() => push("0")} className="h-14 rounded-2xl border border-border bg-surface text-[20px] font-medium hover:bg-surface-2 active:scale-95 transition">0</button>
        <button disabled={busy} onClick={() => setPin(p => p.slice(0, -1))} aria-label="Delete" className="grid h-14 place-items-center rounded-2xl text-muted hover:bg-surface-2"><Delete size={20} /></button>
      </div>
      {busy && <p className="mt-4 text-center text-[13px] text-muted">Unlocking…</p>}
    </div>
  );
}
