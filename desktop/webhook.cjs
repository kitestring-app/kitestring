// Posts finished blocks to an address the person chose. Off until they paste one and turn it on.
const RETRIES = [5_000, 30_000, 120_000];
const MAX_WAITING = 20;
const SEGMENTS = { focus: 'focus', short: 'short-break', long: 'long-break' };

const isPrivate = host => host === 'localhost' || host === '[::1]' || host.endsWith('.local') ||
  /^(127|10)\.\d+\.\d+\.\d+$/.test(host) || /^192\.168\.\d+\.\d+$/.test(host) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
/** The address, tidied, or null. Plain http is only for a machine of your own, such as Home Assistant. */
function webhookUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && isPrivate(url.hostname)))) return null;
  url.hash = '';
  return url.href;
}

const iso = at => new Date(at).toISOString();
const minutes = ms => Math.round(ms / 6_000) / 10;
function payload(event, names) {
  const ended = event.type === 'finished' || event.type === 'stopped';
  return {
    app: 'kitestring', version: 1, event: `${event.segment === 'focus' ? 'focus' : 'break'}.${event.type}`, id: event.segId, at: iso(event.at),
    segment: SEGMENTS[event.segment], plannedMinutes: event.totalMs === null ? null : minutes(event.totalMs),
    ...(ended ? { minutes: minutes(event.ms), startedAt: event.stretches.length ? iso(event.stretches[0].start) : null, endedAt: iso(event.at) } : {}),
    ...(names ? { task: event.tasks?.join(', ') || event.task, action: event.action } : {}),
  };
}

function createWebhook({ settings, url, status, fetch: send = globalThis.fetch, timer = setTimeout, now = Date.now }) {
  let generation = 0, waiting = 0;
  async function post(address, body) {
    try {
      const response = await send(address, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Kitestring' }, body: JSON.stringify(body) });
      void response.body?.cancel?.().catch(() => {});
      return response.ok ? { ok: true } : { ok: false, retry: response.status >= 500 || response.status === 429, message: `The address answered with error ${response.status}.` };
    } catch { return { ok: false, retry: true, message: 'Could not reach the address.' }; }
  }
  async function deliver(body, attempt, mine) {
    const address = url();
    if (mine !== generation || !settings().webhook || !address) { waiting--; return; }
    const result = await post(address, body);
    if (mine !== generation) { waiting--; return; }
    const again = !result.ok && result.retry && attempt < RETRIES.length;
    status({ ok: result.ok, at: now(), message: result.ok ? 'Sent.' : again ? `${result.message} Trying again soon.` : result.message });
    if (again) timer(() => void deliver(body, attempt + 1, mine), RETRIES[attempt])?.unref?.(); else waiting--;
  }
  return {
    events(events) {
      const { webhook, webhookAll, webhookNames } = settings();
      if (!webhook || !url()) return;
      for (const event of events) {
        if (!webhookAll && event.type !== 'finished') continue;
        if (waiting >= MAX_WAITING) return;
        waiting++;
        void deliver(payload(event, webhookNames), 0, generation);
      }
    },
    /** A made-up block, sent once, even while the switch is still off. */
    async test() {
      const address = url();
      if (!address) return { ok: false, message: 'Add an address first.' };
      const at = now(), start = at - 25 * 60_000;
      const { retry: _retry, ...result } = await post(address, { ...payload({ type: 'finished', at, segId: 'test', segment: 'focus', totalMs: 25 * 60_000, ms: 25 * 60_000,
        stretches: [{ start, end: at }], tasks: ['Example task'], task: null, action: 'Example action' }, settings().webhookNames), test: true });
      status({ ok: result.ok, at, message: result.ok ? 'Test sent.' : result.message });
      return result;
    },
    /** The address changed or was removed: anything still waiting belonged to the old one. */
    forget() { generation++; },
  };
}
module.exports = { webhookUrl, payload, createWebhook };
