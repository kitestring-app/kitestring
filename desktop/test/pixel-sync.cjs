const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { readDesk, readSession, deskKey, decide, createPixelSync } = require('../pixel-sync.cjs');

const MIN = 60_000, T0 = 1_800_000_000_000;
const desk = (patch = {}) => ({ duration: 25, left: 1500, end: 0, rest: false, lastTrustedMs: T0 - 1000, ...patch });
const kite = (patch = {}) => ({ segId: 'a', kind: 'focus', segment: 'focus', state: 'idle', totalMs: 25 * MIN, endsAt: null, startedAt: null, bankedMs: 0, finished: null, ...patch });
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
test('a block that stopped before its end is reset on the desk, however late that is noticed', () => {
  // Stopped 3 s early, or reset long ago while the desk was closed: neither ran out.
  for (const now of [link.end - 3000, link.end + 100, link.end + 60 * MIN]) {
    for (const finished of [null, 'older']) assert.deepEqual(kinds(plan(kite({ segId: 'b', finished }), linkedDesk, { link, seen, now })), [['Reset']]);
  }
  // It did run out, and a later block has run out since.
  const later = plan(kite({ segId: 'c', finished: 'b' }), linkedDesk, { link: { ...link, finished: true }, seen, now: link.end + 60 * MIN });
  assert.deepEqual(kinds(later), [['SampleClock', 'Finish']]);
});
test('a resume on the desk is the same block only if both would end together', () => {
  const paused = { ...link, phase: 'paused' }, now = T0 + 12 * MIN;
  const resume = gap => plan(kite({ state: 'paused', bankedMs: 10 * MIN }), desk({ end: now + 15 * MIN + gap }), { link: paused, seen: 'before', now }).command;
  for (const gap of [-5000, 0, 5000]) assert.deepEqual(resume(gap), { command: 'resume', endsAt: now + 15 * MIN + gap });
  for (const gap of [-40_000, -5001, 5001, 40_000]) assert.deepEqual(resume(gap), { command: 'start', kind: 'focus', minutes: 25, endsAt: now + 15 * MIN + gap, replace: true });
});
test('a paused desk block that was never linked is left alone', () => {
  for (const left of [900, 1499, 1470]) for (const now of [T0 + 5, T0 + 35_000]) assert.equal(plan(running(25), desk({ left }), { now }).to, null);
  assert.equal(plan(running(52), desk({ left: 900 }), { now: T0 + 2 * MIN + 30 }).to, null);
  // Paused at the same point on both sides, such as after a relaunch: the same block, so a resume here carries it on.
  const both = plan(kite({ state: 'paused', bankedMs: 10 * MIN }), desk({ left: 900 }));
  assert.deepEqual([both.to, both.link.seg, both.link.phase], [null, 'a', 'paused']);
  assert.equal(plan(kite({ state: 'paused', bankedMs: 10 * MIN }), desk({ left: 800 })).link, null);
  const p = plan(running(25, T0, { startedAt: T0, bankedMs: 10 * MIN, endsAt: T0 + 15 * MIN }), desk({ left: 900 }), { link: both.link, seen: deskKey(readDesk(desk({ left: 900 }))) });
  assert.deepEqual([kinds(p), p.desk.end], [[['SampleClock', 'Start']], T0 + 15 * MIN]);
});
test('a start never goes behind the desk clock sample, and moves the end by 4 s at most', () => {
  const now = T0 + 6000, start = trusted => plan(running(25), desk({ lastTrustedMs: trusted }), { now });
  assert.equal(start(T0 - 1).desk.end, T0 + 25 * MIN);
  const moved = start(T0 + 4000);
  assert.deepEqual([moved.requests[0][0].value, moved.desk.end], [T0 + 4000, T0 + 4000 + 25 * MIN]);
  assert.equal(start(T0 + 4001).to, null);
});
test('at the end the desk page gets time to finish by itself, then is finished once', () => {
  const next = running(5, T0 + 25 * MIN, { segId: 'b', kind: 'break', finished: 'a' });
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
  const it = { file, revision: 7, posts: [], reads: 0, waiters: new Set(), online: true,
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
    if (it.silent) return;
    if (req.url === '/state') {
      it.reads++;
      const answer = { ...revision(), state: it.state }; // As it was when asked, even if it is sent late.
      if (it.slowState) await new Promise(resolve => { it.slowState = resolve; it.reading?.(); });
      return send(200, answer);
    }
    if (req.url === '/ops') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const edits = JSON.parse(body);
      it.posts.push(edits);
      const answer = !edits.some(op => op.kind === it.refuse) && it.apply(edits) ? [200, revision()] : [422, {}];
      if (it.slowOps) await new Promise(resolve => setTimeout(resolve, it.slowOps));
      return send(...answer);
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
  it.finish = () => fresh({ finished: it.session.segId, kind: 'break', segment: 'short', totalMs: 5 * MIN });
  it.request = async command => {
    it.commands.push(command);
    const refuse = reason => ({ ok: false, reason, message: reason, session: it.session });
    const locked = it.hard && it.session.state === 'running';
    if (it.reply?.reason) return refuse(it.reply.reason);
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
async function pair(t, { patch, hard, ...options } = {}) {
  const desk = await fakeDesk(t, patch), k = fakeKite(null, { hard }), statuses = [];
  const sync = createPixelSync({ file: desk.file, request: command => k.request(command), onStatus: s => statuses.push(s), retryMs: 30, log: () => {}, ...options });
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
  await settle();
  assert.deepEqual(k.commands, [{ command: 'pause' }]); // Asked once, refused once.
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

/** Both sides run the same 25-minute block, which ends in `leftMs`. */
async function nearEnd(t, leftMs, options) {
  const startedAt = Date.now() - 25 * MIN + leftMs;
  const all = await pair(t, { patch: { end: startedAt + 25 * MIN, lastTrustedMs: startedAt, localSelected: true }, ...options });
  all.k.start('focus', 25, startedAt);
  all.sync.enable(true);
  await until(() => all.sync.status() === 'connected', 'connected');
  await settle();
  return all;
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
test('with the desk closed, a reset block earns nothing there and a finished one counts once', async t => {
  for (const ranOut of [false, true]) await t.test(ranOut ? 'finished, and so did the break after it' : 'reset early', async t => {
    const { desk, k, sync } = await nearEnd(t, 500);
    await desk.close();
    await until(() => sync.status() === 'waiting', 'gone');
    if (ranOut) { await wait(500); k.finish(); k.finish(); } else k.reset();
    await wait(Math.max(0, desk.state.end + 2600 - Date.now()));
    await desk.listen();
    await until(() => !desk.state.end, 'the desk block is over', 2000);
    await settle();
    assert.deepEqual([desk.state.count, Object.values(desk.state.history)], ranOut ? [1, [25]] : [0, []]);
  });
});
test('a resume on a desk that paused 40 s earlier gives both sides one end', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25, Date.now() - 1000);
  await until(() => desk.state.end > 0, 'started');
  k.pause();
  await until(() => !desk.state.end, 'paused');
  await settle();
  await desk.close();
  await until(() => sync.status() === 'waiting', 'gone');
  k.session = { ...k.session, bankedMs: k.session.bankedMs + 40_000 }; // Ran on here for 40 s before its own pause.
  sync.session(k.session);
  await desk.listen();
  await until(() => sync.status() === 'connected', 'back');
  desk.tapStart();
  await until(() => k.session.state === 'running', 'resumed');
  await settle();
  assert.ok(Math.abs(k.session.endsAt - desk.state.end) <= 5000, `${k.session.endsAt - desk.state.end} ms apart`);
});
test('a Finish the desk refuses stops after three tries, until something changes', async t => {
  const { desk, k } = await nearEnd(t, 0);
  desk.refuse = 'Finish';
  k.finish();
  await until(() => desk.posts.length === 3, 'three tries', 4000);
  await settle();
  const { reads } = desk;
  await wait(5300);
  assert.deepEqual([desk.posts.length, desk.reads], [3, reads]);
  desk.refuse = null;
  assert.ok(desk.apply([{ kind: 'SampleClock', value: Date.now() }])); // Any new desk revision.
  await until(() => desk.state.count === 1, 'finished after the change');
});
test('a late answer from before our own edit does not undo that edit', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  await settle();
  const asked = new Promise(resolve => { desk.reading = resolve; });
  desk.slowState = true;
  desk.apply([{ kind: 'SampleClock', value: Date.now() - 100 }]);
  await asked;
  const release = desk.slowState;
  desk.slowState = null; desk.reading = null;
  k.start('focus', 25);
  await until(() => desk.state.end > 0, 'started');
  await settle();
  release();
  await settle();
  assert.deepEqual([k.commands, k.session.state], [[], 'running']);
});
test('a tap that lands before the answer to our own edit is not lost', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  await settle();
  desk.slowOps = 150;
  k.start('focus', 25);
  await until(() => desk.state.end > 0, 'started');
  desk.tapReset();
  await until(() => k.session.state === 'idle', 'the tap is heard');
});
test('a restored desk that counts from a lower revision is followed again', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  await settle();
  desk.revision = 2;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'the restored desk is heard');
});
test('a desk that accepts a request and never answers is given up and tried again', async t => {
  const { desk, k, sync } = await pair(t, { timeoutMs: 60 });
  desk.silent = true;
  sync.session(k.session); sync.enable(true);
  await settle();
  assert.equal(sync.status(), 'waiting');
  desk.silent = false;
  await until(() => sync.status() === 'connected', 'connected');
});
test('a desk start is asked again while the page loads, but only once if it is refused', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  k.reply = { reason: 'unavailable' };
  desk.tapStart(5);
  await until(() => k.commands.length === 1, 'asked');
  k.reply = null;
  await until(() => k.session.state === 'running', 'asked again', 2000);
  k.reset();
  await until(() => !desk.state.end, 'reset');
  await settle();
  const before = k.commands.length;
  k.reply = { reason: 'no-breaks' };
  desk.tapStart(5);
  await settle(); await settle();
  assert.equal(k.commands.length, before + 1);
});
test("another user's socket is never used", async t => {
  const { desk, k, sync } = await pair(t, { uid: process.getuid() + 1 });
  k.start('focus', 25); sync.enable(true);
  await settle();
  assert.deepEqual([sync.status(), desk.reads, desk.posts.length], ['waiting', 0, 0]);
});
