import { chromium } from "playwright";

// An end-to-end run through the real app: make a vault, add a login, lock it, open it again, and
// check that nothing readable ended up in storage. Needs Playwright and a server:
//   npm run build && npx vite preview --port 4173 &   then   node scripts/smoke.mjs
const URL = process.env.KOLO_URL ?? "http://localhost:4173/kolo/";
const errors = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on("pageerror", e => errors.push("pageerror: " + e.message));
page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });

const step = async (name, fn) => { await fn(); console.log("✓", name); };

await page.goto(URL, { waitUntil: "networkidle" });

await step("welcome screen", async () => {
  await page.getByRole("button", { name: /create a new vault/i }).click();
  await page.waitForSelector('input[placeholder="Master password"]');
});

await step("create the vault", async () => {
  await page.fill('input[placeholder="Master password"]', "correct horse battery staple");
  await page.fill('input[placeholder="Type it again"]', "correct horse battery staple");
  await page.fill('input[placeholder*="hint"]', "the xkcd one");
  await page.check('input[type="checkbox"]');
  await page.getByRole("button", { name: /create the vault/i }).click();
  await page.waitForSelector("text=Your vault", { timeout: 30000 });
});

await step("add a login", async () => {
  await page.getByRole("button", { name: /^New$/ }).click();
  await page.getByRole("menuitem").or(page.getByText("A website or app login", { exact: false })).first().click();
  await page.fill('input[aria-label="Name"]', "GTBank");
  await page.getByLabel("Username or email").fill("peter@example.com");
  await page.getByRole("button", { name: /make up a strong password/i }).click();
  await page.getByLabel("Website", { exact: true }).fill("https://gtbank.com.ng");
  await page.getByRole("button", { name: /^Save$/ }).click();
  await page.waitForSelector("text=GTBank");
});

await step("search finds it", async () => {
  await page.fill('input[aria-label="Search your vault"]', "gtb");
  await page.waitForSelector("text=peter@example.com");
  await page.fill('input[aria-label="Search your vault"]', "");
});

await step("health report sees a strong password", async () => {
  await page.getByRole("link", { name: "Health" }).click();
  await page.waitForSelector("text=All clear");
});

await step("generator makes one", async () => {
  await page.getByRole("link", { name: "Generator" }).click();
  await page.waitForSelector(".secret");
  const pw = await page.locator(".secret").first().innerText();
  if (pw.length < 12) throw new Error("generator produced: " + pw);
});

await page.screenshot({ path: "smoke-generator.png" });

await step("lock and unlock again", async () => {
  await page.getByRole("link", { name: "Vault" }).click();
  await page.getByRole("button", { name: /lock now/i }).first().click();
  await page.waitForSelector("text=Welcome back");
  if (!(await page.getByText("Hint: the xkcd one").isVisible())) throw new Error("hint missing");
  await page.fill('input[aria-label="Master password"]', "wrong password entirely");
  await page.getByRole("button", { name: /^Unlock$/ }).click();
  await page.waitForSelector("text=doesn't open this vault", { timeout: 20000 });
  await page.fill('input[aria-label="Master password"]', "correct horse battery staple");
  await page.getByRole("button", { name: /^Unlock$/ }).click();
  await page.waitForSelector("text=GTBank", { timeout: 30000 });
});

await step("the item survived a reload (sealed on disk)", async () => {
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("text=Welcome back");
  await page.fill('input[aria-label="Master password"]', "correct horse battery staple");
  await page.getByRole("button", { name: /^Unlock$/ }).click();
  await page.waitForSelector("text=GTBank", { timeout: 30000 });
});

await step("nothing readable is stored in the clear", async () => {
  const dump = await page.evaluate(async () => {
    const out = [];
    const req = indexedDB.open("kolo", 1);
    const db = await new Promise(res => { req.onsuccess = () => res(req.result); });
    const tx = db.transaction("kv", "readonly").objectStore("kv").getAll();
    const rows = await new Promise(res => { tx.onsuccess = () => res(tx.result); });
    out.push(JSON.stringify(rows));
    out.push(JSON.stringify(localStorage));
    return out.join("|");
  });
  for (const secret of ["GTBank", "peter@example.com", "correct horse battery staple"]) {
    if (dump.includes(secret)) throw new Error(`"${secret}" is readable in storage`);
  }
});

await page.screenshot({ path: "smoke-vault.png" });
await browser.close();

if (errors.length) { console.log("\nBrowser errors:\n" + errors.join("\n")); process.exit(1); }
console.log("\nAll smoke steps passed with no console errors.");
