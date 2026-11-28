// The part of Kolo that runs on the page itself.
//
// It does two things and no more: fills a login when you ask it to from the popup, and offers to
// save one after you sign in somewhere new. It never reads a page on its own, never sends page
// contents anywhere, and asks the background worker for a password only at the moment of filling.

const api = (globalThis as unknown as { browser?: typeof chrome }).browser ?? chrome;

interface Fields { user: HTMLInputElement | null; pass: HTMLInputElement }

/** The password box in front of you, and the username box that belongs with it. */
function fields(): Fields | null {
  const passes = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(visible);
  if (!passes.length) return null;
  const pass = passes[0];
  const form = pass.form;
  const candidates = [...(form ?? document).querySelectorAll<HTMLInputElement>("input")]
    .filter(i => visible(i) && /^(text|email|tel|)$/i.test(i.type) && i.type !== "password");
  // The box just above the password is nearly always the username.
  const before = candidates.filter(i => i.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING);
  const user = before.at(-1)
    ?? candidates.find(i => /user|email|login|account|phone/i.test(`${i.name} ${i.id} ${i.autocomplete} ${i.placeholder}`))
    ?? candidates[0] ?? null;
  return { user, pass };
}

const visible = (el: HTMLElement) => !!el.offsetParent && !el.hidden && getComputedStyle(el).visibility !== "hidden";

/** Types into a field the way a person would, so frameworks notice the change. */
function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

api.runtime.onMessage.addListener((msg: { type: string; username?: string; password?: string }) => {
  if (msg.type !== "kolo-fill") return;
  const f = fields();
  if (!f) return;
  if (f.user && msg.username) type(f.user, msg.username);
  if (msg.password) type(f.pass, msg.password);
  f.pass.focus();
});

// ── Offering to save a new login ───────────────────────────────────────────
let lastSeen: { username: string; password: string } | null = null;

const remember = () => {
  const f = fields();
  if (!f || !f.pass.value) return;
  lastSeen = { username: f.user?.value ?? "", password: f.pass.value };
};

document.addEventListener("submit", remember, true);
document.addEventListener("click", e => {
  const t = e.target as HTMLElement | null;
  if (t?.closest('button, input[type="submit"], [role="button"]')) remember();
}, true);
addEventListener("beforeunload", () => { if (lastSeen) void offer(lastSeen); });
addEventListener("pagehide", () => { if (lastSeen) void offer(lastSeen); });

async function offer(seen: { username: string; password: string }) {
  lastSeen = null;
  try {
    const known = await api.runtime.sendMessage({ type: "forPage", url: location.href }) as { id: string; username: string }[] | undefined;
    if (!Array.isArray(known)) return;                        // locked, or nothing to compare with
    const match = known.find(k => k.username === seen.username);
    if (match) return;                                        // already saved under that username
    bar(seen);
  } catch { /* the background worker is asleep; nothing to offer */ }
}

/** A small bar at the top of the page, in a shadow root so the site's CSS can't touch it. */
function bar(seen: { username: string; password: string }) {
  if (document.getElementById("kolo-save-bar")) return;
  const host = document.createElement("div");
  host.id = "kolo-save-bar";
  host.style.cssText = "position:fixed;top:12px;right:12px;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      .card { font: 14px/1.4 system-ui, sans-serif; background: #16151B; color: #ECEAF2; border-radius: 14px;
              box-shadow: 0 12px 48px rgba(0,0,0,.35); padding: 12px 14px; width: 290px; }
      .who { color: #9A97A8; font-size: 12.5px; margin: 2px 0 10px; word-break: break-all; }
      .row { display: flex; gap: 8px; }
      button { flex: 1; border: 0; border-radius: 9px; padding: 8px 10px; font: inherit; font-size: 13px; cursor: pointer; }
      .save { background: #E0B055; color: #16151B; font-weight: 600; }
      .no { background: transparent; color: #9A97A8; }
    </style>
    <div class="card">
      <div><b>Save this login to Kolo?</b></div>
      <div class="who">${escapeHtml(seen.username || "(no username)")} · ${escapeHtml(location.hostname)}</div>
      <div class="row"><button class="no">Not now</button><button class="save">Save</button></div>
    </div>`;
  document.documentElement.appendChild(host);
  const close = () => host.remove();
  root.querySelector(".no")!.addEventListener("click", close);
  root.querySelector(".save")!.addEventListener("click", () => {
    void api.runtime.sendMessage({ type: "save", url: location.href, username: seen.username, password: seen.password });
    close();
  });
  setTimeout(close, 20_000);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
