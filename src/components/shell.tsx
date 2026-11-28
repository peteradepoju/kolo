import { Cloud, CloudOff, KeyRound, Lock, RefreshCw, Settings, ShieldCheck, Smartphone, Wand2 } from "lucide-react";
import { NavLink, useLocation } from "react-router";
import { useSync } from "../lib/sync";
import { syncNow } from "../lib/sync";
import { vault } from "../lib/vault";
import { cx, IconBtn } from "./ui";

// The frame around everything: a quiet rail on a computer, tabs at the bottom of a phone.

const NAV = [
  { to: "/", label: "Vault", icon: KeyRound },
  { to: "/codes", label: "2FA codes", icon: Smartphone },
  { to: "/health", label: "Health", icon: ShieldCheck },
  { to: "/generator", label: "Generator", icon: Wand2 },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh">
      <nav aria-label="Sections" className="hidden w-[208px] flex-none flex-col border-r border-border bg-surface px-3 py-5 md:flex">
        <div className="mb-5 flex items-center gap-2 px-2">
          <span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent"><Lock size={16} /></span>
          <span className="text-[17px] font-medium tracking-tight">Kolo</span>
        </div>
        <div className="space-y-0.5">
          {NAV.map(n => (
            <NavLink key={n.to} to={n.to} end={n.to === "/"}
              className={({ isActive }) => cx("flex items-center gap-2.5 rounded-xl px-3 py-2 text-[14px] transition-colors",
                isActive ? "bg-surface-2 font-medium text-fg" : "text-muted hover:text-fg hover:bg-surface-2/60")}>
              <n.icon size={16} /> {n.label}
            </NavLink>
          ))}
        </div>
        <span className="flex-1" />
        <LockButton />
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="flex-1 pb-20 md:pb-0">{children}</main>
      </div>

      <nav aria-label="Sections" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-surface safe-bottom md:hidden">
        {NAV.map(n => (
          <NavLink key={n.to} to={n.to} end={n.to === "/"}
            className={({ isActive }) => cx("flex flex-1 flex-col items-center gap-0.5 py-2 text-[10.5px]", isActive ? "text-accent" : "text-muted")}>
            <n.icon size={19} /> {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function LockButton() {
  return (
    <button onClick={() => vault.lock()} title="Lock now (⌘⇧L)"
      className="flex items-center justify-center gap-2 rounded-xl border border-border py-2 text-[13px] text-muted hover:text-fg hover:bg-surface-2">
      <Lock size={15} /> Lock now
    </button>
  );
}

function TopBar() {
  const { pathname } = useLocation();
  const title = NAV.find(n => n.to === pathname)?.label ?? "Kolo";
  return (
    <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-bg/85 px-4 py-2 backdrop-blur safe-top md:px-6">
      <span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent md:hidden"><Lock size={15} /></span>
      <span className="text-[15px] font-medium md:hidden">{title}</span>
      <span className="flex-1" />
      <SyncBadge />
      <IconBtn label="Lock now" onClick={() => vault.lock()} className="md:hidden"><Lock size={17} /></IconBtn>
    </header>
  );
}

/** What sync is doing, in as few words as possible. */
export function SyncBadge() {
  const s = useSync();
  const map = {
    off: { text: "Not connected", icon: CloudOff, tone: "text-muted" },
    syncing: { text: "Syncing…", icon: RefreshCw, tone: "text-muted" },
    synced: { text: "Synced", icon: Cloud, tone: "text-muted" },
    paused: { text: "Resume sync", icon: CloudOff, tone: "text-warning" },
    offline: { text: "Offline", icon: CloudOff, tone: "text-muted" },
    error: { text: "Sync problem", icon: CloudOff, tone: "text-danger" },
  }[s.status];
  const Icon = map.icon;
  return (
    <button onClick={() => void syncNow()} title={s.error ?? map.text}
      className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] hover:bg-surface-2", map.tone)}>
      <Icon size={14} className={s.status === "syncing" ? "animate-spin" : ""} />
      <span className="hidden sm:inline">{map.text}</span>
    </button>
  );
}
