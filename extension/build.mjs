// Builds the browser extension for Chrome/Edge and Firefox, and zips each one.
//
// It shares the app's own crypto, merge logic and item model by importing straight from src/lib,
// so there is only ever one implementation of the parts that matter.
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { deflateRawSync, crc32 } from "node:zlib";
import { join } from "node:path";

const OUT = "extension/dist";
// Chrome runs the background as an ES module service worker; Firefox runs it as a plain
// background script, so there it is bundled as one file with no imports to resolve.
const TARGETS = [
  { name: "chrome", manifest: "extension/manifest.chrome.json", backgroundFormat: "esm" },
  { name: "firefox", manifest: "extension/manifest.firefox.json", backgroundFormat: "iife" },
];

await rm(OUT, { recursive: true, force: true });

for (const t of TARGETS) {
  const dir = join(OUT, t.name);
  await mkdir(dir, { recursive: true });
  const common = { bundle: true, target: "es2022", platform: "browser", legalComments: "none", logLevel: "warning" };
  await build({ ...common, entryPoints: ["extension/src/popup.ts"], outfile: join(dir, "popup.js"), format: "esm" });
  await build({ ...common, entryPoints: ["extension/src/background.ts"], outfile: join(dir, "background.js"), format: t.backgroundFormat });
  // A content script is never a module, in either browser.
  await build({ ...common, entryPoints: ["extension/src/content.ts"], outfile: join(dir, "content.js"), format: "iife" });
  await cp("extension/static/popup.html", join(dir, "popup.html"));
  await cp("extension/static/popup.css", join(dir, "popup.css"));
  await cp("extension/static/icon-48.png", join(dir, "icon-48.png"));
  await cp("extension/static/icon-128.png", join(dir, "icon-128.png"));
  await writeFile(join(dir, "manifest.json"), await readFile(t.manifest));
  await zip(dir, join(OUT, `kolo-${t.name}.zip`));
  console.log(`extension: ${t.name} → ${dir}`);
}

/** The modification time, in the packed MS-DOS form a zip entry carries (date in the high half). */
function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (Math.floor(d.getSeconds() / 2));
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return ((date << 16) >>> 0) | time;
}

/** A small store/deflate zip writer, so the build needs no extra dependency. */
async function zip(dir, outFile) {
  const { readdir, stat } = await import("node:fs/promises");
  const names = (await readdir(dir)).sort();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const path = join(dir, name);
    if ((await stat(path)).isDirectory()) continue;
    const data = await readFile(path);
    const deflated = deflateRawSync(data);
    const useRaw = deflated.length >= data.length;
    const body = useRaw ? data : deflated;
    const method = useRaw ? 0 : 8;
    const crc = crc32(data) >>> 0;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(dosTime(), 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, body);
    const dirEntry = Buffer.alloc(46);
    dirEntry.writeUInt32LE(0x02014b50, 0);
    dirEntry.writeUInt16LE(20, 4);
    dirEntry.writeUInt16LE(20, 6);
    dirEntry.writeUInt16LE(method, 10);
    dirEntry.writeUInt32LE(dosTime(), 12);
    dirEntry.writeUInt32LE(crc, 16);
    dirEntry.writeUInt32LE(body.length, 20);
    dirEntry.writeUInt32LE(data.length, 24);
    dirEntry.writeUInt16LE(nameBuf.length, 28);
    dirEntry.writeUInt32LE(offset, 42);
    central.push(dirEntry, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  await new Promise((res, rej) => {
    const out = createWriteStream(outFile);
    out.on("error", rej);
    out.on("finish", res);
    for (const c of chunks) out.write(c);
    out.write(centralBuf);
    out.write(end);
    out.end();
  });
}
