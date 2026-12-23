import { KeyRound } from "lucide-react";
import { useState } from "react";
import { rotateVault } from "../lib/items";
import { syncNow } from "../lib/sync";
import { Button, Modal, Spinner, toast } from "./ui";

// Replacing the vault key — the thing changing your master password cannot do.
//
// A password change re-wraps the same key, so anyone who copied that key off a lost or malware-hit
// device keeps reading the vault for ever. Rotation makes a new key and re-seals every item under
// it, after which the old key opens nothing that was re-sealed.

export function RotateKey({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<[number, number]>([0, 0]);

  const go = async () => {
    setBusy(true);
    try {
      const { items, staleFiles } = await rotateVault(password, (d, t) => setProgress([d, t]));
      await syncNow();
      toast(`${items} ${items === 1 ? "item" : "items"} re-encrypted under a new vault key`, {
        sub: staleFiles ? `${staleFiles} older files still open with the previous key — re-save them to finish` : undefined,
        ms: 8000,
      });
      setPassword("");
      onClose();
    } catch (e) { toast((e as Error).message, { tone: "error" }); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={open} onClose={onClose} title="Replace the vault key">
      <p className="text-[13px] text-muted">
        Do this if a device of yours was lost or stolen, or if you think the key could have been copied.
        Kolo makes a new vault key and re-encrypts every item with it, so the old key stops opening them.
        Changing your master password alone cannot do that — it only re-wraps the same key.
      </p>
      <ul className="mt-3 space-y-1 text-[12.5px] text-muted">
        <li>• Your other devices will ask for the master password again.</li>
        <li>• The PIN and fingerprint on this device are cleared; set them up again after.</li>
        <li>• Your recovery kit stops working — make a new one straight after.</li>
        <li>• Files saved before per-file keys arrived keep opening with the old key until you re-save them.</li>
      </ul>
      <form onSubmit={e => { e.preventDefault(); void go(); }} className="mt-4 space-y-3">
        <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}
          placeholder="Master password" aria-label="Master password" className="field h-12" />
        <Button type="submit" variant="danger" className="h-12 w-full" disabled={busy || !password}>
          {busy ? <><Spinner size={15} /> {progress[0]}/{progress[1]}</> : <><KeyRound size={15} /> Replace the key</>}
        </Button>
      </form>
    </Modal>
  );
}
