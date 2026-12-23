import { Check, Copy, Printer, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { copyPlain } from "../lib/clipboard";
import { addRecovery, hasRecovery } from "../lib/crypto";
import { syncNow } from "../lib/sync";
import { useVault, vault } from "../lib/vault";
import { Button, Modal, Spinner, toast } from "./ui";

// The recovery kit: 256 random bits that wrap the same vault key your master password wraps.
//
// It is the answer to the one honest objection to a vault nobody can reset — that forgetting the
// master password costs you everything. Nothing is escrowed, nothing is sent: the key is made
// here, shown once, and meant to leave the screen for a drawer or a safe.

export function RecoveryKit({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { rec } = useVault();
  const [busy, setBusy] = useState(false);
  const [kit, setKit] = useState<string | null>(null);
  const already = hasRecovery(rec);

  const make = async () => {
    const key = vault.key;
    const record = vault.record;
    if (!key || !record) { toast("Unlock the vault first", { tone: "error" }); return; }
    setBusy(true);
    try {
      const { record: next, display } = await addRecovery(key, record);
      await vault.setRecord(next);
      setKit(display);
      void syncNow();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  const print = () => {
    document.body.dataset.print = "kit";
    const done = () => { delete document.body.dataset.print; window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
    setTimeout(done, 2000);          // Safari sometimes forgets to tell us
  };

  const close = () => { setKit(null); onClose(); };

  return (
    <Modal open={open} onClose={close} title={kit ? "Your recovery kit" : "Recovery kit"}>
      {kit ? (
        <div className="print-kit">
          <p className="text-[13px] text-muted">
            Write this down or print it, and keep it where you keep things that matter. It opens your vault
            without the master password, so it is as powerful as the password itself — and it is shown once.
          </p>
          <p className="secret my-4 rounded-xl border border-border bg-surface-2 p-4 text-center text-[15px] leading-relaxed">{kit}</p>
          <dl className="mb-4 space-y-1 text-[12px] text-muted">
            <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint">Vault</dt><dd>Kolo</dd></div>
            <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint">Made</dt><dd>{new Date().toLocaleDateString()}</dd></div>
            <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint">Opens at</dt><dd>{location.origin}{import.meta.env.BASE_URL}</dd></div>
          </dl>
          <div className="no-print flex gap-2">
            <Button className="flex-1" onClick={() => void copyPlain(kit, "Recovery key copied")}><Copy size={15} /> Copy</Button>
            <Button className="flex-1" onClick={print}><Printer size={15} /> Print</Button>
            <Button variant="primary" onClick={close}><Check size={15} /> Kept it</Button>
          </div>
        </div>
      ) : (
        <>
          <p className="text-[13px] text-muted">
            A vault nobody can reset is a vault you can lose. The kit is a 256-bit key, made on this device,
            that unwraps the same vault key your master password unwraps. Kolo keeps only the wrapped copy —
            the key itself exists on your paper and nowhere else.
          </p>
          {already && (
            <p className="mt-3 flex gap-2 rounded-xl bg-warning/10 p-3 text-[12.5px] text-warning">
              <ShieldAlert size={15} className="mt-0.5 shrink-0" />
              This vault already has a kit. Making a new one replaces it: the old sheet stops working.
            </p>
          )}
          <Button variant="primary" className="mt-4 h-12 w-full" onClick={() => void make()} disabled={busy}>
            {busy ? <Spinner size={15} /> : null} {already ? "Make a new kit" : "Make my recovery kit"}
          </Button>
        </>
      )}
    </Modal>
  );
}
