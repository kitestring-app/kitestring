import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The real service worker against an in-memory Chrome.
const event = () => { const fns = []; return { addListener: fn => fns.push(fn), fire: (...args) => fns.map(fn => fn(...args)) }; };
const YT = "*://*.youtube.com/*";
let chrome, app, rules, granted, openTabs, moved;

function area(changed) {
  const data = {};
  return {
    data,
    get: async defaults => structuredClone({ ...defaults, ...Object.fromEntries(Object.entries(data).filter(([key]) => key in defaults)) }),
    set: async patch => { Object.assign(data, structuredClone(patch)); changed.fire(Object.fromEntries(Object.keys(patch).map(key => [key, {}]))); },
    onChanged: changed,
  };
}

async function boot({ sites = ["youtube.com"] } = {}) {
  const alarms = new Map();
  rules = []; granted = new Set([YT]); openTabs = []; moved = []; app = null;
  chrome = {
    runtime: { id: "me", getURL: path => `chrome-extension://me/${path}`, onMessage: event(), onStartup: event(), onInstalled: event() },
    storage: { local: area(event()), session: area(event()) },
    permissions: { contains: async ({ origins }) => origins.every(o => granted.has(o)), onAdded: event(), onRemoved: event() },
    declarativeNetRequest: { updateSessionRules: async ({ addRules }) => { rules = addRules; } },
    tabs: {
      query: async () => structuredClone(openTabs),
      get: async id => {
        const tab = openTabs.find(tab => tab.id === id);
        if (!tab) throw new Error("Tab closed");
        return structuredClone(tab);
      },
      update: async (id, { url }) => {
        moved.push([id, url]);
        const tab = openTabs.find(tab => tab.id === id);
        if (tab) tab.url = url;
      },
      onRemoved: event(), onActivated: event(), onUpdated: event(),
    },
    alarms: { create: async (name, info) => { alarms.set(name, info); }, clear: async name => alarms.delete(name), get: async name => alarms.get(name), onAlarm: event(), all: alarms },
  };
  chrome.storage.local.data.sites = sites;
  vi.stubGlobal("chrome", chrome);
  vi.stubGlobal("fetch", vi.fn(async () => { if (!app) throw new TypeError("refused"); return Response.json({ ok: true, timer: app }); }));
  vi.resetModules();
  await import("./background.js");
}

const status = () => new Promise(resolve => chrome.runtime.onMessage.fire({ type: "status" }, { id: "me", url: chrome.runtime.getURL("popup.html") }, resolve));
const page = (tabId, message) => chrome.runtime.onMessage.fire({ type: "page", ...message }, { id: "me", tab: { id: tabId } }, () => {});
const later = () => { vi.setSystemTime(Date.now() + 5000); };
const focus = { status: "running", segment: "focus", remaining: 600 };

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("blocks while the Mac app is in focus and opens again on pause, break and quit", async () => {
  await boot();
  for (const open of [{ ...focus, status: "paused" }, { ...focus, segment: "short" }, null]) {
    app = focus; later();
    expect(await status()).toEqual({ active: true, connected: true, blocking: ["youtube.com"] });
    expect(rules[0].condition.requestDomains).toEqual(["youtube.com"]);
    app = open; later();
    expect((await status()).active).toBe(false);
    expect(rules).toEqual([]);
  }
});

it("sets an alarm for the end of the block, so sites open on time while the worker sleeps", async () => {
  await boot(); app = focus;
  await status();
  expect(chrome.alarms.all.get("end")).toEqual({ when: 1_600_000 });
  app = null; vi.setSystemTime(1_600_000);
  chrome.alarms.onAlarm.fire({ name: "end" });
  await status();
  expect(rules).toEqual([]);
  expect(chrome.alarms.all.has("end")).toBe(false);
});

it("follows a web app tab until that tab closes, without losing another one", async () => {
  await boot();
  page(1, { until: "1600000" }); page(2, { until: "1600000" });
  expect((await status()).blocking).toEqual(["youtube.com"]);
  chrome.tabs.onRemoved.fire(1);
  expect((await status()).active).toBe(true);
  page(2, { gone: true });
  expect(await status()).toEqual({ active: false, connected: false, blocking: [] });
});

it("covers tabs already on a blocked site once per block", async () => {
  await boot(); app = focus;
  openTabs = [{ id: 7, url: "https://www.youtube.com/watch?v=1" }];
  await status(); later(); await status();
  expect(moved).toEqual([[7, "chrome-extension://me/blocked.html#https://www.youtube.com/watch?v=1"]]);
});

it("covers a page that Back brings out of memory", async () => {
  await boot(); app = focus;
  await status();
  openTabs = [{ id: 9, url: "https://youtube.com/" }];
  await Promise.all(chrome.tabs.onUpdated.fire(9, { status: "loading", url: "https://youtube.com/" }));
  expect(moved).toEqual([[9, "chrome-extension://me/blocked.html#https://youtube.com/"]]);
});

it("skips a site Chrome has not allowed yet, and blocks it once it has", async () => {
  await boot({ sites: ["youtube.com", "reddit.com"] }); app = focus;
  expect((await status()).blocking).toEqual(["youtube.com"]);
  granted.add("*://*.reddit.com/*");
  chrome.permissions.onAdded.fire();
  expect((await status()).blocking).toEqual(["youtube.com", "reddit.com"]);
});

it("never contacts the app on its own while the list is empty", async () => {
  await boot({ sites: [] }); app = focus;
  chrome.runtime.onStartup.fire(); chrome.tabs.onActivated.fire(); await Promise.all(chrome.tabs.onUpdated.fire(1, { status: "loading" }));
  page(1, { until: null });
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(fetch).not.toHaveBeenCalled();
  expect(chrome.alarms.all.size).toBe(0);
});

it("ignores messages from other extensions", async () => {
  await boot();
  chrome.runtime.onMessage.fire({ type: "page", until: "1600000" }, { id: "other", tab: { id: 1 } }, () => {});
  expect((await status()).active).toBe(false);
});

it("rechecks a selected site visited 200 ms after a paused poll, without covering it twice", async () => {
  await boot(); app = { ...focus, status: "paused" };
  await status();
  vi.setSystemTime(Date.now() + 200);
  app = focus;
  const url = "https://m.youtube.com/watch";
  openTabs = [{ id: 7, url }];
  await Promise.all(chrome.tabs.onUpdated.fire(7, { status: "loading", url }, openTabs[0]));
  expect(rules[0]?.condition.requestDomains).toEqual(["youtube.com"]);
  expect(moved).toEqual([[7, `chrome-extension://me/blocked.html#${url}`]]);
});

it("rechecks a reload even if the address did not change, retaining the throttle for unrelated loads", async () => {
  await boot(); await status(); app = focus;
  await Promise.all(chrome.tabs.onUpdated.fire(6, { status: "loading" }, { id: 6 }));
  expect(fetch).toHaveBeenCalledTimes(1);
  openTabs = [{ id: 7, url: "https://youtube.com" }];
  await Promise.all(chrome.tabs.onUpdated.fire(7, { status: "loading" }, openTabs[0]));
  expect(rules).toHaveLength(1);
});

it.each([
  { id: 9, url: "https://other.example/" },
  { id: 9, url: "https://youtube.com/", pendingUrl: "https://other.example/" },
  { id: 9 }, // no longer visible to the extension
])("leaves a tab alone if it moved on during refresh: %j", async tab => {
  await boot(); app = focus;
  await status(); later();
  openTabs = [{ id: 9, url: "https://youtube.com/" }];
  const pending = Promise.all(chrome.tabs.onUpdated.fire(9, { status: "loading", url: openTabs[0].url }));
  openTabs[0] = tab;
  await pending;
  expect(moved).toEqual([]);
});

it("drops an open-ended web timer on tab discard without relying on pagehide", async () => {
  await boot();
  page(8, { until: "open" });
  expect((await status()).active).toBe(true);
  await Promise.all(chrome.tabs.onUpdated.fire(8, { discarded: true }));
  expect((await status()).active).toBe(false);
  expect(rules).toEqual([]);
});

it("never follows a redirect or sends credentials on a local timer request", async () => {
  await boot();
  await status();
  expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:4748/api/timer", expect.objectContaining({
    redirect: "error", credentials: "omit",
  }));
});

it("does not poll a local service after the last site is removed, even on a stale alarm", async () => {
  await boot(); app = focus;
  await status(); later(); fetch.mockClear();
  await chrome.storage.local.set({ sites: [] });
  chrome.alarms.onAlarm.fire({ name: "poll" });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(rules).toEqual([]);
  expect(chrome.alarms.all.size).toBe(0);
  expect(fetch).not.toHaveBeenCalled();
});

it("a public blocked-page link cannot trigger local polling with an empty list", async () => {
  await boot({ sites: [] });
  const result = await new Promise(resolve => chrome.runtime.onMessage.fire(
    { type: "status" }, { id: "me", url: chrome.runtime.getURL("blocked.html#https://example.com") }, resolve));
  expect(result.blocking).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
  await status();
  expect(fetch).toHaveBeenCalledTimes(1);
});
