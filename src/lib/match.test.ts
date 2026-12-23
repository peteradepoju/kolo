import { describe, expect, it } from "vitest";
import { matches, refuseToFill, registrable, sameSite } from "../../extension/src/common/match";
import type { Item } from "./model";

// Autofill is where a password manager can be tricked into handing a password to the wrong site,
// so this is the part worth being fussy about.

const login = (title: string, url: string) => ({ id: title, item: { kind: "login", title, fields: { url, username: `${title}@example.com`, password: "pw" } } as Item });

describe("working out the site", () => {
  it("strips subdomains and www", () => {
    expect(registrable("accounts.example.com")).toBe("example.com");
    expect(registrable("www.example.com")).toBe("example.com");
    expect(registrable("example.com")).toBe("example.com");
  });

  it("keeps the real name under a two-part suffix", () => {
    expect(registrable("my.bank.co.uk")).toBe("bank.co.uk");
    expect(registrable("www.gtbank.com.ng")).toBe("gtbank.com.ng");
  });
});

describe("matching a page to saved logins", () => {
  const vault = [login("bank", "https://bank.example.com"), login("shop", "https://shop.test"), login("note", "")];

  it("fills across subdomains of the same site", () => {
    expect(matches(vault, "https://login.bank.example.com/signin").map(e => e.id)).toEqual(["bank"]);
  });

  it("refuses a look-alike domain", () => {
    expect(matches(vault, "https://bank.example.com.evil.test/")).toEqual([]);
    expect(matches(vault, "https://notbank.example/")).toEqual([]);
    expect(matches(vault, "https://bank-example.com/")).toEqual([]);
    expect(sameSite("bank.example.com", "bank.example.com.evil.test")).toBe(false);
    expect(sameSite("bank.example.com", "bank.example.com.co")).toBe(false);
  });

  it("treats the parent domain as the same site, the way every manager does", () => {
    expect(matches(vault, "https://example.com/").map(e => e.id)).toEqual(["bank"]);
  });

  it("keeps one person's site separate from another's on shared hosting", () => {
    const pages = [login("mine", "https://alice.github.io/app")];
    expect(matches(pages, "https://bob.github.io/app")).toEqual([]);
    expect(matches(pages, "https://alice.github.io/other")).toHaveLength(1);
  });

  it("ignores items that aren't logins, and logins without a site", () => {
    expect(matches(vault, "https://shop.test/").map(e => e.id)).toEqual(["shop"]);
    expect(matches([{ id: "n", item: { kind: "note", title: "n", fields: {} } as Item }], "https://shop.test/")).toEqual([]);
  });

  it("puts the exact host first when several are saved for one site", () => {
    const two = [login("generic", "https://example.com"), login("exact", "https://accounts.example.com")];
    expect(matches(two, "https://accounts.example.com/login")[0].id).toBe("exact");
  });

  it("refuses pages that aren't safe to fill into at all", () => {
    expect(refuseToFill("https://shop.test/login")).toBeNull();
    expect(refuseToFill("http://localhost:5173/")).toBeNull();          // where you develop
    expect(refuseToFill("http://shop.test/login")).toBe("insecure");    // in the clear
    expect(refuseToFill("https://xn--80ak6aa92e.com/")).toBe("look-alike-name");
    expect(refuseToFill("about:blank")).toBe("not-a-web-page");
    // And a refused page offers nothing, even when something is saved for that name.
    expect(matches([login("shop", "https://shop.test")], "http://shop.test/login")).toEqual([]);
  });

  it("says nothing for a page that isn't a web page", () => {
    expect(matches(vault, "about:blank")).toEqual([]);
    expect(matches(vault, "not a url")).toEqual([]);
  });
});
