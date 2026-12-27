import { originOf, siteFrom } from "./core.js";

const $ = id => document.getElementById(id);
let sites = [], current = null;

function say(text) { $("message").textContent = text; $("message").hidden = !text; }

function button(label, spoken, onClick) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = label; b.setAttribute("aria-label", spoken);
  b.addEventListener("click", onClick);
  return b;
}

async function showStatus() {
  const status = await chrome.runtime.sendMessage({ type: "status" }).catch(() => null);
  const count = status?.blocking.length ?? 0;
  $("status").textContent = !status?.connected ? "Kitestring isn’t open. Open the Mac app, or open or reload the web app."
    : !status.active ? "No focus block is running. Your sites are open."
    : count ? `Focus is running. ${count === 1 ? "1 site is" : `${count} sites are`} blocked.` : "Focus is running. No sites are blocked.";
}

async function render() {
  ({ sites } = await chrome.storage.local.get({ sites: [] }));
  const allowed = await Promise.all(sites.map(site => chrome.permissions.contains({ origins: [originOf(site)] })));
  $("sites").replaceChildren(...sites.map((site, i) => {
    const row = document.createElement("li"), name = document.createElement("span");
    name.textContent = site;
    row.append(name);
    if (!allowed[i]) row.append(button("Allow", `Allow blocking ${site}`, () => void add(site)));
    row.append(button("Remove", `Remove ${site}`, () => void remove(site)));
    return row;
  }));
  $("sites").hidden = sites.length === 0;
  $("empty").hidden = sites.length > 0;
  $("current").hidden = !current || sites.includes(current);
  $("current").textContent = `Block ${current}`;
  await showStatus();
}

async function add(site) {
  say("");
  // Save first and ask in the same click: Chrome may close this window while its prompt is up.
  // A site that was not allowed stays in the list with an Allow button.
  if (!sites.includes(site)) { sites = [...sites, site]; void chrome.storage.local.set({ sites }); }
  const allowed = await chrome.permissions.request({ origins: [originOf(site)] }).catch(() => false);
  if (!allowed) say(`Chrome needs your OK before ${site} can be blocked.`);
  await render();
}

async function remove(site) {
  say("");
  await chrome.storage.local.set({ sites: sites.filter(s => s !== site) });
  await chrome.permissions.remove({ origins: [originOf(site)] }).catch(() => undefined);
  await render();
  $("site").focus();
}

$("add").addEventListener("submit", event => {
  event.preventDefault();
  const site = siteFrom($("site").value);
  if (!site) return say("Enter a website address, like example.com.");
  $("site").value = "";
  void add(site);
});
$("current").addEventListener("click", () => void add(current));

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
current = siteFrom(tab?.url ?? "");
await render();
