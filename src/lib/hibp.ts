// "Has this password turned up in a breach?" — asked without telling anyone the password.
//
// Kolo hashes the password with SHA-1 locally, sends only the first five characters of the hash,
// and gets back every suffix that shares that prefix (about 800 of them). The comparison happens
// here. The service never learns your password, nor which of the 800 was yours. This is Have I
// Been Pwned's "range" API, and it is the only outside request Kolo ever makes — it is off until
// you switch it on in Settings.

const API = "https://api.pwnedpasswords.com/range/";

async function sha1Hex(s: string) {
  const h = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

const cache = new Map<string, Map<string, number>>();

/** How many times this password appears in known breaches. 0 means it hasn't turned up. */
export async function breachCount(password: string): Promise<number> {
  if (!password) return 0;
  const hash = await sha1Hex(password);
  const prefix = hash.slice(0, 5), suffix = hash.slice(5);
  let bucket = cache.get(prefix);
  if (!bucket) {
    const res = await fetch(API + prefix, { headers: { "Add-Padding": "true" } });
    if (!res.ok) throw new Error(`Breach check failed (${res.status})`);
    bucket = new Map();
    for (const line of (await res.text()).split("\n")) {
      const [suf, count] = line.trim().split(":");
      if (suf) bucket.set(suf, Number(count) || 0);
    }
    cache.set(prefix, bucket);
  }
  return bucket.get(suffix) ?? 0;
}

export const clearBreachCache = () => cache.clear();
