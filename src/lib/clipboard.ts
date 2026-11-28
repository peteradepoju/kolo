import { toast } from "../components/ui";

// Copying a secret is the one moment it leaves Kolo, so it leaves for as short a time as possible:
// the clipboard is cleared half a minute later, and only if nothing else has been copied since.

let last = "";

export async function copySecret(text: string, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    last = text;
    toast(`${what} · the clipboard clears in 30 seconds`);
    setTimeout(async () => {
      if (last !== text) return;                  // something else has been copied since; leave it alone
      try { await navigator.clipboard.writeText(""); last = ""; } catch {}
    }, 30_000);
  } catch {
    toast("Your browser wouldn't let Kolo copy that", { tone: "error" });
  }
}

export async function copyPlain(text: string, what = "Copied") {
  try { await navigator.clipboard.writeText(text); toast(what); }
  catch { toast("Your browser wouldn't let Kolo copy that", { tone: "error" }); }
}
