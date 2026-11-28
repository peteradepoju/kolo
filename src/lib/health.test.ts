import { describe, expect, it } from "vitest";
import { buildReport } from "./health";
import type { Entry } from "./items";
import type { Item } from "./model";

const login = (title: string, password: string, extra: Partial<Item> = {}): Entry => ({
  id: title, stamp: "0", item: { kind: "login", title, fields: { password, url: `https://${title}.example` }, createdAt: Date.now(), ...extra },
});

const DAY = 86_400_000;

describe("the health report", () => {
  it("finds weak, reused and old passwords, and leaves good ones alone", () => {
    const entries = [
      login("bank", "7Hs!wq2Zp#4mKd8Rt$6v"),
      login("shop", "password1"),
      login("forum", "samepass-everywhere"),
      login("mail", "samepass-everywhere"),
      login("old", "cR4!ngMw#9pLq2Zt%8b", { changedAt: Date.now() - 800 * DAY }),
    ];
    const r = buildReport(entries, { ageMonths: 12 });
    const by = Object.fromEntries(r.findings.map(f => [f.id, f.problems]));
    expect(by.shop).toContain("weak");
    expect(by.forum).toContain("reused");
    expect(by.mail).toContain("reused");
    expect(by.old).toContain("old");
    expect(by.bank).toBeUndefined();
    expect(r.checked).toBe(5);
    expect(r.score).toBe(20);
  });

  it("says who else shares a reused password", () => {
    const r = buildReport([login("forum", "shared-one"), login("mail", "shared-one")], { ageMonths: 12 });
    expect(r.findings.find(f => f.id === "forum")!.sharedWith).toEqual(["mail"]);
  });

  it("never asks about an item that opted out, or one without a password", () => {
    const entries = [
      login("ignored", "password1", { skipHealth: true }),
      { id: "note", stamp: "0", item: { kind: "note", title: "note", fields: { body: "text" } } as Item },
      { id: "card", stamp: "0", item: { kind: "card", title: "card", fields: { number: "4111111111111111" } } as Item },
    ];
    const r = buildReport(entries, { ageMonths: 12 });
    expect(r.checked).toBe(0);
    expect(r.findings).toHaveLength(0);
    expect(r.score).toBe(100);
  });

  it("puts a breached password at the top and counts the sightings", () => {
    const entries = [login("shop", "password1"), login("bank", "breached-but-strong-1234567")];
    const r = buildReport(entries, { ageMonths: 12, breaches: new Map([["breached-but-strong-1234567", 42]]) });
    expect(r.findings[0].id).toBe("bank");
    expect(r.findings[0].breaches).toBe(42);
  });

  it("stops calling things old when the setting is off", () => {
    const r = buildReport([login("old", "cR4!ngMw#9pLq2Zt%8b", { changedAt: Date.now() - 3000 * DAY })], { ageMonths: 0 });
    expect(r.findings).toHaveLength(0);
  });
});
