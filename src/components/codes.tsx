import { Search, Smartphone } from "lucide-react";
import { useMemo, useState } from "react";
import { useItems } from "../lib/items";
import { parseTotp, totpLabel } from "../lib/totp";
import { Empty, PageHeader } from "./ui";
import { TotpField } from "./item-sheet";

// Every 2FA code in one place, like a standalone authenticator app — the codes come from the
// secrets already in your vault, worked out on this device with no network at all.

export function CodesView() {
  const { items } = useItems();
  const [q, setQ] = useState("");

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (items ?? [])
      .filter(e => e.item.fields.totp && parseTotp(e.item.fields.totp))
      .map(e => {
        const l = totpLabel(e.item.fields.totp);
        return { id: e.id, title: e.item.title || l.issuer || "Untitled", account: e.item.fields.username || l.account || "", secret: e.item.fields.totp };
      })
      .filter(x => !needle || `${x.title} ${x.account}`.toLowerCase().includes(needle))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }, [items, q]);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-5 md:px-6 md:py-8">
      <PageHeader title="2FA codes" sub={list.length ? `${list.length} ${list.length === 1 ? "account" : "accounts"}` : undefined} />

      {list.length > 4 && (
        <div className="mb-3 flex items-center gap-2 rounded-2xl border border-border bg-surface px-3">
          <Search size={16} className="text-faint" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search" aria-label="Search the codes" className="h-11 flex-1 bg-transparent text-[15px] outline-none" />
        </div>
      )}

      {!list.length ? (
        <Empty icon={<Smartphone size={28} />} title="No 2FA codes yet">
          Open a password in your vault, edit it, and paste the 2FA secret (or its <span className="secret text-[12px]">otpauth://</span> link) into the authenticator field.
          Kolo then shows its code here, and your phone's authenticator app becomes one less thing to lose.
        </Empty>
      ) : (
        <ul className="space-y-2">
          {list.map(x => (
            <li key={x.id} className="card p-3">
              <p className="mb-1 truncate text-[13.5px] font-medium">{x.title}{x.account && <span className="ml-1.5 font-normal text-muted">{x.account}</span>}</p>
              <TotpField secret={x.secret} compact />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
