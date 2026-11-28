import { describe, expect, it } from "vitest";
import { detectSource, importText, parseCsv, toCsv, toPlainCsv } from "./io";
import type { Item } from "./model";

describe("reading a CSV", () => {
  it("copes with quotes, commas and newlines inside a field", () => {
    const rows = parseCsv('a,b,c\n1,"two, with comma","line\none"\n');
    expect(rows[1]).toEqual(["1", "two, with comma", "line\none"]);
  });

  it("survives a doubled quote and a trailing blank line", () => {
    expect(parseCsv('x\n"say ""hi"""\n\n')[1]).toEqual(['say "hi"']);
  });

  it("writes back what it read", () => {
    const rows = [["a", 'b "quoted"'], ["c,d", "e\nf"]];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe("working out where an export came from", () => {
  it("knows the usual suspects", () => {
    expect(detectSource(["url", "username", "password", "totp", "extra", "name", "grouping", "fav"])).toBe("lastpass");
    expect(detectSource(["folder", "favorite", "type", "name", "notes", "login_uri", "login_username", "login_password"])).toBe("bitwarden");
    expect(detectSource(["Title", "Url", "Username", "Password", "OTPAuth", "Notes"])).toBe("1password");
    expect(detectSource(["name", "url", "username", "password", "note"])).toBe("chrome");
    expect(detectSource(["something", "else"])).toBe("unknown");
  });
});

describe("importing", () => {
  it("reads a LastPass export, notes and all", () => {
    const csv = [
      "url,username,password,totp,extra,name,grouping,fav",
      "https://mail.example,me@example.com,s3cret,JBSWY3DPEHPK3PXP,my note,Mail,Work,1",
      "http://sn,,,,A secure note body,Passport details,Personal,0",
    ].join("\n");
    const r = importText(csv);
    expect(r.source).toBe("lastpass");
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toMatchObject({
      kind: "login", title: "Mail", fav: true, folder: "Work",
      fields: { username: "me@example.com", password: "s3cret", totp: "JBSWY3DPEHPK3PXP", url: "https://mail.example", notes: "my note" },
    });
    expect(r.items[1]).toMatchObject({ kind: "note", title: "Passport details", fields: { body: "A secure note body" } });
  });

  it("reads Chrome's export", () => {
    const r = importText("name,url,username,password,note\nGitHub,https://github.com,pete,hunter2,\n");
    expect(r.source).toBe("chrome");
    expect(r.items[0].fields).toMatchObject({ username: "pete", password: "hunter2", url: "https://github.com" });
    expect(r.items[0].fields.notes).toBeUndefined();
  });

  it("reads Bitwarden's JSON, including cards and folders", () => {
    const json = JSON.stringify({
      folders: [{ id: "f1", name: "Money" }],
      items: [
        { type: 1, name: "Bank login", folderId: "f1", favorite: true, login: { username: "pete", password: "pw", uris: [{ uri: "https://bank.example" }] } },
        { type: 3, name: "Debit card", card: { cardholderName: "P A", number: "5399000000000000", expMonth: "09", expYear: "28", code: "123", brand: "Mastercard" } },
        { type: 2, name: "A note", notes: "remember this" },
      ],
    });
    const r = importText(json);
    expect(r.source).toBe("bitwarden-json");
    expect(r.items.map(i => i.kind)).toEqual(["login", "card", "note"]);
    expect(r.items[0]).toMatchObject({ folder: "Money", fav: true });
    expect(r.items[1].fields).toMatchObject({ number: "5399000000000000", expiry: "09/28", cvv: "123" });
  });

  it("skips rows with nothing in them rather than making empty items", () => {
    const r = importText("name,url,username,password\n,,,\nReal,https://x.example,me,pw\n");
    expect(r.items).toHaveLength(1);
  });

  it("doesn't pretend to know when an imported password was last changed", () => {
    const r = importText("name,url,username,password\nX,https://x.example,me,pw\n");
    expect(r.items[0].changedAt).toBeUndefined();
  });
});

describe("the readable export", () => {
  it("writes one row per item, with the secret in its own column", () => {
    const items: { item: Item }[] = [
      { item: { kind: "login", title: "Mail", fields: { username: "me", password: "pw", url: "https://m.example" } } },
      { item: { kind: "note", title: "Note", fields: { body: "text, with comma" } } },
    ];
    const rows = parseCsv(toPlainCsv(items));
    expect(rows[0]).toEqual(["kind", "title", "username", "password", "url", "totp", "notes", "folder"]);
    expect(rows[1]).toEqual(["login", "Mail", "me", "pw", "https://m.example", "", "", ""]);
    expect(rows[2][6]).toBe("text, with comma");
  });
});
