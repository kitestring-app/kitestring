// Pure rules, kept apart from the Chrome APIs so they can be tested on their own.

/** Kitestring's own addresses stay reachable even if someone blocks a parent domain. */
export const OWN_HOSTS = ["kitestring.custom-pomodoro.workers.dev", "kitestring-app.github.io", "localhost", "127.0.0.1"];
/** An end time for a stopwatch, which has none. */
export const OPEN_ENDED = "open";

/** "https://www.YouTube.com/feed" -> "youtube.com". Null when it is not a website address. */
export function siteFrom(input) {
  const text = String(input ?? "").trim();
  if (!text || /\s/.test(text)) return null;
  let url;
  try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/\.$/, "").replace(/^www\.(?=.+\.)/, "");
  if (!/^([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z][a-z\d-]*[a-z\d]$/.test(host) || OWN_HOSTS.includes(host)) return null;
  return host;
}

/** Chrome's match pattern for a site and everything under it. */
export const originOf = site => `*://*.${site}/*`;

/** The blocked site this address belongs to, if any. */
export function matchSite(address, sites) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || OWN_HOSTS.includes(url.hostname)) return null;
  return sites.find(site => url.hostname === site || url.hostname.endsWith(`.${site}`)) ?? null;
}

const running = (until, now) => until === OPEN_ENDED || (typeof until === "number" && until > now);

/** When focus ends, from every Kitestring that is open: a time, OPEN_ENDED, or null when none is in focus. */
export function focusUntil(sources, now) {
  const live = sources.filter(until => running(until, now));
  return live.length === 0 ? null : live.includes(OPEN_ENDED) ? OPEN_ENDED : Math.max(...live);
}

/** The Mac app's answer from GET /api/timer. Null when it is not in a running focus block. */
export function untilFromApp(body, now) {
  const t = body?.ok === true ? body.timer : null;
  if (t?.status !== "running" || t.segment !== "focus") return null;
  return t.remaining === null ? OPEN_ENDED : Number.isFinite(t.remaining) ? now + t.remaining * 1000 : null;
}

/** The web app's data-focus-until attribute. */
export function untilFromPage(value) {
  if (value === OPEN_ENDED) return OPEN_ENDED;
  return typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : null;
}

/** One redirect rule for page visits only, so a video embedded in Kitestring keeps playing. */
export function blockRule(sites, blockedPage) {
  return {
    id: 1,
    action: { type: "redirect", redirect: { regexSubstitution: `${blockedPage}#\\0` } },
    condition: { regexFilter: "^https?://.*", requestDomains: sites, excludedRequestDomains: OWN_HOSTS, resourceTypes: ["main_frame"] },
  };
}
