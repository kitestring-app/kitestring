const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { readDesk, readSession, deskKey, decide, createPixelSync } = require('../pixel-sync.cjs');

const MIN = 60_000, T0 = 1_800_000_000_000;
const desk = (patch = {}) => ({ duration: 25, left: 1500, end: 0, rest: false, lastTrustedMs: T0 - 1000, ...patch });
const kite = (patch = {}) => ({ segId: 'a', kind: 'focus', segment: 'focus', state: 'idle', totalMs: 25 * MIN, endsAt: null, startedAt: null, bankedMs: 0, ...patch });
const running = (minutes, startedAt = T0, patch = {}) => kite({ state: 'running', totalMs: minutes * MIN, startedAt, endsAt: startedAt + minutes * MIN, ...patch });
const plan = (session, deskState, { link = null, seen = null, now = T0 } = {}) => decide({ link, seen }, readSession(session), readDesk(deskState), now);
const kinds = p => p.requests.map(edits => edits.map(edit => edit.kind));

// ---------- mapping ----------
test('reads only a well formed timer from the desk', () => {
  assert.equal(readDesk(desk()).phase, 'idle');
  assert.equal(readDesk(desk({ left: 90 })).phase, 'paused');
  assert.equal(readDesk(desk({ left: 0 })).phase, 'done');
  assert.equal(readDesk(desk({ end: T0 })).phase, 'running');
  assert.equal(readDesk(desk({ duration: 5, left: 300 })).kind, 'break');
  for (const bad of [null, {}, desk({ duration: 15 }), desk({ left: 1501 }), desk({ left: -1 }), desk({ end: 'x' })]) assert.equal(readDesk(bad), null);
});
test('a block of a length the desk knows starts there with the same end', () => {
  for (const [minutes, kind] of [[25, 'focus'], [50, 'focus'], [5, 'break']]) {
    const p = plan(running(minutes, T0, { kind }), desk({ left: 0 }), { now: T0 + 200 });
    assert.deepEqual(kinds(p), [['Reset'], ['SampleClock', 'Start']]);
    const start = p.requests[1][1];
    assert.deepEqual(start, { kind: 'Start', day: '', end: T0 + minutes * MIN, left: minutes * 60, duration: minutes, rest: minutes === 5, localSelected: true });
  }
  assert.deepEqual(kinds(plan(running(25), desk(), { now: T0 + 5 })), [['SampleClock', 'Start']]); // Already set to 25.
});
test('other lengths join when the time left is one the desk can show, or never', () => {
  const wait = (session, now = T0) => { const p = plan(session, desk(), { now }); assert.equal(p.to, null); return p.wait; };
  assert.equal(wait(running(52)), 2 * MIN);
  assert.equal(wait(running(60)), 10 * MIN);
  assert.equal(wait(running(40)), 15 * MIN);
  assert.equal(wait(running(15, T0, { kind: 'break' })), 10 * MIN);
  assert.equal(wait(running(15)), null);
  assert.equal(wait(running(3, T0, { kind: 'break' })), null);
  assert.equal(wait({ ...running(25), totalMs: null, endsAt: null }), null); // Stopwatch.
  const joined = plan(running(52), desk(), { now: T0 + 2 * MIN + 30 });
  assert.equal(joined.desk.minutes, 50);
  assert.equal(joined.desk.end, T0 + 52 * MIN);
  assert.equal(wait(running(25), T0 + 2 * MIN), null); // Found two minutes late: a wrong end is worse than none.
});
test('a desk block starts here with its kind, length and end', () => {
  const p = plan(kite(), desk({ duration: 5, left: 300, rest: true, end: T0 + 5 * MIN }));
  assert.deepEqual(p.command, { command: 'start', kind: 'break', minutes: 5, endsAt: T0 + 5 * MIN, replace: true });
  assert.equal(plan(kite(), desk({ end: T0 - 1 })).to, null); // Already over.
});
test('two different running blocks are left alone; the same block is linked', () => {
  assert.deepEqual(plan(running(52), desk({ end: T0 + 9 * MIN })), { to: null, link: null, wait: null });
  assert.equal(plan(running(25), desk({ end: T0 + 25 * MIN + 900 })).link.seg, 'a');
});

// ---------- three-way merge ----------
const link = { seg: 'a', phase: 'running', minutes: 25, end: T0 + 25 * MIN };
const linkedDesk = desk({ end: T0 + 25 * MIN });
const seen = deskKey(readDesk(linkedDesk));
test('nothing changed means nothing is sent', () => {
  assert.deepEqual(plan(running(25), linkedDesk, { link, seen, now: T0 + MIN }), { to: null, link, wait: null });
});
test('pause, reset and an early end travel both ways', () => {
  const now = T0 + 10 * MIN + 300;
  const paused = plan(kite({ state: 'paused', bankedMs: 10 * MIN + 200 }), linkedDesk, { link, seen, now });
  assert.deepEqual([kinds(paused), paused.requests[0][0].left], [[['Pause']], 900]);
  assert.deepEqual(plan(running(25), desk({ left: 900 }), { link, seen, now }).command, { command: 'pause' });
  assert.deepEqual(plan(running(25), desk(), { link, seen, now }).command, { command: 'reset' });
  assert.deepEqual(kinds(plan(kite({ segId: 'b' }), linkedDesk, { link, seen, now })), [['Reset']]);
});
test('if both sides changed at once, Kitestring wins', () => {
  const now = T0 + 10 * MIN;
  const p = plan(kite({ segId: 'b' }), desk({ left: 900 }), { link, seen, now });
  assert.deepEqual([p.to, kinds(p), p.link], ['desk', [['Reset']], null]);
  assert.equal(plan(kite({ state: 'paused', bankedMs: 10 * MIN }), desk({ left: 900 }), { link, seen, now }).link.phase, 'paused');
});
test('at the end the desk page gets time to finish by itself, then is finished once', () => {
  const next = running(5, T0 + 25 * MIN, { segId: 'b', kind: 'break' });
  const early = plan(next, linkedDesk, { link, seen, now: link.end + 100 });
  assert.deepEqual([early.to, early.hold, early.wait], [null, true, 2400]);
  const late = plan(next, linkedDesk, { link, seen, now: link.end + 2500 });
  assert.deepEqual(kinds(late), [['SampleClock', 'Finish']]);
  assert.match(late.requests[0][1].day, /^\d{4}-\d{2}-\d{2}$/);
  // The page did it: go straight on with the break that followed.
  const done = plan(next, desk({ left: 0 }), { link, seen, now: link.end + 800 });
  assert.deepEqual([done.desk.minutes, done.desk.kind], [5, 'break']);
});

// ---------- the bridge against a stand-in desk ----------
/** The timer rules of the desk server (edits.go, commands.go) behind its control socket (docs/v2/SUITE.md). */
async function fakeDesk(t, patch = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ks-'));
  const file = path.join(dir, 'control.sock');
  const it = { file, revision: 7, posts: [], waiters: new Set(), online: true,
    state: { duration: 25, left: 1500, end: 0, rest: false, localSelected: false, lastTrustedMs: 0, history: {}, count: 0, journal: { '2026-01-01': 'private' }, ...patch } };
  it.apply = edits => {
    const s = structuredClone(it.state), now = Date.now();
    let timers = 0;
    for (const op of edits) {
      if (op.kind === 'SampleClock') { if (op.value > now) return false; s.lastTrustedMs = op.value; continue; }
      assert.deepEqual(Object.keys(op).sort(), ['day', 'duration', 'end', 'kind', 'left', 'localSelected', 'rest']);
      if (++timers > 1 || op.rest !== (op.duration === 5) || ![5, 25, 50].includes(op.duration) || (op.kind !== 'Finish' && op.day !== '')) return false;
      if (op.kind === 'Start') {
        const start = op.end - op.left * 1000;
        if (s.end || op.left !== s.left || op.duration !== s.duration || op.left <= 0 || !op.localSelected || s.clockHold) return false;
        if (start > now || now - start > 60_000 || start < s.lastTrustedMs || start - s.lastTrustedMs > 5000) return false;
      } else if (op.kind === 'Pause') {
        if (!s.end || op.end || op.duration !== s.duration || op.left < 1 || op.left > s.left || !op.localSelected || s.end - op.left * 1000 > now) return false;
      } else if (op.kind === 'Reset') { if (op.end || op.left !== op.duration * 60 || !op.localSelected) return false; }
      else if (op.kind === 'Finish') {
        if (!s.end || op.end || op.left || op.duration !== s.duration || op.localSelected || s.lastTrustedMs < s.end || s.end > now) return false;
        if (!op.rest) { s.history[op.day] = (s.history[op.day] ?? 0) + op.duration; s.count++; } else if (op.day) return false;
      } else return false;
      for (const key of ['end', 'duration', 'left', 'localSelected', 'rest']) s[key] = op[key];
    }
    it.state = s; it.revision++;
    for (const wake of it.waiters) wake();
    return true;
  };
  const server = http.createServer(async (req, res) => {
    const send = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
    const revision = () => ({ revision: String(it.revision) });
    if (req.url === '/state') return send(200, { ...revision(), state: it.state });
    if (req.url === '/ops') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const edits = JSON.parse(body);
      it.posts.push(edits);
      return it.apply(edits) ? send(200, revision()) : send(422, {});
    }
    const after = new URL(req.url, 'http://x').searchParams.get('after');
    if (String(it.revision) !== after) return send(200, revision());
    const wake = () => { it.waiters.delete(wake); send(200, revision()); };
    it.waiters.add(wake);
    res.on('close', () => it.waiters.delete(wake));
  });
  it.listen = () => new Promise(resolve => { const umask = process.umask(0o177); server.listen(file, resolve); process.umask(umask); });
  it.close = () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
  await it.listen();
  t.after(async () => { await it.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  // Taps, made the way the desk page makes them.
  it.tapStart = (minutes = it.state.duration) => {
    if (it.state.duration !== minutes || !it.state.left) assert.ok(it.apply([{ kind: 'Reset', day: '', end: 0, left: minutes * 60, duration: minutes, rest: minutes === 5, localSelected: true }]));
    const now = Date.now();
    assert.ok(it.apply([{ kind: 'SampleClock', value: now }, { kind: 'Start', day: '', end: now + it.state.left * 1000, left: it.state.left, duration: minutes, rest: minutes === 5, localSelected: true }]));
  };
  it.tapPause = () => assert.ok(it.apply([{ kind: 'SampleClock', value: Date.now() }, { kind: 'Pause', day: '', end: 0, left: Math.min(it.state.left, Math.max(1, Math.ceil((it.state.end - Date.now()) / 1000))), duration: it.state.duration, rest: it.state.rest, localSelected: true }]));
  it.tapReset = (minutes = it.state.duration) => assert.ok(it.apply([{ kind: 'Reset', day: '', end: 0, left: minutes * 60, duration: minutes, rest: minutes === 5, localSelected: true }]));
  return it;
}
/** A stand-in for the page: the session contract without the audio, stores and stats. */
function fakeKite(sync, { hard = false } = {}) {
  let serial = 0;
  const it = { commands: [], hard, session: kite({ segId: 'k0' }) };
  const set = patch => { it.session = { ...it.session, ...patch }; it.sync?.session(it.session); };
  const fresh = patch => set({ state: 'idle', startedAt: null, endsAt: null, bankedMs: 0, segId: `k${++serial}`, ...patch });
  it.start = (kind = it.session.kind, minutes = it.session.totalMs / MIN, startedAt = Date.now()) => {
    const totalMs = minutes * MIN, bankedMs = it.session.bankedMs;
    set({ kind, segment: kind === 'focus' ? 'focus' : 'short', state: 'running', totalMs, startedAt, endsAt: startedAt + totalMs - bankedMs });
  };
  it.pause = () => set({ state: 'paused', bankedMs: it.session.bankedMs + Date.now() - it.session.startedAt, startedAt: null, endsAt: null });
  it.reset = () => fresh();
  it.finish = () => fresh({ kind: 'break', segment: 'short', totalMs: 5 * MIN });
  it.request = async command => {
    it.commands.push(command);
    const refuse = reason => ({ ok: false, reason, message: reason, session: it.session });
    const locked = it.hard && it.session.state === 'running';
    if (command.command === 'start') {
      if (locked) return refuse('hard-mode');
      if (it.session.state !== 'idle') it.reset();
      it.start(command.kind, command.minutes, Math.min(Date.now(), command.endsAt - command.minutes * MIN));
    } else if (command.command === 'resume') { if (it.session.state !== 'paused') return refuse('not-paused'); it.start(); }
    else if (command.command === 'pause') { if (it.session.state !== 'running') return refuse('not-running'); if (locked) return refuse('hard-mode'); it.pause(); }
    else if (locked) return refuse('hard-mode'); else it.reset();
    return { ok: true, session: it.session };
  };
  return it;
}
async function pair(t, { patch, hard } = {}) {
  const desk = await fakeDesk(t, patch), k = fakeKite(null, { hard }), statuses = [];
  const sync = createPixelSync({ file: desk.file, request: command => k.request(command), onStatus: s => statuses.push(s), retryMs: 30, log: () => {} });
  k.sync = sync;
  t.after(() => sync.stop());
  return { desk, k, sync, statuses };
}
async function until(check, what, ms = 1000) {
  const limit = Date.now() + ms;
  while (!check()) { if (Date.now() > limit) assert.fail(`not within ${ms} ms: ${what}`); await new Promise(resolve => setTimeout(resolve, 5)); }
}
/** Long enough for an echo to show up. */
const settle = () => new Promise(resolve => setTimeout(resolve, 150));

test('off by default: the bridge never opens the desk socket until it is enabled', async t => {
  const { desk, k, sync } = await pair(t);
  k.start(); await settle();
  assert.deepEqual([sync.status(), desk.posts.length], ['off', 0]);
});
test('start, pause, resume and reset here show on the desk without an echo', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  k.start('focus', 50);
  await until(() => desk.state.end > 0, 'started');
  assert.equal(desk.state.end, k.session.endsAt);
  k.pause();
  await until(() => !desk.state.end, 'paused');
  const left = desk.state.left;
  assert.ok(left >= 2999 && left <= 3000);
  k.start();
  await until(() => desk.state.end > 0, 'resumed');
  assert.ok(Math.abs(desk.state.end - k.session.endsAt) <= 1000);
  k.reset();
  await until(() => !desk.state.end && desk.state.left === 3000, 'reset');
  await settle();
  assert.deepEqual(k.commands, []);
  assert.equal(desk.posts.flat().filter(op => op.kind !== 'SampleClock').map(op => op.kind).join(' '), 'Reset Start Pause Start Reset');
});
test('start, pause, resume and reset on the desk show here without an echo', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  desk.tapStart(5);
  await until(() => k.session.state === 'running', 'started');
  assert.deepEqual([k.session.kind, k.session.endsAt], ['break', desk.state.end]);
  await new Promise(resolve => setTimeout(resolve, 1050)); // Past the first second, a pause is not a reset.
  desk.tapPause();
  await until(() => k.session.state === 'paused', 'paused');
  desk.tapStart();
  await until(() => k.session.state === 'running', 'resumed');
  desk.tapReset(25);
  await until(() => k.session.state === 'idle', 'reset');
  await settle();
  assert.deepEqual(k.commands.map(c => c.command), ['start', 'pause', 'resume', 'reset']);
  assert.deepEqual(desk.posts, []);
});
test('Hard mode here undoes a pause made on the desk', async t => {
  const { desk, k, sync } = await pair(t, { hard: true });
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25);
  await until(() => desk.state.end > 0, 'started');
  await new Promise(resolve => setTimeout(resolve, 1050));
  desk.tapPause();
  await until(() => desk.state.end > 0, 'running again');
  assert.equal(k.session.state, 'running');
  assert.ok(Math.abs(desk.state.end - k.session.endsAt) <= 1100);
});
test('a finished block counts once on the desk, whoever finishes it', async t => {
  for (const pageAwake of [true, false]) await t.test(pageAwake ? 'desk page awake' : 'desk page asleep', async t => {
    // The block began almost 25 minutes ago and both sides already agree on it.
    const startedAt = Date.now() - 25 * MIN + 400;
    const { desk, k, sync } = await pair(t, { patch: { end: startedAt + 25 * MIN, lastTrustedMs: startedAt, localSelected: true } });
    k.start('focus', 25, startedAt);
    sync.enable(true);
    await until(() => sync.status() === 'connected', 'connected');
    await settle();
    await new Promise(resolve => setTimeout(resolve, 400));
    k.finish(); k.start('break', 5); // Auto-run goes straight into the break.
    if (pageAwake) {
      const d = new Date(desk.state.end), two = n => String(n).padStart(2, '0');
      assert.ok(desk.apply([{ kind: 'SampleClock', value: Date.now() }, { kind: 'Finish', end: 0, left: 0, duration: 25, rest: false, localSelected: false,
        day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` }]));
    }
    await until(() => desk.state.duration === 5 && desk.state.end > 0, 'the break follows', 4000);
    await settle();
    assert.deepEqual([Object.values(desk.state.history), desk.state.count], [[25], 1]);
    assert.ok(Math.abs(desk.state.end - k.session.endsAt) <= 4000);
    assert.deepEqual(k.commands, []);
  });
});
test('changes on both sides at once settle on one state and stop', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  for (let round = 0; round < 6; round++) {
    k.start('focus', 25); desk.tapStart(25);
    await until(() => k.session.state === 'running' && desk.state.end > 0, 'both run');
    await settle();
    k.reset(); if (desk.state.end) desk.tapReset(50);
    await until(() => k.session.state === 'idle' && !desk.state.end, 'both stopped');
    await settle();
  }
  const posts = desk.posts.length, commands = k.commands.length;
  await settle(); await settle();
  assert.deepEqual([desk.posts.length, k.commands.length], [posts, commands]);
});
test('follows the desk app as it comes and goes, and refuses a socket others could open', async t => {
  const { desk, k, sync, statuses } = await pair(t);
  await desk.close();
  sync.session(k.session); sync.enable(true);
  await settle();
  assert.equal(sync.status(), 'waiting');
  await desk.listen();
  fs.chmodSync(desk.file, 0o666);
  await settle();
  assert.equal(sync.status(), 'waiting');
  fs.chmodSync(desk.file, 0o600);
  await until(() => sync.status() === 'connected', 'connected');
  await desk.close();
  await until(() => sync.status() === 'waiting', 'gone');
  k.start('focus', 25);
  await desk.listen();
  await until(() => desk.state.end > 0, 'caught up');
  sync.enable(false);
  assert.deepEqual(statuses.at(-1), 'off');
  k.reset(); await settle();
  assert.ok(desk.state.end > 0); // Off means off.
});
test('a desk that keeps refusing is retried slowly, not in a tight loop', async t => {
  const { desk, k, sync } = await pair(t, { patch: { clockHold: true } });
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25);
  await settle(); await settle();
  assert.ok(desk.posts.length >= 1 && desk.posts.length <= 3, String(desk.posts.length));
});
