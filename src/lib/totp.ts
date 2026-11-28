// Two-factor codes (TOTP, RFC 6238), like Google Authenticator, from the secret
// a site shows you when you turn on 2FA (or its otpauth:// link).

function base32(s: string) {
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  const out: number[] = [];
  for (const c of clean) bits += alpha.indexOf(c).toString(2).padStart(5, "0");
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return new Uint8Array(out);
}

export interface TotpConfig { secret: string; digits: number; period: number; algorithm: "SHA-1" | "SHA-256" | "SHA-512" }

export function parseTotp(input: string): TotpConfig | null {
  const v = input.trim();
  if (!v) return null;
  if (v.startsWith("otpauth://")) {
    try {
      const u = new URL(v);
      const secret = u.searchParams.get("secret");
      if (!secret) return null;
      const alg = (u.searchParams.get("algorithm") ?? "SHA1").toUpperCase().replace("SHA", "SHA-") as TotpConfig["algorithm"];
      return { secret, digits: Number(u.searchParams.get("digits")) || 6, period: Number(u.searchParams.get("period")) || 30, algorithm: ["SHA-1", "SHA-256", "SHA-512"].includes(alg) ? alg : "SHA-1" };
    } catch { return null; }
  }
  return base32(v).length >= 10 ? { secret: v, digits: 6, period: 30, algorithm: "SHA-1" } : null;
}

export async function totp(cfg: TotpConfig, now = Date.now()) {
  const counter = Math.floor(now / 1000 / cfg.period);
  const msg = new Uint8Array(8);
  let c = counter; for (let i = 7; i >= 0; i--) { msg[i] = c & 0xff; c = Math.floor(c / 256); }
  const key = await crypto.subtle.importKey("raw", base32(cfg.secret) as BufferSource, { name: "HMAC", hash: cfg.algorithm }, false, ["sign"]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, msg));
  const o = h[h.length - 1] & 0x0f;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return { code: String(bin % 10 ** cfg.digits).padStart(cfg.digits, "0"), remaining: cfg.period - (Math.floor(now / 1000) % cfg.period), period: cfg.period };
}

/** Everything an authenticator app shows: issuer and account, from an otpauth:// link. */
export function totpLabel(input: string): { issuer?: string; account?: string } {
  const v = input.trim();
  if (!v.startsWith("otpauth://")) return {};
  try {
    const u = new URL(v);
    const label = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
    const [a, b] = label.split(":");
    return { issuer: u.searchParams.get("issuer") ?? (b ? a : undefined), account: b ?? a };
  } catch { return {}; }
}
