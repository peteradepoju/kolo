// "Is the Kolo I'm running the Kolo that was built from the repository?"
//
// A password manager served from the web has one unavoidable weakness: whoever can publish the
// page can publish different code tomorrow, and that code sees your master password. Kolo cannot
// make that impossible, but it can make it *noisy*.
//
// Every build writes build.json: the SHA-256 of each file it produced, plus the commit it came
// from. GitHub Actions prints the same hashes in a public log that the person who pushes cannot
// quietly rewrite. This file recomputes the hashes of the code actually running in your browser,
// so you can compare the two. They should match, every time, for ever.

export interface BuildInfo {
  commit: string;
  builtAt: string;
  files: Record<string, string>;      // served path → sha-256, hex
}

export interface FileCheck { path: string; expected: string; actual: string | null; ok: boolean }
export interface Verdict {
  info: BuildInfo | null;
  checks: FileCheck[];
  ok: boolean;
  unreadable: number;
  error?: string;
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");

export async function sha256(bytes: ArrayBuffer): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}

/** Fetches each file this build claims to be made of and hashes what the browser actually got. */
export async function verifyBuild(): Promise<Verdict> {
  const base = import.meta.env.BASE_URL;
  let info: BuildInfo;
  try {
    const res = await fetch(`${base}build.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(`build.json came back ${res.status}`);
    info = (await res.json()) as BuildInfo;
  } catch (e) {
    return { info: null, checks: [], ok: false, unreadable: 0, error: (e as Error).message };
  }

  const checks: FileCheck[] = [];
  for (const [path, expected] of Object.entries(info.files)) {
    try {
      const res = await fetch(base + path, { cache: "no-store" });
      const actual = res.ok ? await sha256(await res.arrayBuffer()) : null;
      checks.push({ path, expected, actual, ok: actual === expected });
    } catch {
      checks.push({ path, expected, actual: null, ok: false });
    }
  }
  const unreadable = checks.filter(c => c.actual === null).length;
  return { info, checks, ok: checks.length > 0 && checks.every(c => c.ok), unreadable };
}

/** One short string standing for the whole build, easy to read down a phone and compare. */
export async function buildFingerprint(info: BuildInfo): Promise<string> {
  const canonical = Object.keys(info.files).sort().map(k => `${k} ${info.files[k]}`).join("\n");
  const digest = await sha256(new TextEncoder().encode(canonical).buffer as ArrayBuffer);
  return (digest.match(/.{4}/g) ?? []).slice(0, 8).join(" ").toUpperCase();
}
