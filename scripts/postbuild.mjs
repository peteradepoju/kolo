// After the build:
//   • the service worker, listing every file to keep for offline use
//   • 404.html, which GitHub Pages serves for deep links like /kolo/health
//   • a Content-Security-Policy meta tag, since GitHub Pages cannot send headers
//   • build.json: the SHA-256 of every file, so the running code can be checked against the build
//
// Nothing here may depend on the clock: the output has to be identical for identical input, or
// "verify this build" is worthless. The service worker's version comes from the content instead.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const dist = "dist";
const base = process.env.BASE_PATH ?? "/kolo/";
const sha256 = buf => createHash("sha256").update(buf).digest("hex");

const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(relative(dist, p).split("\\").join("/"));
  }
})(dist);

const keep = files.filter(f =>
  !/^(sw\.js|404\.html|build\.json)$/.test(f)
  && !f.endsWith(".map")
  && !/\.(woff|ttf|eot)$/.test(f)
  && !(f.includes("cyrillic") || f.includes("greek") || f.includes("vietnamese")));

// ── The page's own policy ──────────────────────────────────────────────────
// Kolo talks to Google (sign-in and Drive) and, only when you switch it on, to Have I Been Pwned.
// Nothing else is reachable from the page, so a stray script has nowhere to send anything.
const indexPath = join(dist, "index.html");
let html = readFileSync(indexPath, "utf8");
const inlineHashes = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m => `'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
const csp = [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' https://accounts.google.com ${inlineHashes.join(" ")}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",          // the build inlines the small font files
  "connect-src 'self' https://www.googleapis.com https://accounts.google.com https://api.pwnedpasswords.com",
  "frame-src 'self' blob: https://accounts.google.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  // frame-ancestors is ignored in a meta tag and GitHub Pages cannot send headers, so the page
  // refuses to run inside a frame itself (see the inline script in index.html).
].join("; ");
html = html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />\n    <meta name="referrer" content="no-referrer" />`);
writeFileSync(indexPath, html);

// ── Offline ────────────────────────────────────────────────────────────────
const listed = ["", "index.html", ...keep.filter(f => f !== "index.html")];
const version = sha256(JSON.stringify(listed) + keep.map(f => sha256(readFileSync(join(dist, f)))).join("")).slice(0, 12);
const sw = readFileSync("scripts/sw.template.js", "utf8")
  .replace("__VERSION__", version)
  .replace("__FILES__", JSON.stringify(listed));
writeFileSync(join(dist, "sw.js"), sw);

writeFileSync(join(dist, "404.html"), `<!doctype html><meta charset="utf-8"><title>Kolo</title><script>
try { sessionStorage.setItem("kolo:redirect", location.pathname + location.search + location.hash); } catch (e) {}
location.replace(${JSON.stringify(base)});
</script>`);

// ── What this build is ─────────────────────────────────────────────────────
const hashes = {};
for (const f of files) {
  if (f === "build.json") continue;
  hashes[f] = sha256(readFileSync(join(dist, f)));
}
hashes["sw.js"] = sha256(readFileSync(join(dist, "sw.js")));
hashes["index.html"] = sha256(readFileSync(indexPath));
const info = {
  commit: process.env.GITHUB_SHA ?? "local build",
  builtAt: process.env.GITHUB_RUN_ID ? `run ${process.env.GITHUB_RUN_ID}` : "local",
  files: Object.fromEntries(Object.keys(hashes).sort().map(k => [k, hashes[k]])),
};
writeFileSync(join(dist, "build.json"), JSON.stringify(info, null, 2));

const canonical = Object.keys(info.files).map(k => `${k} ${info.files[k]}`).join("\n");
const fingerprint = (sha256(Buffer.from(canonical, "utf8")).match(/.{4}/g) ?? []).slice(0, 8).join(" ").toUpperCase();

console.log(`postbuild: sw.js (${keep.length} files, ${version}), 404.html, CSP, build.json`);
console.log(`\n  Build fingerprint: ${fingerprint}`);
console.log("  (Settings → Verify this build should show exactly this.)\n");
