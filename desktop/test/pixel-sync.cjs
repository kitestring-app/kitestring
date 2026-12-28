const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { readDesk, readSession, deskKey, decide, createPixelSync } = require('../pixel-sync.cjs');

const MIN = 60_000, T0 = 1_800_000_000_000;
const desk = (patch = {}) => ({ duration: 25, left: 1500, end: 0, rest: false, lastTrustedMs: T0 - 1000, ...patch });
const kite = (patch = {}) => ({ segId: 'a', kind: 'focus', segment: 'focus', state: 'idle', totalMs: 25 * MIN, endsAt: null, startedAt: null, bankedMs: 0, finished: [], ...patch });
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
    for (const finished of [[], ['older']]) assert.deepEqual(kinds(plan(kite({ segId: 'b', finished }), linkedDesk, { link, seen, now })), [['Reset']]);
  }
  // It did run out, and a later block has run out since.
  const later = plan(kite({ segId: 'c', finished: ['b', 'a'] }), linkedDesk, { link, seen, now: link.end + 60 * MIN });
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
  const next = running(5, T0 + 25 * MIN, { segId: 'b', kind: 'break', finished: ['a'] });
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
let skew = 0; // How far a test moved the clock, for both sides and the bridge.
const clock = () => Date.now() + skew;
/** The timer rules of the desk server (edits.go, commands.go) behind its control socket (docs/v2/SUITE.md). */
async function fakeDesk(t, patch = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ks-'));
  const file = path.join(dir, 'control.sock');
  const it = { file, revision: 7, posts: [], reads: 0, waiters: new Set(), online: true,
    state: { duration: 25, left: 1500, end: 0, rest: false, localSelected: false, lastTrustedMs: 0, history: {}, count: 0, journal: { '2026-01-01': 'private' }, ...patch } };
  /** Follow and Finish by ID, as in follow.go. */
  const mirror = (s, op, now) => {
    const rows = s.followed ?? [], keep = next => { s.followed = next.slice(-16); };
    const expire = () => {
      if (s.follow) { keep([...(s.followed ?? []), { id: s.follow.id, end: s.end, credit: s.follow.credit, counted: false }]); delete s.follow; }
      else if (!s.rest) { s.history.own = (s.history.own ?? 0) + s.duration; s.count++; }
      Object.assign(s, { end: 0, left: 0, localSelected: false });
    };
    if (op.kind === 'Follow') {
      const { kind: _kind, replace = false, ...rest } = op, start = op.end - op.left * 1000;
      assert.deepEqual(Object.keys(rest).sort(), ['credit', 'duration', 'end', 'id', 'left', 'rest']);
      if (s.clockHold || ![op.end, op.left, op.duration, op.credit].every(Number.isInteger) || op.duration < 1 || op.duration > 600 || op.left < 1 || op.left > op.duration * 60
        || op.credit > op.duration || (op.rest && op.credit) || (op.end && (start > now || now - start > 60_000))) return false;
      if (s.end && s.end <= now) expire();
      let most = Math.ceil(op.left / 60);
      if (s.follow?.id === op.id) most = Math.max(most, s.follow.credit + Math.max(0, op.duration - s.duration));
      else if (s.end && !replace) return false;
      const row = (s.followed ?? []).find(b => b.id === op.id);
      if (row?.counted) return false;
      if (row) { most += row.credit; keep(s.followed.filter(b => b !== row)); }
      if (op.credit > most) return false;
      Object.assign(s, { follow: { id: op.id, credit: op.credit }, end: op.end, left: op.left, duration: op.duration, rest: op.rest, localSelected: true });
      return true;
    }
    if (s.clockHold) return false;
    if (s.follow?.id === op.id) { if (!s.end || s.end > now) return false; expire(); }
    const row = (s.followed ?? rows).find(b => b.id === op.id);
    if (!row) return false;
    if (!row.counted) { row.counted = true; if (row.credit) { s.history.mirrored = (s.history.mirrored ?? 0) + row.credit; s.count++; } }
    return true;
  };
  it.apply = edits => {
    const s = structuredClone(it.state), now = clock();
    let timers = 0;
    for (const op of edits) {
      if (op.kind === 'SampleClock') { if (op.value > now) return false; s.lastTrustedMs = op.value; continue; }
      if (it.features && op.kind === 'NextDay') { if (op.value <= s.day) return false; Object.assign(s, { day: op.value, count: 0 }); continue; }
      if (it.features && (op.kind === 'Follow' || op.id)) { if (++timers > 1 || !mirror(s, op, now)) return false; continue; }
      assert.deepEqual(Object.keys(op).sort(), ['day', 'duration', 'end', 'kind', 'left', 'localSelected', 'rest']);
      if (++timers > 1 || (!it.features && (op.rest !== (op.duration === 5) || ![5, 25, 50].includes(op.duration))) || (op.kind !== 'Finish' && op.day !== '')) return false;
      if (op.kind === 'Start') {
        const start = op.end - op.left * 1000;
        if (s.end || op.left !== s.left || op.duration !== s.duration || op.left <= 0 || !op.localSelected || s.clockHold) return false;
        if (start > now || now - start > 60_000 || start < s.lastTrustedMs || start - s.lastTrustedMs > 5000) return false;
      } else if (op.kind === 'Pause') {
        if (!s.end || op.end || op.duration !== s.duration || op.left < 1 || op.left > s.left || !op.localSelected || s.end - op.left * 1000 > now) return false;
      } else if (op.kind === 'Reset') { if (op.end || op.left !== op.duration * 60 || !op.localSelected) return false; delete s.follow; }
      else if (op.kind === 'Finish') {
        if (!s.end || op.end || op.left || op.duration !== s.duration || op.localSelected || s.lastTrustedMs < s.end || s.end > now || s.clockHold) return false;
        if (s.follow) { // The page ends a mirrored block without counting it.
          if (op.day) return false;
          s.followed = [...(s.followed ?? []), { id: s.follow.id, end: s.end, credit: s.follow.credit, counted: false }]; delete s.follow;
        } else if (!op.rest) { s.history[op.day] = (s.history[op.day] ?? 0) + op.duration; s.count++; } else if (op.day) return false;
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
    if (req.url === '/status' && it.statusFails) return send(503, { error: 'busy' });
    if (req.url === '/status' && it.features) return send(200, { ...revision(), features: it.features });
    if (req.url === '/state') {
      it.reads++;
      const answer = { ...revision(), state: it.state, offset: 0 }; // As it was when asked, even if it is sent late.
      if (it.slowState) await new Promise(resolve => { it.slowState = resolve; it.reading?.(); });
      return send(200, answer);
    }
    if (req.url.startsWith('/ops')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const edits = JSON.parse(body), base = new URL(req.url, 'http://x').searchParams.get('base');
      it.tapFirst?.();
      if (it.features && base !== String(it.revision)) { it.moved = (it.moved ?? 0) + 1; return send(409, { error: 'moved' }); }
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
  it.tapStart = (minutes = it.state.duration, rest = minutes === 5) => {
    if (it.state.duration !== minutes || !it.state.left) assert.ok(it.apply([{ kind: 'Reset', day: '', end: 0, left: minutes * 60, duration: minutes, rest, localSelected: true }]));
    const now = clock();
    assert.ok(it.apply([{ kind: 'SampleClock', value: now }, { kind: 'Start', day: '', end: now + it.state.left * 1000, left: it.state.left, duration: minutes, rest: it.state.rest, localSelected: true }]));
  };
  it.tapPause = () => assert.ok(it.apply([{ kind: 'SampleClock', value: clock() }, { kind: 'Pause', day: '', end: 0, left: Math.min(it.state.left, Math.max(1, Math.ceil((it.state.end - clock()) / 1000))), duration: it.state.duration, rest: it.state.rest, localSelected: true }]));
  it.tapReset = (minutes = it.state.duration) => assert.ok(it.apply([{ kind: 'Reset', day: '', end: 0, left: minutes * 60, duration: minutes, rest: minutes === 5, localSelected: true }]));
  return it;
}
/** A stand-in for the page: the session contract without the audio, stores and stats. */
function fakeKite(sync, { hard = false } = {}) {
  let serial = 0;
  const it = { commands: [], hard, session: kite({ segId: 'k0' }) };
  const set = patch => { it.session = { ...it.session, ...patch }; it.sync?.session(it.session); };
  const fresh = patch => set({ state: 'idle', startedAt: null, endsAt: null, bankedMs: 0, segId: `k${++serial}`, ...patch });
  it.start = (kind = it.session.kind, minutes = it.session.totalMs / MIN, startedAt = clock()) => {
    const totalMs = minutes * MIN, bankedMs = it.session.bankedMs;
    set({ kind, segment: kind === 'focus' ? 'focus' : 'short', state: 'running', totalMs, startedAt, endsAt: startedAt + totalMs - bankedMs });
  };
  it.pause = () => set({ state: 'paused', bankedMs: it.session.bankedMs + clock() - it.session.startedAt, startedAt: null, endsAt: null });
  it.reset = () => fresh();
  it.finish = () => fresh({ finished: [it.session.segId, ...it.session.finished].slice(0, 16), kind: 'break', segment: 'short', totalMs: 5 * MIN });
  it.request = async command => {
    it.commands.push(command);
    const refuse = reason => ({ ok: false, reason, message: reason, session: it.session });
    const locked = it.hard && it.session.state === 'running';
    if (it.reply?.reason) return refuse(it.reply.reason);
    if (command.command === 'start') {
      if (locked) return refuse('hard-mode');
      if (it.session.state !== 'idle') it.reset();
      it.start(command.kind, command.minutes, Math.min(clock(), command.endsAt - command.minutes * MIN));
    } else if (command.command === 'resume') { if (it.session.state !== 'paused') return refuse('not-paused'); it.start(); }
    else if (command.command === 'pause') { if (it.session.state !== 'running') return refuse('not-running'); if (locked) return refuse('hard-mode'); it.pause(); }
    else if (locked) return refuse('hard-mode'); else it.reset();
    return { ok: true, session: it.session };
  };
  return it;
}
async function pair(t, { patch, hard, ...options } = {}) {
  const { features, ...rest } = options, desk = await fakeDesk(t, patch), k = fakeKite(null, { hard }), statuses = [];
  desk.features = features;
  const sync = createPixelSync({ file: desk.file, request: command => k.request(command), onStatus: s => statuses.push(s), retryMs: 30, log: () => {}, now: clock, ...rest });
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
    const startedAt = clock() - 25 * MIN + 400;
    const { desk, k, sync } = await pair(t, { patch: { end: startedAt + 25 * MIN, lastTrustedMs: startedAt, localSelected: true } });
    k.start('focus', 25, startedAt);
    sync.enable(true);
    await until(() => sync.status() === 'connected', 'connected');
    await settle();
    await new Promise(resolve => setTimeout(resolve, 400));
    k.finish(); k.start('break', 5); // Auto-run goes straight into the break.
    if (pageAwake) {
      const d = new Date(desk.state.end), two = n => String(n).padStart(2, '0');
      assert.ok(desk.apply([{ kind: 'SampleClock', value: clock() }, { kind: 'Finish', end: 0, left: 0, duration: 25, rest: false, localSelected: false,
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
  const startedAt = clock() - 25 * MIN + leftMs;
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
    await wait(Math.max(0, desk.state.end + 2600 - clock()));
    await desk.listen();
    await until(() => !desk.state.end, 'the desk block is over', 2000);
    await settle();
    assert.deepEqual([desk.state.count, Object.values(desk.state.history)], ranOut ? [1, [25]] : [0, []]);
  });
});
test('a resume on a desk that paused 40 s earlier gives both sides one end', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25, clock() - 1000);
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
  assert.ok(desk.apply([{ kind: 'SampleClock', value: clock() }])); // Any new desk revision.
  await until(() => desk.state.count === 1, 'finished after the change');
});
test('a late answer from before our own edit does not undo that edit', async t => {
  const { desk, k, sync } = await pair(t);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  await settle();
  const asked = new Promise(resolve => { desk.reading = resolve; });
  desk.slowState = true;
  desk.apply([{ kind: 'SampleClock', value: clock() - 100 }]);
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

// ---------- desks that mirror any countdown ----------
const FOLLOWS = { features: ['follow'] };
const mirrorPlan = (session, deskState, { link = null, seen = null, now = T0, offset = 0, refused, away, worth } = {}) =>
  decide({ link, seen, refused, away, worth }, readSession(session), readDesk(deskState, true, offset), now);
const mirrored = (minutes, patch = {}) => desk({ duration: minutes, left: minutes * 60, end: T0 + minutes * MIN, follow: { id: 'a', credit: minutes }, day: '2027-01-15', ...patch });
const mirrorLink = phase => ({ seg: 'a', phase, mirror: true });
test('any countdown is mirrored at once with its own length, midway too', () => {
  for (const [minutes, kind] of [[7, 'focus'], [25, 'focus'], [52, 'focus'], [90, 'focus'], [600, 'focus'], [5, 'focus'], [15, 'break'], [25, 'break']]) {
    const p = mirrorPlan(running(minutes, T0, { kind }), desk(), { now: T0 + 200 });
    assert.deepEqual(p.requests, [[{ kind: 'Follow', id: 'a', end: T0 + minutes * MIN, left: minutes * 60, duration: minutes, rest: kind === 'break', credit: kind === 'break' ? 0 : minutes }]]);
  }
  const midway = mirrorPlan(running(52), desk(), { now: T0 + 40 * MIN + 1 });
  assert.deepEqual([midway.requests[0][0].left, midway.requests[0][0].duration, midway.requests[0][0].credit], [720, 52, 12]);
  // A block of a broken length, such as one joined late: whole minutes, rounded up, and a whole end.
  const odd = mirrorPlan({ ...running(10.4), endsAt: T0 + 10.4 * MIN + 0.7 }, desk()).requests[0][0];
  assert.deepEqual([odd.duration, odd.left, odd.end], [11, 625, T0 + 10.4 * MIN]);
  assert.deepEqual(mirrorPlan({ ...running(25), totalMs: null, endsAt: null }, desk()), { to: null, link: null, wait: null }); // Stopwatch.
  assert.deepEqual(mirrorPlan(running(700), desk()), { to: null, link: null, wait: 100 * MIN });
  const paused = mirrorPlan(kite({ state: 'paused', bankedMs: 10 * MIN + 200 }), desk());
  assert.deepEqual([paused.requests[0][0].end, paused.requests[0][0].left], [0, 900]);
});
test("a desk's own block is never replaced, and an old mirrored one is", () => {
  const now = T0 + MIN, own = desk({ duration: 40, left: 2400, end: T0 + 40 * MIN });
  assert.equal(mirrorPlan(running(25), own, { now }).to, null);
  assert.equal(mirrorPlan(running(25), desk({ left: 900 }), { now }).to, null);
  // Its time is up and no page is awake: the desk ends and counts it when the new block arrives.
  const over = mirrorPlan(running(52), own, { now: T0 + 40 * MIN + 100 });
  assert.deepEqual([over.to, over.wait], [null, 2400]);
  assert.deepEqual(kinds(mirrorPlan(running(52), own, { now: T0 + 40 * MIN + 2500 })), [['Follow']]);
  const old = mirrorPlan(running(25), mirrored(40, { follow: { id: 'old', credit: 40 } }), { now });
  assert.deepEqual([old.requests[0][0].id, old.requests[0][0].replace], ['a', true]);
  assert.deepEqual(kinds(mirrorPlan(kite({ segId: 'b' }), mirrored(40), { now })), [['Reset']]);
  assert.deepEqual(kinds(mirrorPlan({ ...running(25), totalMs: null, endsAt: null }, mirrored(40), { now })), [['Reset']]);
});
test('a mirrored block keeps its worth, and the side that changed leads', () => {
  const now = T0 + 10 * MIN, key = state => deskKey(readDesk(state, true));
  const paused = mirrorPlan(kite({ state: 'paused', bankedMs: 10 * MIN }), mirrored(25), { link: mirrorLink('running'), now });
  assert.deepEqual(paused.requests, [[{ kind: 'Follow', id: 'a', end: 0, left: 900, duration: 25, rest: false, credit: 25 }]]);
  const tapped = mirrored(25, { end: 0, left: 900 });
  assert.deepEqual(mirrorPlan(running(25), tapped, { link: mirrorLink('running'), now }).command, { command: 'pause' });
  const undone = mirrorPlan(running(25), tapped, { link: mirrorLink('paused'), seen: key(tapped), now }); // Hard mode said no.
  assert.deepEqual([undone.requests[0][0].end, undone.requests[0][0].credit], [T0 + 25 * MIN, 25]);
  // Resumed there, at the same point and at another one.
  const waiting = kite({ state: 'paused', bankedMs: 10 * MIN });
  assert.deepEqual(mirrorPlan(waiting, mirrored(25), { link: mirrorLink('paused'), now }).command, { command: 'resume', endsAt: T0 + 25 * MIN });
  assert.deepEqual(mirrorPlan(waiting, mirrored(25, { end: T0 + 23 * MIN }), { link: mirrorLink('paused'), now }).command, { command: 'resume' });
  assert.deepEqual(kinds(mirrorPlan(running(25), mirrored(25, { end: T0 + 23 * MIN }), { link: mirrorLink('running'), now })), [['Follow']]);
  assert.equal(mirrorPlan(running(25), mirrored(25, { end: T0 + 25 * MIN + 900 }), { link: mirrorLink('running'), now }).to, null);
  // Reset there; reset and started again there.
  assert.deepEqual(mirrorPlan(running(25), desk(), { link: mirrorLink('running'), now }).command, { command: 'reset' });
  assert.equal(mirrorPlan(running(25), desk({ duration: 40, left: 2400, end: now + 40 * MIN }), { link: mirrorLink('running'), now }).command.minutes, 40);
  // Without a link: a pause made here wins, unless quitting made it. The desk was paused, or ran out meanwhile.
  assert.deepEqual(mirrorPlan(waiting, mirrored(25), { now }).requests[0][0].end, 0);
  assert.deepEqual(mirrorPlan(waiting, mirrored(25), { now, away: 'a' }).command, { command: 'resume', endsAt: T0 + 25 * MIN });
  assert.deepEqual(mirrorPlan(running(25), tapped, { now }).command, { command: 'pause' });
  const later = mirrorPlan(waiting, mirrored(25), { now: T0 + 30 * MIN });
  assert.deepEqual([later.requests[0][0].end, later.requests[0][0].left, later.requests[0][0].credit], [0, 900, 25]);
});
test('Finish names only a block that ran out here, however late', () => {
  const now = T0 + 25 * MIN + 50, next = patch => running(5, now - 40, { segId: 'b', kind: 'break', ...patch });
  assert.deepEqual(mirrorPlan(next({ finished: ['a'] }), mirrored(25), { link: mirrorLink('running'), now }).requests, [[{ kind: 'Finish', id: 'a' }]]);
  assert.deepEqual(kinds(mirrorPlan(next(), mirrored(25), { link: mirrorLink('running'), now })), [['Follow']]);
  const row = { id: 'a', end: T0 + 25 * MIN, credit: 25, counted: false }, ended = patch => desk({ left: 0, day: '2027-01-15', followed: [{ ...row, ...patch }] });
  assert.deepEqual(mirrorPlan(kite({ segId: 'z', finished: ['c', 'b', 'a'] }), ended(), { now }).requests, [[{ kind: 'Finish', id: 'a' }]]);
  for (const [finished, patch, refused] of [[['c'], {}], [['a'], { counted: true }], [['a'], {}, new Set(['a'])]]) assert.equal(mirrorPlan(kite({ segId: 'z', finished }), ended(patch), { now, refused }).to, null);
  // Paused there while this side ran on: the desk hears the real end first.
  const paused = mirrorPlan(next({ finished: ['a'] }), mirrored(25, { end: 0, left: 300 }), { now });
  assert.deepEqual([kinds(paused), paused.requests[0][0].end, paused.requests[0][0].credit], [[['Follow'], ['Finish']], now, 25]);
  // A moment ahead there: wait for it.
  assert.deepEqual([mirrorPlan(next({ finished: ['a'] }), mirrored(25, { end: now + 700 }), { now }).wait], [700]);
  // The page has not turned to today yet (T0 is 2027-01-15 08:00 UTC).
  assert.deepEqual(kinds(mirrorPlan(kite({ segId: 'z', finished: ['a'] }), { ...ended(), day: '2027-01-14' }, { now })), [['NextDay', 'Finish']]);
  assert.deepEqual(kinds(mirrorPlan(kite({ segId: 'z', finished: ['a'] }), { ...ended({ end: T0 - 20 * 60 * MIN }), day: '2027-01-14' }, { now })), [['Finish']]);
});
test('a mirrored block follows both sides without an echo', async t => {
  const { desk, k, sync } = await pair(t, FOLLOWS);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  k.start('focus', 52);
  await until(() => desk.state.end > 0, 'started');
  assert.deepEqual([desk.state.end, desk.state.duration, desk.state.follow.credit], [k.session.endsAt, 52, 52]);
  await wait(1100);
  desk.tapPause();
  await until(() => k.session.state === 'paused', 'paused');
  await settle();
  desk.tapStart(52);
  await until(() => k.session.state === 'running', 'resumed');
  await settle();
  k.pause(); await until(() => !desk.state.end, 'paused here');
  k.start(); await until(() => desk.state.end > 0, 'resumed here');
  desk.tapReset(52);
  await until(() => k.session.state === 'idle', 'reset');
  await settle();
  assert.deepEqual(k.commands.map(c => c.command), ['pause', 'resume', 'reset']);
  assert.deepEqual(desk.posts.flat().map(op => op.kind), ['Follow', 'Follow', 'Follow']);
  assert.deepEqual(desk.state.history, {});
});
test('minutes of a mirrored block count once, only if it ran out, also with the desk closed', async t => {
  for (const ranOut of [true, false]) await t.test(ranOut ? 'finished, and so did the break after it' : 'reset', async t => {
    const { desk, k, sync } = await pair(t, FOLLOWS);
    k.start('focus', 7, clock() - 7 * MIN + 900);
    sync.enable(true);
    await until(() => desk.state.follow, 'joined for its last second');
    Object.assign(desk.state.follow, { credit: 7 });
    await desk.close();
    await until(() => sync.status() === 'waiting', 'gone');
    await wait(1000);
    if (ranOut) { k.finish(); k.finish(); } else k.reset();
    await desk.listen();
    await until(() => !desk.state.end, 'over', 2000);
    await settle();
    assert.deepEqual([desk.state.count, desk.state.history], ranOut ? [1, { mirrored: 7 }] : [0, {}]);
  });
});
test('Hard mode puts a paused or reset desk back', async t => {
  const { desk, k, sync } = await pair(t, { ...FOLLOWS, hard: true });
  sync.session(k.session); sync.enable(true);
  k.start('focus', 52);
  for (const tap of ['tapPause', 'tapReset']) {
    await until(() => desk.state.end === k.session.endsAt, `running before ${tap}`);
    await wait(1100);
    desk[tap](52);
  }
  await until(() => desk.state.end === k.session.endsAt, 'running again');
  await settle();
  assert.deepEqual(k.commands.map(c => c.command), ['pause', 'reset']);
});
test('a tap that lands just before our write wins the race', async t => {
  const { desk, k, sync } = await pair(t, FOLLOWS);
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'connected', 'connected');
  await settle();
  desk.tapFirst = () => { desk.tapFirst = null; desk.tapStart(40, false); };
  k.start('focus', 7);
  await settle(); await settle();
  assert.equal(desk.moved, 1);
  assert.deepEqual([desk.state.duration, desk.state.follow, k.session.state], [40, undefined, 'running']); // Two blocks: both go on.
});
test('a Finish the desk refuses does not keep the next block away', async t => {
  const { desk, k, sync } = await pair(t, FOLLOWS);
  k.start('focus', 7, clock() - 7 * MIN + 400);
  sync.enable(true);
  await until(() => desk.state.follow, 'joined');
  desk.refuse = 'Finish';
  await wait(500);
  k.finish(); k.start('break', 15);
  await until(() => desk.state.follow?.id === k.session.segId, 'the break shows');
  await settle();
  // Three tries, and three more once the break had changed the desk. Then nothing until it changes again.
  assert.equal(desk.posts.flat().filter(op => op.kind === 'Finish').length, 6);
  assert.deepEqual(desk.state.followed.map(b => [b.credit, b.counted]), [[1, false]]);
});
test('a mirrored block that the desk ended first is left to end here; a counted one is never sent again', () => {
  const ended = counted => desk({ duration: 52, left: 0, followed: [{ id: 'a', end: T0 + 52 * MIN, credit: 52, counted }] });
  const almost = { link: mirrorLink('running'), now: T0 + 52 * MIN - 800 };
  assert.deepEqual(mirrorPlan(running(52), ended(false), almost), { to: null, link: mirrorLink('running'), wait: null });
  // It has longer to go here, such as after a relaunch: shown again with its old worth.
  const more = mirrorPlan(running(52), ended(false), { now: T0 + 42 * MIN });
  assert.deepEqual([more.requests[0][0].left, more.requests[0][0].credit], [600, 52]);
  assert.equal(mirrorPlan(running(52), ended(true), { now: T0 + 42 * MIN }).to, null);
});
test("a desk's own break of any length starts a break here", () => {
  const p = mirrorPlan(kite(), desk({ duration: 25, rest: true, end: T0 + 25 * MIN }));
  assert.deepEqual([p.command.kind, p.command.minutes], ['break', 25]);
});
test('a desk with other features only is worked like an older one', async t => {
  const { desk, k, sync } = await pair(t, { features: ['other'] });
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25);
  await until(() => desk.state.end > 0, 'started');
  assert.equal(desk.state.follow, undefined);
});
test('a desk that has Kitestring switched off says so, and follows any length once it is switched on', async t => {
  const { desk, k, sync, statuses } = await pair(t, { features: [] });
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'limited', 'said so');
  k.start('focus', 37); await settle();
  assert.equal(desk.state.end, 0);
  await until(() => desk.waiters.size > 0, 'waiting for changes');
  desk.features = ['follow']; // No change of the desk, and no restart of either app.
  for (const wake of desk.waiters) wake();
  await until(() => desk.state.follow, 'shown');
  assert.deepEqual([sync.status(), desk.state.end], ['connected', k.session.endsAt]);
  desk.features = [];
  await until(() => desk.waiters.size > 0, 'waiting for changes');
  for (const wake of desk.waiters) wake();
  await until(() => sync.status() === 'limited', 'switched off again');
  assert.equal(k.session.state, 'running'); // The block here is left alone.
  assert.ok(!statuses.includes('off'));
});
test('nothing passes in either direction while the desk lists timer-off', async t => {
  const { desk, k, sync, statuses } = await pair(t, { features: ['timer-off'] });
  const untouched = desk.revision;
  sync.session(k.session); sync.enable(true);
  await until(() => sync.status() === 'limited', 'said so');
  k.start('focus', 25); await settle();
  assert.equal(desk.revision, untouched);
  desk.features = ['follow'];
  await until(() => desk.state.follow, 'shown once it is on');
  assert.equal(sync.status(), 'connected');
  // Switched off while the wait for changes is still open: the next edit is held back all the same.
  await until(() => desk.waiters.size > 0, 'waiting for changes');
  desk.features = ['timer-off'];
  const before = desk.revision;
  k.pause();
  await until(() => sync.status() === 'limited', 'said so again');
  await settle();
  assert.equal(desk.revision, before);
  desk.tapStart(50, false); await settle();
  assert.deepEqual([k.session.state, k.session.totalMs], ['paused', 25 * MIN]);
  assert.ok(!statuses.includes('waiting') || statuses.indexOf('waiting') < statuses.indexOf('limited'));
});
test('a desk that cannot answer for its status is not taken for an old one', async t => {
  const { desk, k, sync } = await pair(t, { features: ['timer-off'] });
  desk.statusFails = true;
  const untouched = desk.revision;
  sync.session(k.session); sync.enable(true);
  k.start('focus', 25); await settle(); await wait(300);
  assert.deepEqual([desk.revision, sync.status()], [untouched, 'waiting']);
  desk.statusFails = false;
  await until(() => sync.status() === 'limited', 'answered');
  assert.equal(desk.revision, untouched);
});
test('writes that keep losing the race are not given up', async t => {
  const { desk, k, sync } = await pair(t, FOLLOWS);
  k.start('focus', 7, clock() - 7 * MIN + 500);
  let races = 5;
  desk.tapFirst = () => { if (races-- > 0) desk.revision++; };
  sync.enable(true);
  await until(() => desk.state.follow, 'shown after five races');
  assert.equal(desk.moved, 5);
  await wait(500);
  races = 5;
  k.finish();
  await until(() => desk.state.count === 1, 'counted after five more');
});
test('counting an old block does not hide a start made on the desk meanwhile', async t => {
  const { desk, k, sync } = await pair(t, FOLLOWS);
  k.start('focus', 7, clock() - 7 * MIN + 500);
  sync.enable(true);
  await until(() => desk.state.follow, 'joined');
  await desk.close();
  await until(() => sync.status() === 'waiting', 'gone');
  await wait(500);
  k.finish();
  desk.tapStart(40, false);
  desk.state.followed = [{ id: 'k0', end: clock(), credit: 1, counted: false }]; // The page had ended it first.
  await desk.listen();
  await until(() => k.session.state === 'running', 'the start is heard');
  assert.deepEqual([k.session.totalMs, desk.state.history], [40 * MIN, { mirrored: 1 }]);
});

// ---------- blocks that must keep their minutes ----------
const minutesOf = desk => Object.values(desk.state.history).reduce((a, b) => a + b, 0);
/** A pair with the desk closed or open at will, and the bridge restarted as by a relaunch. */
async function world(t, options = {}) {
  skew = 0; t.after(() => { skew = 0; });
  const p = await pair(t, { ...FOLLOWS, ...options }), memory = path.join(path.dirname(p.desk.file), 'memory.json');
  p.sync.stop();
  const start = () => { p.sync = createPixelSync({ file: p.desk.file, memory, request: c => p.k.request(c), retryMs: 20, log: () => {}, now: clock }); p.k.sync = p.sync; p.sync.session(p.k.session); p.sync.enable(p.on?.() ?? true); };
  Object.assign(p, { start,
    close: async () => { await p.desk.close(); if (p.on && !p.on()) return; await until(() => p.sync.status() === 'waiting', 'gone'); },
    open: async () => { await p.desk.listen(); if (p.on && !p.on()) return; await until(() => p.sync.status() === 'connected', 'back'); await settle(); },
    /** The app quits and comes back. Quitting banks the time, so a running block returns paused. */
    relaunch: () => { p.sync.stop(); p.k.sync = null; if (p.k.session.state === 'running') p.k.pause(); start(); },
    later: ms => { skew += ms; p.sync.session(p.k.session); },
  });
  t.after(() => p.sync.stop());
  start();
  await until(() => p.sync.status() === 'connected', 'connected');
  await settle();
  return p;
}
test('a Finish refused by a desk clock on hold keeps the block, and is sent again when the desk changes', async t => {
  for (const next of ['idle', 'break', 'paused there']) await t.test(next, async t => {
    const { desk, k, later } = await world(t);
    k.start('focus', 5);
    await until(() => desk.state.follow, 'shown');
    if (next === 'paused there') { await wait(1100); desk.tapPause(); k.hard = true; k.request = async () => ({ ok: false, reason: 'unavailable' }); await settle(); }
    desk.state.clockHold = true; desk.revision++;
    later(5 * MIN + 100);
    k.finish();
    if (next === 'break') k.start('break', 15);
    await settle(); await settle();
    delete desk.state.clockHold; desk.revision++;
    for (const wake of desk.waiters) wake();
    await until(() => desk.state.count === 1, 'counted');
    assert.equal(minutesOf(desk), 5);
  });
});
test('a pause made here while the desk was closed holds after a relaunch', async t => {
  for (const from of ['here', 'the desk']) await t.test(`started ${from}`, async t => {
    const w = await world(t), { desk, k } = w;
    if (from === 'here') k.start('focus', 25); else desk.tapStart(25);
    await until(() => desk.state.end && k.session.state === 'running', 'both run');
    await settle();
    await w.close();
    w.later(5 * MIN);
    k.pause();
    const { segId } = k.session;
    w.relaunch();
    await w.open();
    assert.deepEqual([k.session.state, k.session.segId, desk.state.end, desk.state.left], ['paused', segId, 0, 1200]);
  });
  await t.test('but quitting is not a pause', async t => {
    const w = await world(t), { desk, k } = w;
    k.start('focus', 25);
    await until(() => desk.state.follow, 'shown');
    w.relaunch();
    await until(() => k.session.state === 'running', 'goes on');
    assert.equal(desk.state.follow.credit, 25);
  });
});
test("a desk's own block whose end has passed is finished, never reset", async t => {
  for (const state of ['ended early here', 'paused by the sleep']) await t.test(state, async t => {
    const w = await world(t), { desk, k } = w;
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    await settle();
    if (state === 'paused by the sleep') { k.pause = () => k.sync.session(k.session = { ...k.session, state: 'paused', bankedMs: 20 * MIN, startedAt: null, endsAt: null }); await w.close(); }
    else { await w.close(); }
    skew += 40 * MIN;
    if (state === 'paused by the sleep') k.pause(); else k.reset();
    await w.open();
    await until(() => desk.state.count === 1, 'counted');
    k.reset();
    await settle();
    assert.equal(minutesOf(desk), 25);
  });
});
test("a desk's own block that went on here while the desk was closed keeps its full worth, once", async t => {
  for (const [relaunched, restarted] of [[false, false], [true, false], [false, true]]) await t.test(`${relaunched} ${restarted}`, async t => {
    const w = await world(t), { desk, k } = w;
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    w.later(20 * MIN);
    desk.tapPause();
    await until(() => k.session.state === 'paused', 'paused');
    await settle();
    await w.close();
    if (relaunched) w.relaunch();
    k.start();
    w.later(2 * MIN);
    await w.open();
    if (restarted) { await w.close(); await w.open(); }
    await until(() => desk.state.end, 'shown again');
    assert.ok(Math.abs(desk.state.end - k.session.endsAt) < 2000);
    w.later(3 * MIN + 1000);
    k.finish();
    await until(() => desk.state.count === 1, 'counted');
    await settle();
    assert.equal(minutesOf(desk), 25);
  });
});
test("a desk's own block finished here while the desk was closed counts in full there", async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  w.later(20 * MIN);
  desk.tapPause();
  await until(() => k.session.state === 'paused', 'paused');
  await settle();
  await w.close();
  k.start();
  w.later(5 * MIN + 1000);
  k.finish();
  desk.state.clockHold = true;
  await w.open();
  assert.equal(minutesOf(desk), 0);
  delete desk.state.clockHold; desk.revision++;
  for (const wake of desk.waiters) wake();
  await until(() => desk.state.count === 1, 'counted');
  await settle();
  assert.equal(minutesOf(desk), 25);
});
test('a Hard mode block keeps its full worth after a reset on the desk', async t => {
  for (const from of ['here', 'the desk']) await t.test(`started ${from}`, async t => {
    const w = await world(t, { hard: true }), { desk, k } = w;
    if (from === 'here') k.start('focus', 52); else desk.tapStart(52, false);
    await until(() => desk.state.end && k.session.state === 'running', 'both run');
    await settle();
    w.later(40 * MIN);
    desk.tapReset(52);
    await until(() => desk.state.end, 'back');
    w.later(12 * MIN + 1000);
    k.finish();
    await until(() => desk.state.count === 1, 'counted');
    assert.equal(minutesOf(desk), 52);
  });
});
test('small rules that keep the minutes', () => {
  const now = T0 + 10 * MIN, key = state => deskKey(readDesk(state, true)), ownLink = (patch = {}) => ({ seg: 'a', phase: 'running', minutes: 25, end: T0 + 25 * MIN, ...patch });
  const step = (session, state, own = {}, at = now, follows = true) => decide({ link: null, seen: null, refused: new Set(), ...own }, readSession(session), readDesk(state, follows, 0), at);
  const runs = desk({ end: T0 + 25 * MIN }), paused = desk({ left: 900 }), next = running(7, now, { segId: 'b', finished: ['a'] });
  // The block the desk will not count yet is replaced only when its time is up, for then the desk keeps it.
  assert.equal(step(next, mirrored(25, { end: 0, left: 900 }), { refused: new Set(['a']) }).to, null);
  assert.deepEqual(kinds(step(next, mirrored(25, { end: now - 50 }), { refused: new Set(['a']) })), [['Follow']]);
  // On an older desk only a block begun there is its own: one begun here and reset here is reset there.
  const late = T0 + 26 * MIN;
  assert.deepEqual(kinds(step(kite({ segId: 'b' }), runs, { link: ownLink() }, late, false)), [['Reset']]);
  assert.deepEqual(kinds(step(kite({ segId: 'b' }), runs, { link: ownLink({ owned: true }) }, late, false)), [['SampleClock', 'Finish']]);
  // After a relaunch the desk may show something else by now.
  assert.equal(step(kite({ segId: 'b' }), paused, { link: ownLink(), was: 'other' }).to, null);
  assert.deepEqual(kinds(step(kite({ segId: 'b' }), paused, { link: ownLink(), was: key(paused) })), [['Reset']]);
  // Quitting paused it here and the desk went on; a pause by hand is passed on.
  const waiting = kite({ state: 'paused', bankedMs: 5 * MIN });
  assert.equal(step(waiting, runs, { link: ownLink(), away: 'a' }).command.command, 'start');
  assert.deepEqual(kinds(step(waiting, runs, { link: ownLink() })), [['Pause']]);
  // Paused and resumed here while the desk was closed: the ends differ now, and the desk follows with the full worth.
  const moved = step(running(25, T0 + 3 * MIN), runs, { link: ownLink(), seen: key(runs), worth: { seg: 'a', credit: 25 } });
  assert.deepEqual(moved.requests.map(([op]) => [op.end, op.left, op.credit, op.replace]), [[0, 1500, 25, true], [T0 + 28 * MIN, 1080, 25, undefined]]);
  // A block joined late is shorter here than what it is worth there.
  assert.deepEqual(step(running(20), desk(), { worth: { seg: 'a', credit: 25 } }).requests.map(([op]) => [op.duration, op.left, op.credit]), [[25, 1500, 25], [25, 600, 25]]);
  // First contact: a block paused here is not swept away by one that runs there.
  assert.equal(step(waiting, runs).to, null);
  assert.equal(step(kite(), runs).command.command, 'start');
});
test('an older desk counts its own block too, if its time ran out while it was closed', async t => {
  const w = await world(t, { features: undefined }), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await w.close();
  skew += 40 * MIN;
  k.reset();
  await w.open();
  await until(() => desk.state.count === 1, 'counted');
  assert.equal(minutesOf(desk), 25);
});
test('a block the desk has counted by itself is not counted again when it goes on here', async t => {
  for (const relaunched of [false, true]) await t.test(`relaunched ${relaunched}`, async t => {
    const w = await world(t), { desk, k } = w;
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    await settle();
    await w.close();
    w.later(20 * MIN);
    k.pause();
    skew += 10 * MIN;
    assert.ok(desk.apply([{ kind: 'SampleClock', value: clock() }, { kind: 'Finish', day: 'day', end: 0, left: 0, duration: 25, rest: false, localSelected: false }]));
    await w.open();
    if (relaunched) { w.relaunch(); await until(() => w.sync.status() === 'connected', 'back'); await settle(); }
    k.start();
    await settle();
    w.later(5 * MIN + 100);
    k.finish();
    await settle(); await settle();
    assert.equal(minutesOf(desk), 25);
  });
});
test('a pause by hand after a relaunch counts as one', async t => {
  const w = await world(t), { desk, k } = w;
  k.start('focus', 25);
  await until(() => desk.state.follow, 'shown');
  await settle();
  await w.close();
  w.relaunch();
  k.start(); w.later(MIN); k.pause();
  await w.open();
  assert.deepEqual([k.session.state, desk.state.end], ['paused', 0]);
});
test('if the second of two edits fails, the block is not paused here', async t => {
  const w = await world(t, { hard: false }), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  w.later(20 * MIN);
  desk.tapPause();
  await until(() => k.session.state === 'paused', 'paused');
  await settle(); await w.close();
  k.start(); w.later(2 * MIN);
  const { apply } = desk; let failed = false;
  desk.apply = edits => { if (!failed && edits[0].kind === 'Follow' && edits[0].end) { failed = true; return false; } return apply(edits); };
  await w.open();
  await until(() => desk.state.end, 'shown');
  assert.deepEqual([failed, k.session.state, desk.state.follow.credit], [true, 'running', 25]);
});
test('the memory is private, survives damage, and drops the link when the sync is switched off', async t => {
  const w = await world(t), { desk, k } = w, file = path.join(path.dirname(desk.file), 'memory.json');
  k.start('focus', 52);
  await until(() => desk.state.follow, 'shown');
  await settle();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([saved.seg, saved.phase, saved.link.mirror, saved.worth], [k.session.segId, 'running', true, { seg: k.session.segId, credit: 52, base: null }]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  w.sync.enable(false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...saved, link: null, seen: null });
  w.sync.enable(true);
  for (const bad of ['', '[]', 'null', '{"seg":1}', '{"seg":"a","phase":"running","link":{"seg":"a","phase":"x"},"worth":{"seg":"a","credit":-1}}']) {
    fs.writeFileSync(file, bad);
    w.relaunch();
    await until(() => w.sync.status() === 'connected', `connected after ${bad}`);
  }
});
/** The desk page ends its own block when its time is up. */
const pageEnds = desk => assert.ok(desk.apply([{ kind: 'SampleClock', value: clock() }, { kind: 'Finish', day: 'day', end: 0, left: 0, duration: desk.state.duration, rest: false, localSelected: false }]));
test("a block of the desk that ended there while the two were apart is not counted again here", async t => {
  for (const apart of ['quit', 'switched off']) for (const next of ['nothing', 'reset', 'another block', 'paused block']) await t.test(`${apart}, then ${next}`, async t => {
    const w = await world(t), { desk, k } = w;
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    await settle();
    skew += 5 * MIN;
    if (apart === 'quit') { k.sync.stop(); k.sync = null; } else k.sync.enable(false);
    k.pause();
    skew += 20 * MIN + 100;
    pageEnds(desk);
    if (next !== 'nothing') desk.tapReset(50);
    if (next === 'another block' || next === 'paused block') desk.tapStart(50);
    if (next === 'paused block') { skew += 2 * MIN; desk.tapPause(); }
    if (apart === 'quit') w.start(); else k.sync.enable(true);
    await until(() => k.sync.status() === 'connected', 'back');
    await settle();
    if (k.session.state === 'paused') k.start();
    await settle();
    for (let i = 0; i < 3 && k.session.state === 'running'; i++) { skew = k.session.endsAt - Date.now() + 50; k.finish(); await settle(); }
    if (desk.state.end && !desk.state.follow) { skew = Math.max(skew, desk.state.end - Date.now() + 100); pageEnds(desk); }
    const total = Object.values(desk.state.history).reduce((a, b) => a + b, 0);
    assert.equal(total, next === 'another block' ? 75 : 25);
  });
});
test('a block of the desk paused there and finished here while the two were apart counts once', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await settle();
  k.sync.enable(false);
  skew += 5 * MIN;
  desk.tapPause();
  skew += 20 * MIN + 100;
  k.finish();
  k.sync.enable(true);
  await until(() => desk.state.count === 1, 'counted');
  await settle();
  assert.equal(minutesOf(desk), 25);
});
test('switching the sync on leaves blocks alone that are not the one both sides had', async t => {
  const apart = async (t, mine, ops) => {
    const w = await world(t), { desk, k } = w;
    if (mine) { k.start('focus', 50); await until(() => desk.state.follow, 'shown'); } else { desk.tapStart(25); await until(() => k.session.state === 'running', 'joined'); }
    await settle();
    skew += 5 * MIN;
    k.sync.enable(false);
    const { segId } = k.session;
    ops(w);
    k.sync.enable(true);
    await until(() => k.sync.status() === 'connected', 'back');
    await settle();
    assert.equal(k.session.segId, segId);
    return w;
  };
  await t.test('another block on the desk, a block of this app still running here', async t => {
    const { desk, k } = await apart(t, true, ({ desk }) => { desk.tapReset(25); desk.tapStart(25); skew += 10 * MIN; });
    assert.deepEqual([k.session.state, !!desk.state.end, desk.state.follow], ['running', true, undefined]);
  });
  await t.test('the desk was only reset', async t => {
    const { desk, k } = await apart(t, true, ({ desk }) => { desk.tapReset(25); skew += 10 * MIN; });
    assert.deepEqual([k.session.state, desk.state.follow?.id], ['running', k.session.segId]);
  });
  await t.test('a new block of the same length on the desk, the old one paused here', async t => {
    let end;
    const { desk, k } = await apart(t, false, ({ desk, k }) => { k.pause(); desk.tapReset(25); skew += 24 * 60 * MIN; desk.tapStart(25); end = desk.state.end; });
    assert.deepEqual([k.session.state, desk.state.end], ['paused', end]);
    k.start(); // Two different blocks: neither is moved.
    await settle();
    assert.deepEqual([k.session.state, desk.state.end], ['running', end]);
  });
});
test('a block of the desk paused here is still known after the sync was off', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await settle();
  skew += 5 * MIN;
  k.pause();
  await until(() => !desk.state.end, 'paused there');
  await settle();
  k.sync.enable(false);
  k.start();
  skew = k.session.endsAt - Date.now() + 50; k.finish();
  k.sync.enable(true);
  await until(() => minutesOf(desk) === 25, 'counted');
});
test('a longer block that ran out on the desk while apart is not taken for the one here', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await settle();
  skew += 5 * MIN;
  k.pause();
  await until(() => !desk.state.end, 'paused there');
  await settle();
  k.sync.enable(false);
  desk.tapReset(50); desk.tapStart(50);
  skew += 50 * MIN + 100; pageEnds(desk);
  k.sync.enable(true);
  await until(() => k.sync.status() === 'connected', 'back');
  await settle();
  k.start();
  await settle();
  skew = k.session.endsAt - Date.now() + 50; k.finish();
  await until(() => minutesOf(desk) === 75, 'counted');
});
test('a block resumed at another moment on each side counts once, also with no page awake', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await settle();
  skew += 5 * MIN;
  k.pause();
  await until(() => !desk.state.end, 'paused there');
  await settle();
  k.sync.enable(false);
  desk.tapStart(25);
  skew += 3 * MIN;
  k.start();
  k.sync.enable(true);
  await until(() => k.sync.status() === 'connected', 'back');
  await settle();
  skew = desk.state.end - Date.now() + 5000; // Its time is up and nobody ends it.
  k.sync.session(k.session);
  await settle();
  skew = k.session.endsAt - Date.now() + 50; k.finish();
  await settle();
  assert.equal(minutesOf(desk), 25);
});
test('minutes that reach the desk from elsewhere are not taken for the block here', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25);
  await until(() => k.session.state === 'running', 'joined');
  await settle();
  desk.state.history.elsewhere = 30;
  assert.ok(desk.apply([{ kind: 'SampleClock', value: clock() }]));
  await settle();
  await w.close();
  k.pause(); skew += 2 * MIN; k.start();
  await w.open();
  skew = k.session.endsAt - Date.now() + 50; k.finish();
  await until(() => minutesOf(desk) === 55, 'counted');
});
test('a mirrored block the desk forgets is not taken for minutes of the block here', async t => {
  // The desk keeps its last 16 mirrored blocks. Its Kindle can add one that ran out there, and the oldest is dropped.
  for (const relaunched of [false, true]) await t.test(`relaunched ${relaunched}`, async t => {
    const w = await world(t), { desk, k } = w;
    desk.state.followed = Array.from({ length: 16 }, (_, i) => ({ id: `old${i}`, end: clock() - (20 - i) * MIN, credit: 25, counted: true }));
    desk.state.history.mirrored = 16 * 25;
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    await settle();
    await w.close();
    w.later(5 * MIN);
    k.pause();
    desk.tapReset(50); // Given up there, so it is not counted there.
    desk.state.followed = [...desk.state.followed.slice(1), { id: 'late', end: clock(), credit: 25, counted: false }];
    desk.revision++;
    skew += 30 * MIN;
    if (relaunched) w.relaunch();
    await w.open();
    k.start();
    await settle();
    skew = k.session.endsAt - Date.now() + 50; k.finish();
    await settle(); await settle();
    assert.equal(minutesOf(desk) - 16 * 25, 25);
  });
});
test('a pause made before an update reaches the block both sides had', async t => {
  for (const moved of [false, true]) await t.test(`the desk moved on: ${moved}`, async t => {
    const w = await world(t), { desk, k } = w, file = path.join(path.dirname(desk.file), 'memory.json');
    desk.tapStart(25);
    await until(() => k.session.state === 'running', 'joined');
    await settle();
    await w.close();
    w.later(5 * MIN);
    k.pause();
    w.sync.stop(); k.sync = null;
    // KiteString 1.1.0 saved only the block and its minutes.
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...saved, worth: { seg: saved.worth.seg, credit: saved.worth.credit } }));
    if (moved) { desk.tapReset(25); skew += MIN; desk.tapStart(25); }
    const { end } = desk.state;
    w.start();
    await w.open();
    assert.deepEqual([k.session.state, desk.state.end, desk.state.left], moved ? ['paused', end, 1500] : ['paused', 0, 1200]);
    if (moved) return;
    k.start();
    await until(() => desk.state.end, 'resumed there');
    skew = k.session.endsAt - Date.now() + 3000; k.finish(); // No desk page is awake to end it.
    await until(() => minutesOf(desk) === 25, 'counted');
    await settle();
    assert.equal(minutesOf(desk), 25);
  });
});
const readMem = d => JSON.parse(fs.readFileSync(path.join(path.dirname(d.file), 'memory.json'), 'utf8'));
const writeMem = (d, m) => fs.writeFileSync(path.join(path.dirname(d.file), 'memory.json'), JSON.stringify(m));
test('a shared block that a restored desk has counted is not counted again', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25); await until(() => k.session.state === 'running', 'joined'); await settle();
  w.later(2 * MIN); k.pause(); await settle(); await settle();
  assert.equal(desk.state.end, 0);
  const backup = structuredClone(desk.state);
  desk.state.followed = [{ id: 'prior', end: clock() - MIN, credit: 25, counted: true }]; desk.state.history.mirrored = 25; desk.revision++; for (const x of [...desk.waiters]) x();
  await settle(); await settle();
  k.sync.enable(false); await settle();
  desk.state = backup; desk.revision++;
  desk.tapStart(25); skew += 23 * MIN + 100; pageEnds(desk); desk.tapReset(50);
  k.sync.enable(true); await until(() => k.sync.status() === 'connected', 'on'); await settle();
  k.start(); await settle(); skew = k.session.endsAt - Date.now() + 50; k.finish(); await settle(); await settle();
  assert.equal(minutesOf(desk), 25);
});
test('a mirrored block that a restore removed is not taken for a dropped one once the list is full', async t => {
  const w = await world(t), { desk, k } = w;
  const row = (id, ago) => ({ id, end: clock() - ago * MIN, credit: 25, counted: true });
  desk.state.followed = Array.from({ length: 15 }, (_, i) => row(`old${i}`, 40 - i)); desk.state.history.mirrored = 15 * 25;
  desk.tapStart(25); await until(() => k.session.state === 'running', 'joined'); await settle();
  w.later(2 * MIN); k.pause(); await settle(); await settle();
  const backup = structuredClone(desk.state);
  desk.state.followed.push(row('prior', 1)); desk.state.history.mirrored += 25; desk.revision++; for (const x of [...desk.waiters]) x();
  await settle(); await settle();
  k.sync.enable(false); await settle();
  desk.state = backup; desk.revision++;
  desk.tapStart(25); skew += 23 * MIN + 100; pageEnds(desk); desk.tapReset(50);
  desk.state.followed.push({ ...row('late', 0), counted: false }); desk.revision++;
  k.sync.enable(true); await until(() => k.sync.status() === 'connected', 'on'); await settle();
  k.start(); await settle(); skew = k.session.endsAt - Date.now() + 50; k.finish(); await settle(); await settle();
  assert.equal(minutesOf(desk), 16 * 25);
});
test('a shared block that ran out there counts once when the desk is then set to a shorter length', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(50); await until(() => k.session.state === 'running', 'joined'); await settle();
  k.sync.enable(false); await settle();
  skew += 5 * MIN; k.pause();
  skew += 45 * MIN + 100; pageEnds(desk); desk.tapReset(25);
  k.sync.enable(true); await until(() => k.sync.status() === 'connected', 'on'); await settle();
  k.start(); await settle(); skew = k.session.endsAt - Date.now() + 50; k.finish(); await settle(); await settle();
  assert.equal(minutesOf(desk), 50);
});
test('a pause made before an update survives a launch without the desk', async t => {
  const w = await world(t), { desk, k } = w;
  desk.tapStart(25); await until(() => k.session.state === 'running', 'joined'); await settle();
  await w.close(); w.later(5 * MIN); k.pause(); w.sync.stop(); k.sync = null;
  const m = readMem(desk); writeMem(desk, { ...m, worth: { seg: m.worth.seg, credit: m.worth.credit } });
  w.start(); await settle(); w.sync.stop(); k.sync = null;
  w.start(); await w.open();
  assert.deepEqual([k.session.state, desk.state.end, desk.state.left], ['paused', 0, 1200]);
});
// Each takes about four seconds. KS_SEEDS=from-to runs others, such as 1-120.
const [fromSeed, toSeed] = (process.env.KS_SEEDS ?? '1-4').split('-').map(Number);
test('random taps, restarts, relaunches, sleeps and clock holds lose and double no minutes', async t => {
  for (let seed = fromSeed; seed <= toSeed; seed++) await t.test(`seed ${seed}`, async t => {
    let x = seed * 2654435761 >>> 0;
    const random = n => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
    const w = await world(t, { hard: random(4) === 0 }), { desk, k } = w, story = [], quick = () => wait(70);
    const page = random(3) > 0; // Whether a desk page is awake to finish blocks.
    const origin = new Map(), finished = new Set(), worth = new Map(), counted = new Map(), minutes = new Map();
    // Set aside on the desk while apart, or paused or resumed there with the sync off, a block may no longer be known as the same one.
    const apart = new Set(); let on = true, gone = false, open = true, own = null, serial = 0, sleeping = false;
    w.on = () => on && !gone;
    const ownSum = s => Object.entries(s.history).reduce((sum, [key, v]) => key === 'mirrored' ? sum : sum + v, 0);
    const { apply } = desk, { request, finish } = k;
    desk.apply = edits => {
      const before = ownSum(desk.state), block = own, ok = apply(edits);
      if (ok && ownSum(desk.state) > before) counted.set(block, (counted.get(block) ?? 0) + ownSum(desk.state) - before);
      for (const op of edits) if (ok && op.kind === 'Follow' && !worth.has(origin.get(op.id))) worth.set(origin.get(op.id), op.rest ? 0 : Math.ceil(op.left / 60));
      return ok;
    };
    const began = (id, from) => origin.set(id, from);
    k.request = async command => { const was = k.session.segId, answer = await request(command); if (answer.ok && command.command === 'start' && k.session.segId !== was || command.command === 'start' && answer.ok) began(k.session.segId, own); return answer; };
    const done = () => { finished.add(origin.get(k.session.segId)); finish(); };
    const news = () => { desk.revision++; for (const wake of [...desk.waiters]) wake(); };
    const advance = ms => {
      if (!sleeping && k.session.state === 'running') ms = Math.min(ms, Math.max(0, k.session.endsAt - clock()) + 50);
      const asleepAt = clock();
      skew += ms;
      if (k.session.state === 'running' && sleeping && k.session.endsAt > asleepAt) k.sync.session(k.session = { ...k.session, state: 'paused', bankedMs: k.session.bankedMs + asleepAt - k.session.startedAt, startedAt: null, endsAt: null });
      else if (k.session.state === 'running' && k.session.endsAt <= clock()) done();
      k.sync?.session(k.session);
    };
    const turnPage = () => { const s = desk.state; if (page && open && s.end && s.end <= clock() && !s.clockHold) desk.apply([{ kind: 'SampleClock', value: clock() }, { kind: 'Finish', day: s.follow || s.rest ? '' : 'day', end: 0, left: 0, duration: s.duration, rest: s.rest, localSelected: false }]); };
    const acts = {
      start: () => { if (gone || k.session.state !== 'idle') return false; const rest = random(5) === 0, n = [5, 7, 25, 52, 90][random(5)]; k.start(rest ? 'break' : 'focus', n); began(k.session.segId, k.session.segId); minutes.set(k.session.segId, rest ? 0 : n); return n; },
      pause: () => { if (!gone && k.session.state === 'running' && !k.hard) k.pause(); else return false; },
      resume: () => { if (!gone && k.session.state === 'paused') k.start(); else return false; },
      reset: () => { if (!gone && k.session.state !== 'idle' && !(k.hard && k.session.state === 'running')) k.reset(); else return false; },
      deskTap: () => {
        const s = desk.state;
        if (!open || s.clockHold) return false;
        if (!on && own && (s.end || (s.left && s.left < s.duration * 60))) apart.add(own);
        if (s.end > clock()) { if (s.end - clock() < (s.left - 1) * 1000) return desk.tapPause() ?? 'pause'; return false; }
        if (s.end) return false;
        if (s.left && s.left < s.duration * 60) { desk.tapStart(s.duration, s.rest); return 'resume'; }
        own = `own${++serial}`; const n = [7, 25, 40][random(3)]; minutes.set(own, n); desk.tapStart(n, false); return n;
      },
      deskReset: () => { if (!open || desk.state.clockHold || !(desk.state.end > clock() || (!desk.state.end && desk.state.left))) return false; const again = k.hard && k.session.state === 'running'; if (!on || gone) apart.add(desk.state.follow ? origin.get(desk.state.follow.id) : own); if (!again) own = null; desk.apply([{ kind: 'Reset', day: '', end: 0, left: desk.state.duration * 60, duration: desk.state.duration, rest: desk.state.rest, localSelected: true }]); },
      time: () => { const n = 1 + random(20); advance(n * MIN); return n; },
      sleep: () => { sleeping = true; const n = 1 + random(60); advance(n * MIN); sleeping = false; return n; },
      desk: async () => { if (open) await w.close(); else await w.open(); open = !open; return open ? 'open' : 'closed'; },
      relaunch: () => { if (gone) return false; w.relaunch(); },
      quit: () => { if (!on || gone) return false; gone = true; k.sync.stop(); k.sync = null; if (k.session.state === 'running') k.pause(); },
      back: () => { if (!gone) return false; gone = false; w.start(); },
      toggle: async () => { if (gone) return false; on = !on; k.sync.enable(on); if (on && open) { await until(() => k.sync.status() === 'connected', 'on'); await settle(); } return on ? 'on' : 'off'; },
      hold: () => { if (desk.state.clockHold) delete desk.state.clockHold; else if (random(3) === 0) desk.state.clockHold = true; else return false; news(); return !!desk.state.clockHold; },
    };
    const check = () => {
      const { state, follow, end } = { state: k.session.state, ...desk.state };
      if (!on || gone || !open || desk.state.clockHold) return;
      if (!follow && own && !apart.has(own) && origin.get(k.session.segId) === own && !counted.has(own) && !(end && end <= clock())) { // The desk's own block, joined here.
        if (state === 'paused') assert.equal(end, 0, 'paused here, its own runs there');
        if (state === 'running') assert.ok(end && Math.abs(end - k.session.endsAt) <= 5000, 'its own is not in step');
      }
      if (!follow) return;
      const same = follow.id === k.session.segId;
      if (same && state === 'running' && end > clock()) assert.ok(Math.abs(end - k.session.endsAt) <= 5000, `ends ${(end - k.session.endsAt) / 1000} s apart`);
      if (same && state === 'running') assert.ok(end, 'runs here, paused there');
      if (same && state === 'paused') assert.equal(end, 0, 'paused here, runs there');
      if (!same) assert.fail('shows a block that is over');
    };
    try {
      const names = 'start start pause resume resume reset deskTap deskTap deskTap deskReset time time sleep desk desk desk relaunch relaunch hold hold toggle toggle toggle quit back back'.split(' ');
      for (let i = 0, tries = 0; i < 18 && tries < 400; tries++) {
        const name = names[random(names.length)], told = await acts[name]();
        if (told === false) continue; // Nothing to do just now.
        i++;
        story.push(`${name} ${told ?? ''}`);
        await quick();
        if (random(2)) { turnPage(); await quick(); }
        if (!['pause', 'resume', 'start', 'deskTap'].includes(name) || random(2)) advance(3000); // Else the next one comes at once.
        await quick();
        check();
      }
      delete desk.state.clockHold; news();
      if (gone) { gone = false; on = true; w.start(); }
      if (!on) { on = true; k.sync.enable(true); }
      if (!open) { await w.open(); open = true; }
      for (let i = 0; i < 4; i++) { advance(95 * MIN); await quick(); turnPage(); await quick(); }
      await settle();
      check();
      for (const from of new Set([...origin.values(), ...minutes.keys()])) {
        const rows = (desk.state.followed ?? []).filter(b => b.counted && origin.get(b.id) === from).reduce((sum, b) => sum + b.credit, 0);
        const total = rows + (counted.get(from) ?? 0), full = minutes.get(from), mine = !from.startsWith('own');
        if (apart.has(from)) assert.ok(total === 0 || total === (mine ? worth.get(from) : full), `${from} set aside there: ${total}`);
        else if (finished.has(from)) assert.equal(total, mine ? worth.get(from) ?? 0 : full, `${from} finished: ${total}`);
        else assert.ok(total === 0 || (!mine && total === full), `${from} not finished: ${total}`);
      }
    } catch (error) { t.diagnostic(`${error.message.split("\n")[0]}: ${story.join(', ')}; page ${page}, hard ${k.hard}, desk ${JSON.stringify(desk.state)}, here ${JSON.stringify(k.session)}`); throw error; }
  });
});
