import { CreditCard, FileText, Fingerprint, Images, KeyRound, LifeBuoy, IdCard } from "lucide-react";
import type { Kind } from "../lib/model";

const ICONS = { login: KeyRound, card: CreditCard, identity: IdCard, recovery: LifeBuoy, note: FileText, file: Images, passkey: Fingerprint } as const;

export function KindIcon({ kind, size = 18, className }: { kind: Kind; size?: number; className?: string }) {
  const I = ICONS[kind];
  return <I size={size} className={className} />;
}
