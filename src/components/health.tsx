import { AlertTriangle, ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { buildReport, type Finding, PROBLEM_LABEL, secretsOf } from "../lib/health";
import { breachCount } from "../lib/hibp";
import { breachCheckDisabled } from "../lib/hibp-note";
import { useItems, usePrefs } from "../lib/items";
import { Button, Empty, PageHeader, Spinner, toast, Toggle } from "./ui";
import { ItemSheet } from "./item-sheet";

// Where the vault is weak. Everything here is worked out on this device from items already
// decrypted in memory. The breach check is the one exception and it is off until you turn it on;
// even then it never sends a password, only the first five characters of its hash (see hibp.ts).

export function HealthView() {
  const { items } = useItems();
  const { prefs, setPrefs } = usePrefs();
  const [breaches, setBreaches] = useState<Map<string, number> | null>(null);
  const [checking, setChecking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const report = useMemo(
    () => buildReport(items ?? [], { ageMonths: prefs.ageMonths, breaches: breaches ?? undefined }),
    [items, prefs.ageMonths, breaches],
  );

  const runCheck = async () => {
    setChecking(true);
    try {
      const found = new Map<string, number>();
      const unique = [...new Set(secretsOf(items ?? []).map(s => s.value))];
      for (const pw of unique) {
        try { const n = await breachCount(pw); if (n) found.set(pw, n); } catch { /* keep going */ }
      }
      setBreaches(found);
      toast(found.size ? `${found.size} of your passwords appear in known breaches` : "None of your passwords appear in known breaches");
    } finally { setChecking(false); }
  };

  const current = openId ? (items ?? []).find(e => e.id === openId) ?? null : null;
  const tone = report.score >= 90 ? "text-success" : report.score >= 60 ? "text-warning" : "text-danger";

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-5 md:px-6 md:py-8">
      <PageHeader title="Password health" sub={`${report.checked} ${report.checked === 1 ? "password" : "passwords"} looked at`} />

      <div className="card mb-4 flex items-center gap-4 p-4">
        <div className={`text-[34px] font-medium tabular ${tone}`}>{report.score}<span className="text-[16px] text-muted">/100</span></div>
        <div className="min-w-0 flex-1 text-[13px] text-muted">
          {report.findings.length
            ? <>{report.findings.length} {report.findings.length === 1 ? "password needs" : "passwords need"} attention: {Object.entries(report.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${PROBLEM_LABEL[k as keyof typeof PROBLEM_LABEL].toLowerCase()}`).join(", ")}.</>
            : report.checked ? "Nothing to fix. Every password here is long, unique and recent." : "Add a password or two and this page will tell you how they are doing."}
        </div>
      </div>

      <div className="card mb-4 p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[14px] font-medium">Check against known breaches</p>
            <p className="mt-0.5 text-[12.5px] text-muted">{breachCheckDisabled}</p>
          </div>
          <Toggle on={prefs.breachCheck} onChange={v => void setPrefs({ breachCheck: v })} label="Check against known breaches" />
        </div>
        {prefs.breachCheck && (
          <Button className="mt-3 w-full" onClick={() => void runCheck()} disabled={checking || !report.checked}>
            {checking ? <><Spinner size={15} /> Checking…</> : <><RefreshCw size={15} /> Check now</>}
          </Button>
        )}
      </div>

      <div className="card mb-4 flex items-center justify-between gap-4 p-4">
        <span className="text-[14px]">Call a password old after</span>
        <select value={prefs.ageMonths} onChange={e => void setPrefs({ ageMonths: Number(e.target.value) })} aria-label="Call a password old after" className="field h-10 w-36">
          <option value={0}>Never</option>
          <option value={6}>6 months</option>
          <option value={12}>1 year</option>
          <option value={24}>2 years</option>
        </select>
      </div>

      {!report.findings.length ? (
        <Empty icon={<ShieldCheck size={28} />} title={report.checked ? "All clear" : "Nothing to check yet"}>
          {report.checked ? "Kolo will say so here if that changes." : "Passwords you save will show up here."}
        </Empty>
      ) : (
        <ul className="space-y-2">
          {report.findings.map(f => <Card key={f.id} f={f} onOpen={() => setOpenId(f.id)} />)}
        </ul>
      )}

      <ItemSheet open={!!openId} onClose={() => setOpenId(null)} id={openId} item={current?.item ?? null} newKind={null} />
    </div>
  );
}

function Card({ f, onOpen }: { f: Finding; onOpen: () => void }) {
  const worst = f.problems[0];
  return (
    <li className="card p-3">
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 grid size-9 flex-none place-items-center rounded-xl ${worst === "breached" || worst === "weak" ? "bg-danger/10 text-danger" : "bg-warning/10 text-warning"}`}>
          <AlertTriangle size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <button onClick={onOpen} className="block max-w-full truncate text-left text-[14.5px] font-medium hover:underline">{f.title}</button>
          {f.where && <p className="truncate text-[12px] text-muted">{f.where}</p>}
          <ul className="mt-1.5 space-y-0.5 text-[12.5px] text-muted">
            {f.problems.map(p => (
              <li key={p}>
                • {PROBLEM_LABEL[p]}
                {p === "breached" && f.breaches ? ` — seen ${f.breaches.toLocaleString()} times in breach data` : ""}
                {p === "reused" && f.sharedWith?.length ? ` — also on ${f.sharedWith.slice(0, 3).join(", ")}${f.sharedWith.length > 3 ? ` and ${f.sharedWith.length - 3} more` : ""}` : ""}
                {p === "old" && f.days !== null ? ` — last changed ${Math.round(f.days / 30)} months ago` : ""}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-none flex-col gap-1.5">
          <Button size="sm" onClick={onOpen}>Fix</Button>
          {f.url && (
            <a href={f.url.includes("://") ? f.url : `https://${f.url}`} target="_blank" rel="noreferrer noopener"
              className="inline-flex h-8 items-center gap-1 rounded-full border border-border px-3 text-[13px] text-muted hover:text-fg">
              <ExternalLink size={13} /> Site
            </a>
          )}
        </div>
      </div>
    </li>
  );
}
