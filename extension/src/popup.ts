import type { Message } from "./background";

// The popup: unlock, fill, save, generate. It is a view onto the background worker — it holds no
// key of its own and forgets everything the moment it closes.

const api = (globalThis as unknown as { browser?: typeof chrome }).browser ?? chrome;
const app = document.getElementById("app")!;
const send = <T>(msg: Message) => api.runtime.sendMessage(msg) as Promise<T>;

interface State { unlocked: boolean; hasVault: boolean; signedIn: boolean; account: string; clientId: string; syncedAt: number | null; passkeys: boolean }
interface Hit { id: string; title: string; username: string; hasTotp: boolean }

type Props = Record<string, unknown> & { class?: string };
const el = (tag: string, props: Props = {}, ...kids: (Node | string)[]) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v as string;
    else if (k === "style") n.setAttribute("style", v as string);
    else Object.assign(n, { [k]: v });
  }
  n.append(...kids);
  return n;
};

async function currentTab() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function render() {
  const state = await send<State>({ type: "state" });
  app.replaceChildren();
  app.append(header(state));
  if (!state.clientId) return app.append(settings(state, "Kolo needs the Google client ID from your copy of the app. Settings → Google client ID in Kolo, or SETUP.md."));
  if (!state.signedIn) return app.append(signIn());
  if (!state.hasVault) return app.append(waiting());
  if (!state.unlocked) return app.append(unlockForm());
  app.append(await page());
  app.append(footer(state));
}

function header(state: State) {
  const h = el("div", { class: "head" },
    el("h1", {}, "Kolo"),
    el("span", { class: "spacer" }),
  );
  if (state.unlocked) {
    h.append(el("button", { class: "link", onclick: async () => { await send({ type: "lock" }); void render(); } }, "Lock"));
  }
  return h;
}

const signIn = () => el("div", { class: "stack" },
  el("p", { class: "muted" }, "Connect this browser to the Drive your vault lives in. Kolo only ever sees the files it made itself."),
  el("button", {
    class: "primary wide",
    onclick: async () => {
      const r = await send<{ ok: boolean; reason?: string }>({ type: "signIn" });
      if (!r.ok && r.reason) app.append(el("p", { class: "err" }, r.reason));
      void render();
    },
  }, "Connect Google Drive"),
);

const waiting = () => el("div", { class: "stack" },
  el("p", { class: "muted" }, "No vault has reached this browser yet. Make sure the Kolo app has synced at least once, then try again."),
  el("button", { class: "wide", onclick: async () => { await send({ type: "sync", interactive: true }); void render(); } }, "Look again"),
);

function unlockForm() {
  const input = el("input", { type: "password", placeholder: "Master password", autofocus: true }) as HTMLInputElement;
  const err = el("p", { class: "err" });
  const go = async () => {
    err.textContent = "";
    try {
      const r = await api.runtime.sendMessage({ type: "unlock", password: input.value }) as State & { error?: string };
      if (r?.error) throw new Error(r.error);
      void render();
    } catch (e) { err.textContent = (e as Error).message; input.select(); }
  };
  const form = el("form", { class: "stack" }, input, el("button", { class: "primary wide", type: "submit" }, "Unlock"), err);
  form.addEventListener("submit", e => { e.preventDefault(); void go(); });
  return form;
}

async function page() {
  const tab = await currentTab();
  const wrap = el("div", { class: "stack" });
  const answer = tab?.url?.startsWith("http") ? await send<Hit[] | { refused: string; why: string }>({ type: "forPage", url: tab.url }) : [];
  if (!Array.isArray(answer)) {
    wrap.append(el("p", { class: "err" }, answer.why), el("p", { class: "muted" }, "Kolo won't fill here."));
    return wrap;
  }
  const hits = answer;

  if (hits.length) {
    const list = el("ul", { class: "card" });
    for (const h of hits) {
      list.append(el("li", {}, el("div", { class: "item" },
        el("div", { class: "who" }, el("div", { class: "title" }, h.title), el("div", { class: "user" }, h.username || "no username")),
        el("button", {
          class: "primary",
          onclick: async () => {
            const r = await send<{ ok: boolean; why?: string }>({ type: "fill", id: h.id, tabId: tab!.id! });
            if (!r.ok) { wrap.append(el("p", { class: "err" }, r.why ?? "Kolo wouldn't fill that here.")); return; }
            window.close();
          },
        }, "Fill"),
      )));
    }
    wrap.append(list);
  } else if (tab?.url?.startsWith("http")) {
    const host = new URL(tab.url).hostname.replace(/^www\./, "");
    wrap.append(el("p", { class: "muted" }, `Nothing saved for ${host} yet. Sign in as usual and Kolo will offer to save it.`));
  } else {
    wrap.append(el("p", { class: "muted" }, "Open a website to fill a login."));
  }

  wrap.append(await passkeySwitch());

  // The generator, for the moment you are making a new account.
  const out = el("div", { class: "gen" }, "");
  const make = async () => { out.textContent = (await send<{ password: string }>({ type: "generate" })).password; };
  wrap.append(
    el("div", { class: "row" },
      el("button", { class: "wide", onclick: () => void make() }, "New password"),
      el("button", { onclick: () => { if (out.textContent) void navigator.clipboard.writeText(out.textContent); } }, "Copy"),
    ),
    out,
  );
  return wrap;
}

/**
 * Turning this on makes Kolo answer every WebAuthn request in this browser — Chrome's own
 * passkeys and any plugged-in security key included. That is how the API works; it is not
 * something Kolo can narrow. So it is off until asked, and says so plainly.
 */
async function passkeySwitch() {
  const state = await send<State>({ type: "state" });
  const row = el("div", { class: "card", style: "padding:10px" });
  const label = el("div", { class: "muted" },
    state.passkeys
      ? "Kolo is answering passkey requests in this browser."
      : "Let Kolo hold passkeys for sites. While on, it answers every passkey request here, including Chrome's own and any security key.");
  const button = el("button", { class: state.passkeys ? "wide" : "primary wide" }, state.passkeys ? "Stop handling passkeys" : "Handle passkeys") as HTMLButtonElement;
  button.onclick = async () => {
    button.disabled = true;
    const r = await send<{ on: boolean; error?: string }>({ type: "passkeys", on: !state.passkeys });
    if (r.error) row.append(el("p", { class: "err" }, r.error));
    void render();
  };
  row.append(el("div", { class: "title", style: "font-size:13px;font-weight:500;margin-bottom:4px" }, "Passkeys"), label, el("div", { style: "height:8px" }), button);
  return row;
}

function footer(state: State) {
  const f = el("div", { class: "foot" },
    el("span", { class: "muted" }, state.syncedAt ? `Synced ${new Date(state.syncedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Not synced yet"),
    el("span", { class: "spacer", style: "flex:1" }),
    el("button", { class: "link", onclick: async () => { await send({ type: "sync", interactive: true }); void render(); } }, "Sync"),
    el("button", { class: "link", onclick: () => { app.replaceChildren(header(state), settings(state)); } }, "Settings"),
  );
  return f;
}

function settings(state: State, note?: string) {
  const id = el("input", { value: state.clientId, placeholder: "Google client ID" }) as HTMLInputElement;
  const mins = el("input", { type: "number", min: "0", max: "240", value: "15" }) as HTMLInputElement;
  void api.storage.local.get("lockMinutes").then(g => { if (typeof g.lockMinutes === "number") mins.value = String(g.lockMinutes); });
  return el("div", { class: "stack" },
    note ? el("p", { class: "muted" }, note) : el("p", { class: "muted" }, "This browser keeps its own encrypted copy of the vault and syncs it through your Drive."),
    el("label", { class: "muted" }, "Google client ID"), id,
    el("label", { class: "muted" }, "Lock after (minutes, 0 = never)"), mins,
    el("button", {
      class: "primary wide",
      onclick: async () => {
        await api.storage.local.set({ clientId: id.value.trim(), lockMinutes: Number(mins.value) || 0 });
        void render();
      },
    }, "Save"),
    state.signedIn ? el("button", { class: "link", onclick: async () => { await send({ type: "signOut" }); void render(); } }, `Disconnect ${state.account}`) : "",
  );
}

void render();
