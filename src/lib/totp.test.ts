import { describe, expect, it } from "vitest";
import { parseTotp, totp, totpLabel } from "./totp";

// The test values come from RFC 6238's appendix, with the usual six digits rather than eight.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("two-factor codes", () => {
  it("matches the codes in RFC 6238", async () => {
    const cfg = parseTotp(RFC_SECRET)!;
    expect((await totp(cfg, 59_000)).code).toBe("287082");
    expect((await totp(cfg, 1111111109_000)).code).toBe("081804");
    expect((await totp(cfg, 1234567890_000)).code).toBe("005924");
  });

  it("counts down within the 30-second step", async () => {
    const cfg = parseTotp(RFC_SECRET)!;
    expect((await totp(cfg, 45_000)).remaining).toBe(15);
    expect((await totp(cfg, 60_000)).remaining).toBe(30);
  });

  it("reads an otpauth:// link, including its issuer and digits", () => {
    const cfg = parseTotp(`otpauth://totp/Example:you@example.com?secret=${RFC_SECRET}&issuer=Example&digits=8&period=60&algorithm=SHA256`);
    expect(cfg).toMatchObject({ secret: RFC_SECRET, digits: 8, period: 60, algorithm: "SHA-256" });
    expect(totpLabel(`otpauth://totp/Example:you@example.com?secret=${RFC_SECRET}&issuer=Example`)).toEqual({ issuer: "Example", account: "you@example.com" });
  });

  it("turns down something that isn't a secret at all", () => {
    expect(parseTotp("")).toBeNull();
    expect(parseTotp("hello")).toBeNull();
    expect(parseTotp("otpauth://totp/Example?issuer=Example")).toBeNull();
  });
});
