import { CheckCircle2, ExternalLink, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { buildFingerprint, type Verdict, verifyBuild } from "../lib/integrity";
import { clientId } from "../lib/google";
import { copyPlain } from "../lib/clipboard";
import { Button, Modal, Spinner } from "./ui";

const built = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";

export function VerifyBuild({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [print, setPrint] = useState("");

  useEffect(() => {
    if (!open) { setVerdict(null); setPrint(""); return; }
    let alive = true;
    void verifyBuild().then(async v => {
      if (!alive) return;
      setVerdict(v);
      if (v.info) setPrint(await buildFingerprint(v.info));
    });
    return () => { alive = false; };
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} title="Verify this build">
      <p className="text-[13px] text-muted">
        Kolo has hashed the code running in this tab. Compare the fingerprint below with the one printed by the
        build that published it — GitHub&apos;s log of that run is public, and whoever pushes cannot quietly rewrite it.
        If the two differ, the code you are running is not the code in the repository: do not unlock your vault.
      </p>

      {!verdict ? <div className="grid place-items-center py-8"><Spinner size={22} /></div> : (
        <>
          <div className={`mt-4 flex items-start gap-3 rounded-xl p-3 ${verdict.ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`}>
            {verdict.ok ? <CheckCircle2 size={18} className="mt-0.5 shrink-0" /> : <ShieldAlert size={18} className="mt-0.5 shrink-0" />}
            <div className="min-w-0 text-[13px]">
              {verdict.error ? `No build record was served: ${verdict.error}`
                : verdict.ok ? `All ${verdict.checks.length} files match what this build says they should be.`
                : `${verdict.checks.filter(c => !c.ok).length} of ${verdict.checks.length} files do not match.`}
            </div>
          </div>

          {print && (
            <div className="mt-4">
              <p className="eyebrow mb-1">Fingerprint of this build</p>
              <button onClick={() => void copyPlain(print, "Fingerprint copied")} className="secret w-full rounded-xl border border-border bg-surface-2 p-3 text-left text-[14px]">
                {print}
              </button>
            </div>
          )}

          {verdict.info && (
            <dl className="mt-3 space-y-1 text-[12px] text-muted">
              <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint">Commit</dt><dd className="secret truncate">{verdict.info.commit}</dd></div>
              <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint">Built</dt><dd>{verdict.info.builtAt}</dd></div>
              {/* A swapped client ID would send your Google sign-in to someone else's app, so it
                  is worth being able to see which one this copy asks with. */}
              <div className="flex gap-2">
                <dt className="w-20 shrink-0 text-faint">Signs in as</dt>
                <dd className="secret truncate">{clientId() || "no client ID — Drive is off"}</dd>
              </div>
              {built && clientId() !== built && (
                <div className="flex gap-2"><dt className="w-20 shrink-0 text-faint" /><dd className="text-warning">This device overrides the client ID the build carries.</dd></div>
              )}
            </dl>
          )}

          {!!verdict.checks.filter(c => !c.ok).length && (
            <ul className="mt-3 max-h-40 space-y-1 overflow-auto text-[11.5px]">
              {verdict.checks.filter(c => !c.ok).map(c => (
                <li key={c.path} className="secret text-danger">{c.path} — {c.actual ? "changed" : "could not be read"}</li>
              ))}
            </ul>
          )}

          <p className="mt-4 text-[11.5px] text-faint">
            To rebuild this yourself and compare: <span className="secret">GITHUB_SHA=&lt;commit&gt; BASE_PATH={import.meta.env.BASE_URL} VITE_GOOGLE_CLIENT_ID=&lt;the id above&gt; npm ci &amp;&amp; npm run build</span>
          </p>
          <a href="https://github.com/peteradepoju/kolo/actions" target="_blank" rel="noreferrer noopener"
            className="mt-4 inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline">
            <ExternalLink size={14} /> Open the build logs on GitHub
          </a>
          <Button className="mt-4 w-full" onClick={onClose}>Close</Button>
        </>
      )}
    </Modal>
  );
}
