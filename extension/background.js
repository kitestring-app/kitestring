import { blockRule, focusUntil, matchSite, originOf, untilFromApp, untilFromPage } from "./core.js";

// Kitestring decides; this only listens. The Mac app answers on loopback, and a web app tab reports through page.js.
const APP = "http://127.0.0.1:4748/api/timer";
const BLOCKED_PAGE = chrome.runtime.getURL("blocked.html");
const POLL_GAP = 2000;

/** The session store lasts until Chrome quits, so nothing stays blocked after a restart without a fresh answer. */
const readSession = () => chrome.storage.session.get({ app: null, appSeen: false, tabs: {}, blocking: [] });
const readSites = async () => (await chrome.storage.local.get({ sites: [] })).sites;

/** Only sites the person allowed in Chrome's own prompt can be blocked. */
async function allowedSites(sites) {
  const allowed = await Promise.all(sites.map(site => chrome.permissions.contains({ origins: [originOf(site)] })));
  return sites.filter((_, i) => allowed[i]);
}

// One change at a time: two overlapping reads would undo each other.
let queue = Promise.resolve();
function inTurn(work) {
  const result = queue.then(work);
  queue = result.catch(error => console.warn("Site Blocker:", error));
  return result;
}

async function cover(tabId, address) {
  // The timer request or a batch of open tabs may take seconds. Never act on an old URL.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.url !== address || (tab.pendingUrl && tab.pendingUrl !== address)) return;
  await chrome.tabs.update(tabId, { url: `${BLOCKED_PAGE}#${address}` }).catch(() => undefined);
}

async function apply() {
  const [session, sites] = await Promise.all([readSession(), readSites()]);
  const until = focusUntil([session.app, ...Object.values(session.tabs)], Date.now());
  const blocking = until === null ? [] : await allowedSites(sites);

  if (blocking.join() !== session.blocking.join()) {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [1], addRules: blocking.length ? [blockRule(blocking, BLOCKED_PAGE)] : [] });
    await chrome.storage.session.set({ blocking });
    // The rule catches new visits. Cover what is already open once, when the block starts or a site is added.
    const added = blocking.filter(site => !session.blocking.includes(site));
    if (added.length) {
      for (const tab of await chrome.tabs.query({ url: added.map(originOf) })) {
        if (tab.id !== undefined && matchSite(tab.url, added)) await cover(tab.id, tab.url);
      }
    }
  }

  if (sites.length && typeof until === "number") await chrome.alarms.create("end", { when: until });
  else await chrome.alarms.clear("end");
  // With no sites chosen there is nothing to ask Kitestring about.
  if (!sites.length) await chrome.alarms.clear("poll");
  else if (!await chrome.alarms.get("poll")) await chrome.alarms.create("poll", { periodInMinutes: 0.5 });
  return { active: until !== null, connected: session.appSeen || Object.keys(session.tabs).length > 0, blocking };
}

async function askApp() {
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer;
    try {
      answer = await fetch(APP, { cache: "no-store", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3000) });
    } catch { return { app: null, appSeen: false }; }
    if (answer.ok) return { app: untilFromApp(await answer.json().catch(() => null), Date.now()), appSeen: true };
  }
  return { app: null, appSeen: true }; // It is there, but still starting up.
}

let lastPoll = 0;
/** Ask the Mac app, then bring the rule in line. */
const refresh = ({ address, popup = false, onlyIfUsed = false } = {}) => inTurn(async () => {
  const sites = await readSites();
  if (!sites.length && onlyIfUsed) return;
  // A selected site may be the first visit after Resume. Don't reuse the previous paused answer.
  if ((sites.length || popup) && (Date.now() - lastPoll >= POLL_GAP || matchSite(address, sites))) {
    await chrome.storage.session.set(await askApp());
    lastPoll = Date.now();
  }
  return apply();
});

const refreshIfUsed = () => refresh({ onlyIfUsed: true });

/** `until` is undefined when the tab no longer shows Kitestring. */
const setTab = (tabId, until) => inTurn(async () => {
  const { tabs } = await readSession();
  if (until === undefined && !(tabId in tabs)) return;
  if (until === undefined) delete tabs[tabId]; else tabs[tabId] = until;
  await chrome.storage.session.set({ tabs });
  await apply();
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "page" && sender.tab?.id !== undefined) {
    void setTab(sender.tab.id, message.gone ? undefined : untilFromPage(message.until));
  } else if (message?.type === "status") {
    refresh({ popup: sender.url === chrome.runtime.getURL("popup.html") }).then(respond, () => respond(null));
    return true;
  }
});

chrome.tabs.onRemoved.addListener(tabId => void setTab(tabId, undefined));
chrome.tabs.onActivated.addListener(() => void refreshIfUsed());
chrome.tabs.onUpdated.addListener(async (tabId, change, tab) => {
  // Discarded documents can disappear without a pagehide event, including a running stopwatch.
  if (change.discarded) return setTab(tabId, undefined);
  if (change.status !== "loading") return;
  const status = await refresh({ onlyIfUsed: true, address: change.url ?? tab?.url });
  // Back and Forward can bring a page out of memory without a request for the rule to catch.
  // Chrome shows the address only for sites the person allowed.
  if (status && change.url && matchSite(change.url, status.blocking)) await cover(tabId, change.url);
});
chrome.alarms.onAlarm.addListener(() => void refresh());
chrome.permissions.onAdded.addListener(() => void refresh());
chrome.permissions.onRemoved.addListener(() => void refresh());
chrome.storage.local.onChanged.addListener(changes => { if (changes.sites) void refresh(); });
chrome.runtime.onStartup.addListener(() => void refreshIfUsed());
chrome.runtime.onInstalled.addListener(() => void refreshIfUsed());
