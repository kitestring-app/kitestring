// Slack status and paused notifications during focus, with a token from an app the person makes in their own workspace.
// A status or a snooze they set themselves is never touched, and ours always carries an end time, so a crash cannot leave one behind.
const API = 'https://slack.com/api/';
const SCOPES = ['users.profile:read', 'users.profile:write', 'dnd:read', 'dnd:write'];
const EMOJI = ':dart:';
const OPEN_ENDED = 4 * 60 * 60_000; // A stopwatch has no end; Slack still gets one.
const TOKEN_GONE = ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'];

const validToken = value => typeof value === 'string' && /^xoxp-[\w-]{10,500}$/.test(value);
function explain(error) {
  if (TOKEN_GONE.includes(error.slack)) return 'Slack no longer accepts this token. Remove it and connect again.';
  if (error.slack === 'missing_scope') return 'The Slack token is missing a permission. Make the app again from the link here.';
  if (error.slack === 'ratelimited') return 'Slack asked Kitestring to slow down. The next block tries again.';
  return error.slack ? `Slack answered: ${error.slack}.` : 'Could not reach Slack.';
}

/** A snooze that now ends at another time was changed by the person, so it is theirs. Slack's clock may differ a little from ours. */
const oursStill = (dnd, end) => dnd.snooze_enabled === true && end !== null && Math.abs(dnd.snooze_endtime - end) <= 30;

/** The same goes for a status whose words, emoji or end time differ from what we set. */
const sameStatus = (profile, set) => !!set && Object.keys(set).every(key => profile[key] === set[key]);

async function call(send, token, method, body) {
  let response, data;
  try {
    response = await send(API + method, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    data = response.status === 429 ? { ok: false, error: 'ratelimited' } : await response.json();
  } catch { throw new Error('unreachable'); }
  if (data?.ok !== true) throw Object.assign(new Error('refused'), { slack: /^\w{1,60}$/.test(data?.error) ? data.error : 'unknown_error' });
  return { data, scopes: response.headers.get('x-oauth-scopes') };
}

/** Checks a pasted token. Resolves to the workspace name. */
async function checkToken(token, send = globalThis.fetch) {
  if (!validToken(token)) return { ok: false, message: 'Paste the User OAuth Token. It starts with xoxp-.' };
  try {
    const { data, scopes } = await call(send, token, 'auth.test');
    if (scopes !== null && !SCOPES.every(scope => scopes.split(/[\s,]+/).includes(scope))) return { ok: false, message: explain({ slack: 'missing_scope' }) };
    return { ok: true, team: typeof data.team === 'string' && data.team ? data.team.slice(0, 100) : 'Slack' };
  } catch (error) { return { ok: false, message: explain(error) }; }
}

function createSlack({ settings, token, status, fetch: send = globalThis.fetch, now = Date.now }) {
  let mine = null; // { status, snooze } while either is up: the exact profile fields we set, and when our snooze ends, in seconds.
  let fresh = true; // Nothing raised since launch, so a status that looks like ours is from before a crash.
  let wanted = null, applied = null, running = false, busy = Promise.resolve();
  const say = (ok, message) => status({ ok, at: now(), message });

  async function raise({ until, text, wantsStatus, wantsSnooze }) {
    const key = token();
    if (!key) return;
    const api = (method, body) => call(send, key, method, body), end = until ?? now() + OPEN_ENDED, kept = [];
    const next = { status: mine?.status ?? null, snooze: mine?.snooze ?? null };
    if (wantsStatus) {
      const { profile = {} } = (await api('users.profile.get')).data;
      const ours = sameStatus(profile, next.status) || (fresh && profile.status_text === text && profile.status_emoji === EMOJI);
      fresh = false;
      if ((profile.status_text || profile.status_emoji) && !ours) { kept.push('status'); next.status = null; }
      else {
        next.status = { status_text: text, status_emoji: EMOJI, status_expiration: Math.ceil(end / 1000) };
        mine = { ...next }; // Before the call: one that times out may still have worked.
        await api('users.profile.set', { profile: next.status });
      }
    }
    if (wantsSnooze) {
      const dnd = (await api('dnd.info')).data;
      if (dnd.snooze_enabled && !oursStill(dnd, next.snooze)) { kept.push('snooze'); next.snooze = null; }
      else {
        const minutes = Math.max(1, Math.ceil((end - now()) / 60_000));
        next.snooze = Math.round(now() / 1000) + minutes * 60;
        mine = { ...next };
        const set = (await api('dnd.setSnooze', { num_minutes: String(minutes) })).data;
        if (Number.isFinite(set.snooze_endtime)) next.snooze = set.snooze_endtime;
      }
    }
    mine = next;
    say(true, kept.length === 2 ? 'Your own status and snooze were left alone.' : kept[0] === 'status' ? 'Your own status was left alone.' : kept[0] === 'snooze' ? 'Your own snooze was left alone.' : 'Slack knows you are focusing.');
  }
  /** Each part is forgotten only once it is down or turns out to be the person's now, so a failure here is picked up by the next change. */
  async function lower() {
    const key = token();
    if (!key) mine = null;
    if (!mine) return;
    const api = (method, body) => call(send, key, method, body);
    let failed = null;
    if (mine.snooze !== null) try {
      if (oursStill((await api('dnd.info')).data, mine.snooze)) await api('dnd.endSnooze', {}).catch(error => { if (error.slack !== 'snooze_end_failed') throw error; }); // Already over.
      mine.snooze = null;
    } catch (error) { failed = error; }
    if (mine.status) try {
      const { profile = {} } = (await api('users.profile.get')).data;
      if (sameStatus(profile, mine.status)) await api('users.profile.set', { profile: { status_text: '', status_emoji: '', status_expiration: 0 } });
      mine.status = null;
    } catch (error) { failed ??= error; }
    if (failed) throw failed;
    mine = null;
    say(true, 'Cleared.');
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  async function settle() {
    running = true; // Goes false in the same step as the last look at `wanted`.
    while (!same(wanted, applied)) {
      const next = wanted;
      try {
        // Something switched off mid-block comes down before the rest goes up again.
        if (!next || (mine && ((mine.status && !next.wantsStatus) || (mine.snooze !== null && !next.wantsSnooze)))) await lower();
        if (next) await raise(next);
      } catch (error) { say(false, explain(error)); }
      applied = next; // One try per change. What is up ends by itself.
    }
    running = false;
  }
  function want(value) {
    wanted = value;
    if (!running) busy = settle();
    return busy;
  }
  return {
    report(report) {
      const { slack, slackStatus, slackDnd, slackText } = settings();
      const focusing = slack && (slackStatus || slackDnd) && report.segment === 'focus' && report.state === 'running';
      return want(focusing ? { segId: report.segId, until: report.endsAt, text: slackText, wantsStatus: slackStatus, wantsSnooze: slackDnd } : null);
    },
    stop() { if (mine) applied = undefined; return want(null); }, // Asks again even if the last try to clear failed.
  };
}
module.exports = { API, SCOPES, validToken, checkToken, createSlack };
