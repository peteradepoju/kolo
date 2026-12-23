import { Copy, KeyRound, Plus, Search, Star, X } from "lucide-react";
import { useMemo, useState } from "react";
import { copySecret } from "../lib/clipboard";
import { type Entry, useItems } from "../lib/items";
import { initials, type Kind, KINDS, subtitle } from "../lib/model";
import { Button, cx, Empty, IconBtn, MenuItem, PageHeader, Popover, Spinner } from "./ui";
import { ItemSheet } from "./item-sheet";
import { KindIcon } from "./kind-icon";

// The vault itself: everything in it, searchable, with the two things you usually came for
// (the username and the password) one tap away.

export function ListView() {
  const { items, loading } = useItems();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<Kind | "all" | "fav">("all");
  const [open, setOpen] = useState<{ id: string | null; kind: Kind | null } | null>(null);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (items ?? []).filter(e => {
      if (kind === "fav" ? !e.item.fav : kind !== "all" && e.item.kind !== kind) return false;
      if (!needle) return true;
      const hay = [e.item.title, e.item.folder, e.item.fields.username, e.item.fields.url, e.item.fields.service, e.item.fields.bank, e.item.fields.name]
        .filter(Boolean).join(" ").toLowerCase();
      return needle.split(/\s+/).every(w => hay.includes(w));
    });
    return list.sort((a, b) =>
      Number(!!b.item.fav) - Number(!!a.item.fav) ||
      (a.item.title || "").localeCompare(b.item.title || "", undefined, { sensitivity: "base" }));
  }, [items, q, kind]);

  const counts = useMemo(() => {
    const c = new Map<Kind | "all" | "fav", number>([["all", items?.length ?? 0], ["fav", (items ?? []).filter(e => e.item.fav).length]]);
    for (const k of KINDS) c.set(k.kind, (items ?? []).filter(e => e.item.kind === k.kind).length);
    return c;
  }, [items]);

  const current = open?.id ? (items ?? []).find(e => e.id === open.id) ?? null : null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5 md:px-6 md:py-8">
      <PageHeader title="Your vault" sub={items ? `${items.length} ${items.length === 1 ? "item" : "items"}, all encrypted` : undefined}>
        <NewMenu onPick={k => setOpen({ id: null, kind: k })} />
      </PageHeader>

      <div className="mb-3 flex items-center gap-2 rounded-2xl border border-border bg-surface px-3">
        <Search size={16} className="text-faint" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search your vault" aria-label="Search your vault"
          className="h-11 flex-1 bg-transparent text-[15px] outline-none" />
        {q && <IconBtn label="Clear the search" onClick={() => setQ("")}><X size={15} /></IconBtn>}
      </div>

      <div className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto pb-1">
        <Chip active={kind === "all"} onClick={() => setKind("all")} count={counts.get("all")}>All</Chip>
        <Chip active={kind === "fav"} onClick={() => setKind("fav")} count={counts.get("fav")}><Star size={13} className="mr-1 inline" />Favourites</Chip>
        {KINDS.filter(k => (counts.get(k.kind) ?? 0) > 0 || kind === k.kind).map(k => (
          <Chip key={k.kind} active={kind === k.kind} onClick={() => setKind(k.kind)} count={counts.get(k.kind)}>{k.label}</Chip>
        ))}
      </div>

      {loading && !items?.length ? <div className="grid place-items-center py-16"><Spinner size={24} /></div>
        : !shown.length ? (
          <Empty icon={<KeyRound size={28} />} title={q || kind !== "all" ? "Nothing matches" : "Your vault is empty"}>
            {q || kind !== "all"
              ? "Try a different word, or clear the filters."
              : <>Add your first password, card or ID. Everything is encrypted on this device before it goes anywhere.</>}
          </Empty>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-border bg-surface">
            {shown.map((e, i) => <Row key={e.id} entry={e} first={i === 0} onOpen={() => setOpen({ id: e.id, kind: null })} />)}
          </ul>
        )}

      <ItemSheet open={!!open} onClose={() => setOpen(null)} id={open?.id ?? null} item={current?.item ?? null} newKind={open?.kind ?? null} />
    </div>
  );
}

function Chip({ active, onClick, children, count }: { active: boolean; onClick: () => void; children: React.ReactNode; count?: number }) {
  return (
    <button onClick={onClick} className={cx("h-8 flex-none rounded-full border px-3 text-[13px] transition-colors",
      active ? "border-transparent bg-primary text-on-primary" : "border-border bg-surface text-muted hover:text-fg")}>
      {children}{count !== undefined && count > 0 && <span className="ml-1.5 opacity-60 tabular">{count}</span>}
    </button>
  );
}

function Row({ entry, first, onOpen }: { entry: Entry; first: boolean; onOpen: () => void }) {
  const { item } = entry;
  const secret = item.kind === "login" ? item.fields.password : item.kind === "card" ? item.fields.number : "";
  const user = item.fields.username ?? item.fields.holder ?? "";
  return (
    <li className={cx("flex items-center gap-3 px-3 py-2.5", !first && "border-t border-border")}>
      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        {/* Deliberately no favicons: asking a favicon service for an icon would tell it every
            site you keep a password for. Letters and the kind's own mark give nothing away. */}
        <span className="grid size-10 flex-none place-items-center rounded-xl bg-surface-2 text-[13px] font-medium text-muted" title={KINDS.find(k => k.kind === item.kind)!.label}>
          {item.title ? initials(item.title) : <KindIcon kind={item.kind} size={18} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[15px] font-medium">{item.title || "Untitled"}</span>
            {item.fav && <Star size={12} className="flex-none fill-warning text-warning" />}
          </span>
          <span className="block truncate text-[12.5px] text-muted">{subtitle(item)}</span>
        </span>
      </button>
      {user && <IconBtn label={`Copy the username for ${item.title}`} onClick={() => void copySecret(user, "Username copied")} className="hidden sm:inline-grid"><span className="text-[11px] font-medium">@</span></IconBtn>}
      {secret && <IconBtn label={`Copy the ${item.kind === "card" ? "card number" : "password"} for ${item.title}`} onClick={() => void copySecret(secret, item.kind === "card" ? "Card number copied" : "Password copied")}><Copy size={15} /></IconBtn>}
    </li>
  );
}

export function NewMenu({ onPick }: { onPick: (k: Kind) => void }) {
  return (
    <Popover align="end" trigger={({ toggle }) => <Button variant="primary" onClick={toggle}><Plus size={16} /> New</Button>}>
      {close => (
        <>
          {/* A passkey is made by the site asking for one, through the extension — there is
              nothing to type here, so it isn't offered as something to add by hand. */}
          {KINDS.filter(k => !k.madeByExtension).map(k => (
            <MenuItem key={k.kind} icon={<KindIcon kind={k.kind} size={16} />} onClick={() => { close(); onPick(k.kind); }}>
              <span className="block">{k.label}</span>
              <span className="block text-[11.5px] text-faint">{k.hint}</span>
            </MenuItem>
          ))}
        </>
      )}
    </Popover>
  );
}
