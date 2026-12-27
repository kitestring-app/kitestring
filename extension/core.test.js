import { expect, it } from "vitest";
import { blockRule, focusUntil, matchSite, siteFrom, untilFromApp, untilFromPage } from "./core.js";
import { readFileSync } from "node:fs";

it.each([
  ["youtube.com", "youtube.com"], [" https://www.YouTube.com/feed?x=1 ", "youtube.com"], ["news.ycombinator.com", "news.ycombinator.com"],
  ["http://reddit.com:80/r/all", "reddit.com"], ["example.com.", "example.com"], ["www.gov.uk", "gov.uk"], ["bücher.de", "xn--bcher-kva.de"],
  ["", null], ["youtube", null], ["two words.com", null], ["chrome://extensions", null], ["javascript:alert(1)", null], ["192.168.0.1", null],
  ["localhost:4747", null], ["https://kitestring-app.github.io/kitestring/", null],
])("reads a site from %j", (input, site) => expect(siteFrom(input)).toBe(site));

it("matches a site and its subdomains, never lookalikes or Kitestring itself", () => {
  const sites = ["youtube.com", "github.io"];
  expect(matchSite("https://m.youtube.com/watch", sites)).toBe("youtube.com");
  expect(matchSite("https://notyoutube.com/", sites)).toBeNull();
  expect(matchSite("https://youtube.com.example.org/", sites)).toBeNull();
  expect(matchSite("https://kitestring-app.github.io/kitestring/", sites)).toBeNull();
  expect(matchSite("chrome://youtube.com/", sites)).toBeNull();
  expect(matchSite(undefined, sites)).toBeNull();
});

it("follows whichever open Kitestring focuses longest and ignores finished blocks", () => {
  expect(focusUntil([], 100)).toBeNull();
  expect(focusUntil([null, 100, 50], 100)).toBeNull();
  expect(focusUntil([null, 200, 300], 100)).toBe(300);
  expect(focusUntil([300, "open"], 100)).toBe("open");
});

it("reads only a running focus block from the Mac app", () => {
  const app = (patch, ok = true) => untilFromApp({ ok, timer: { status: "running", segment: "focus", remaining: 60, ...patch } }, 1000);
  expect(app({})).toBe(61_000);
  expect(app({ remaining: null })).toBe("open");
  for (const patch of [{ status: "paused" }, { status: "idle" }, { segment: "short" }, { remaining: "60" }]) expect(app(patch)).toBeNull();
  expect(app({}, false)).toBeNull();
  expect(untilFromApp(null, 0)).toBeNull();
});

it("reads the page attribute strictly", () => {
  expect(untilFromPage("68000")).toBe(68_000);
  expect(untilFromPage("open")).toBe("open");
  for (const value of [null, "", "-1", "1e9", "soon", 5]) expect(untilFromPage(value)).toBeNull();
});

it("redirects page visits only, so embedded players keep working", () => {
  const { condition, action } = blockRule(["youtube.com"], "chrome-extension://id/blocked.html");
  expect(condition.resourceTypes).toEqual(["main_frame"]);
  expect(condition.requestDomains).toEqual(["youtube.com"]);
  expect(action.redirect.regexSubstitution).toBe("chrome-extension://id/blocked.html#\\0");
});

it("asks for no permission beyond the reviewed list", () => {
  const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
  expect(manifest.permissions).toEqual(["activeTab", "alarms", "declarativeNetRequestWithHostAccess", "storage"]);
  expect(manifest.host_permissions).toEqual(["http://127.0.0.1:4748/*"]);
});
