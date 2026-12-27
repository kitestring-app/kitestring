const { test } = require('node:test');
const assert = require('node:assert/strict');
const { API, SCOPES, checkToken, createSlack } = require('../slack.cjs');

const MIN = 60_000, T = 1_800_000_000_000, TOKEN = `xoxp-${'1'.repeat(20)}`;
/** A tiny Slack: one profile and one snooze. */
function slack({ profile = { status_text: '', status_emoji: '' }, snooze = false, scopes = SCOPES.join(','), fail = {} } = {}) {
  const s = { profile, snooze, calls: [], fail };
  s.fetch = async (url, init) => {
    const method = url.slice(API.length), body = init.body && JSON.parse(init.body);
    assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(url.includes('xoxp'), false);
    s.calls.push(method);
    const answer = data => Response.json(data, { headers: { 'x-oauth-scopes': scopes } });
    if (s.fail[method] === 'down') throw new Error('down');
    if (s.fail[method]) return answer({ ok: false, error: s.fail[method] });
    if (method === 'users.profile.get') return answer({ ok: true, profile: s.profile });
    if (method === 'users.profile.set') s.profile = body.profile;
    if (method === 'dnd.info') return answer({ ok: true, snooze_enabled: s.snooze !== false, ...(s.snooze !== false && { snooze_endtime: T / 1000 + s.snooze * 60 }) });
    if (method === 'dnd.setSnooze') { s.snooze = Number(body.num_minutes); return answer({ ok: true, snooze_enabled: true, snooze_endtime: T / 1000 + s.snooze * 60 }); }
    if (method === 'dnd.endSnooze') s.snooze = false;
    return answer({ ok: true, team: 'Acme' });
  };
  return s;
}
function fixture(options, choices = {}) {
  const f = { slack: slack(options), choices: { slack: true, slackStatus: true, slackDnd: true, slackText: 'Focusing', ...choices }, token: TOKEN, said: [] };
  f.it = createSlack({ settings: () => f.choices, token: () => f.token, status: value => f.said.push(value), fetch: f.slack.fetch, now: () => T });
  f.focus = (patch = {}) => f.it.report({ segId: 'a', segment: 'focus', state: 'running', endsAt: T + 25 * MIN, ...patch });
  return f;
}

test('sets a status and a snooze that end with the block, and clears both when it stops', async () => {
  const f = fixture();
  await f.focus();
  assert.deepEqual(f.slack.profile, { status_text: 'Focusing', status_emoji: ':dart:', status_expiration: (T + 25 * MIN) / 1000 });
  assert.equal(f.slack.snooze, 25);
  const calls = f.slack.calls.length;
  await f.focus();
  assert.equal(f.slack.calls.length, calls, 'nothing changed, nothing sent');
  await f.focus({ state: 'paused', endsAt: null });
  assert.deepEqual([f.slack.profile.status_text, f.slack.snooze], ['', false]);
  await f.focus({ endsAt: null }); // Stopwatch: no end of its own, so Slack gets one.
  assert.deepEqual([f.slack.profile.status_expiration, f.slack.snooze], [T / 1000 + 4 * 3600, 240]);
  await f.it.stop();
  assert.equal(f.slack.profile.status_text, '');
});

test('never touches a status or snooze the person set', async () => {
  const f = fixture({ profile: { status_text: 'On holiday', status_emoji: ':palm_tree:' }, snooze: 600 });
  await f.focus(); await f.it.stop();
  assert.deepEqual([f.slack.profile.status_text, f.slack.snooze], ['On holiday', 600]);
  assert.match(f.said[0].message, /left alone/);
  const g = fixture();
  await g.focus();
  g.slack.profile = { status_text: 'In a call', status_emoji: ':phone:' }; // Changed by hand, mid-block.
  await g.it.stop();
  assert.equal(g.slack.profile.status_text, 'In a call');
  const e = fixture();
  await e.focus();
  e.slack.profile = { ...e.slack.profile, status_expiration: T / 1000 + 7200 }; // Same words, kept up for longer.
  for (const minutes of [30, 35]) await e.focus({ endsAt: T + minutes * MIN });
  await e.it.stop();
  assert.deepEqual([e.slack.profile.status_text, e.slack.profile.status_expiration], ['Focusing', T / 1000 + 7200]);
  const h = fixture();
  await h.focus();
  h.slack.snooze = 120; // Extended by hand, mid-block.
  await h.focus({ endsAt: T + 30 * MIN });
  assert.equal(h.slack.snooze, 120, 'a longer block does not shorten it');
  await h.it.stop();
  assert.equal(h.slack.snooze, 120);
  const k = fixture();
  await k.focus();
  k.slack.snooze = 120;
  await k.it.stop();
  assert.equal(k.slack.snooze, 120);
  assert.equal(k.slack.calls.includes('dnd.endSnooze'), false);
});

test('does nothing while off, in a break or without a token, and follows a switch mid-block', async () => {
  const f = fixture({}, { slack: false });
  await f.focus();
  f.choices.slack = true;
  await f.focus({ segment: 'short' });
  assert.deepEqual(f.slack.calls, []);
  await f.focus();
  f.choices.slackDnd = false;
  await f.focus();
  assert.deepEqual([f.slack.profile.status_text, f.slack.snooze], ['Focusing', false]);
  f.token = null;
  const calls = f.slack.calls.length;
  await f.it.stop();
  assert.equal(f.slack.calls.length, calls);
});

test('a failure is explained once and never repeated in a loop', async () => {
  const f = fixture({ fail: { 'users.profile.get': 'token_revoked' } });
  await f.focus();
  assert.deepEqual([f.slack.calls.length, f.said.length, f.said[0].ok], [1, 1, false]);
  assert.match(f.said[0].message, /connect again/);
  const g = fixture({ fail: { 'dnd.setSnooze': 'down' } });
  await g.focus();
  assert.match(g.said.at(-1).message, /Could not reach/);
  await g.it.stop();
  assert.equal(g.slack.profile.status_text, '', 'the status that did go up still comes down');
});

test('what could not be cleared is still ours the next time', async () => {
  const f = fixture();
  await f.focus();
  f.slack.fail['dnd.info'] = 'down';
  await f.focus({ state: 'paused', endsAt: null });
  assert.deepEqual([f.slack.profile.status_text, f.slack.snooze, f.said.at(-1).ok], ['', 25, false], 'the status comes down all the same');
  delete f.slack.fail['dnd.info'];
  await f.focus({ endsAt: T + 40 * MIN });
  assert.deepEqual([f.slack.profile.status_text, f.slack.snooze], ['Focusing', 40]);
  f.slack.fail['dnd.endSnooze'] = 'snooze_end_failed';
  await f.focus({ state: 'paused', endsAt: null });
  delete f.slack.fail['dnd.endSnooze'];
  await f.it.stop();
  assert.equal(f.slack.snooze, false);
});

test('an update Slack refused does not lose what was already up', async () => {
  for (const method of ['users.profile.set', 'dnd.setSnooze']) {
    const f = fixture();
    await f.focus();
    f.slack.fail[method] = 'internal_error';
    await f.focus({ endsAt: T + 40 * MIN });
    assert.equal(f.said.at(-1).ok, false);
    delete f.slack.fail[method];
    await f.it.stop();
    assert.deepEqual([f.slack.profile.status_text, f.slack.snooze], ['', false], method);
  }
});

test('takes over its own status after a crash', async () => {
  const f = fixture({ profile: { status_text: 'Focusing', status_emoji: ':dart:' } });
  await f.focus(); await f.it.stop();
  assert.equal(f.slack.profile.status_text, '');
});

test('checks a token before keeping it', async () => {
  assert.deepEqual(await checkToken(TOKEN, slack().fetch), { ok: true, team: 'Acme' });
  assert.match((await checkToken(TOKEN, slack({ scopes: 'dnd:write' }).fetch)).message, /missing a permission/);
  assert.match((await checkToken(TOKEN, slack({ fail: { 'auth.test': 'invalid_auth' } }).fetch)).message, /no longer accepts/);
  for (const bad of ['', 'xoxb-1234567890123', 'xoxp-short', `${TOKEN}\r\nX: y`]) assert.match((await checkToken(bad, () => assert.fail('sent'))).message, /xoxp-/);
});
