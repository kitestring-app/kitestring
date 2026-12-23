const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createControl, validCommand, validSession, validControlResult, describe, MAX_LINE, MAX_CLIENTS } = require('../control.cjs');

const SESSION = { segId: 'seg-1', kind: 'focus', segment: 'focus', state: 'running', totalMs: 1_500_000, endsAt: 2_500_000, startedAt: 1_000_000,
  bankedMs: 0, finished: ['seg-0'], hardLocked: false, mode: 'pomodoro', task: { id: 't1', title: 'Write' } };

/** Short folder: a macOS socket path may use at most 103 bytes. */
async function setup(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ks-'));
  const file = path.join(dir, 'control.sock');
  const state = { session: SESSION, commands: [], logs: [] };
  const control = createControl({ file, session: () => state.session, now: () => 1_060_000, log: line => state.logs.push(line),
    request: async command => { state.commands.push(command); return state.reply ? state.reply(command) : { ok: true, session: state.session }; }, ...options });
  t.after(async () => { await control.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, file, state, control };
}
async function client(t, file) {
  const socket = net.createConnection(file);
  const lines = [], waiting = [];
  let text = '';
  socket.setEncoding('utf8');
  socket.on('data', chunk => { text += chunk; const parts = text.split('\n'); text = parts.pop();
    for (const part of parts) { const value = JSON.parse(part); if (waiting.length) waiting.shift()(value); else lines.push(value); } });
  socket.on('error', () => {});
  const closed = new Promise(resolve => socket.on('close', resolve));
  await new Promise((resolve, reject) => { socket.on('connect', resolve); socket.on('error', reject); });
  t.after(() => socket.destroy());
  const next = () => lines.length ? Promise.resolve(lines.shift()) : new Promise(resolve => waiting.push(resolve));
  return { socket, next, closed, ask: value => { socket.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`); return next(); } };
}

test('the socket is private to this user, replaces a stale one and disappears on close', async t => {
  const { file, control } = await setup(t);
  const stale = net.createServer().listen(file);
  await new Promise(resolve => stale.on('listening', resolve));
  const umask = process.umask();
  assert.equal(await control.start(), true);
  assert.equal(process.umask(), umask);
  assert.equal(fs.lstatSync(file).mode & 0o777, 0o600);
  await control.close();
  assert.equal(fs.existsSync(file), false);
  stale.close();
});
test('it never removes a file or link that is not its own socket, and refuses a path that is too long', async t => {
  const { dir, file, control, state } = await setup(t);
  fs.writeFileSync(file, 'keep');
  assert.equal(await control.start(), false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
  fs.unlinkSync(file); fs.symlinkSync(path.join(dir, 'elsewhere'), file);
  assert.equal(await control.start(), false);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.equal(await createControl({ file: path.join(dir, 'x'.repeat(100)), session: () => null, log: line => state.logs.push(line) }).start(), false);
  assert.equal(state.logs.length, 3);
});
test('status reports the block with times for this moment, and commands carry their answer', async t => {
  const { file, control, state } = await setup(t);
  await control.start();
  const c = await client(t, file);
  const status = await c.ask({ id: 'a', command: 'status' });
  assert.equal(status.id, 'a');
  assert.deepEqual([status.session.state, status.session.elapsedMs, status.session.remainingMs, status.session.endsAt, status.session.task.title], ['running', 60_000, 1_440_000, 2_500_000, 'Write']);
  assert.equal('bankedMs' in status.session || 'finished' in status.session, false);
  state.reply = () => ({ ok: false, reason: 'hard-mode', message: 'Hard mode: this block runs to the end', session: SESSION });
  const refused = await c.ask({ id: 2, command: 'pause' });
  assert.deepEqual([refused.id, refused.ok, refused.reason, refused.session.state], [2, false, 'hard-mode', 'running']);
  assert.deepEqual(state.commands, [{ command: 'pause' }]);
  state.reply = () => ({ ok: false, reason: 'unavailable' }); // The page never answered.
  assert.equal((await c.ask({ command: 'pause' })).reason, 'unavailable');
});
test('watchers hear every change and others do not', async t => {
  const { file, control, state } = await setup(t);
  await control.start();
  const watcher = await client(t, file), other = await client(t, file);
  assert.equal((await watcher.ask({ command: 'watch' })).ok, true);
  await other.ask({ command: 'status' });
  state.session = { ...SESSION, state: 'paused', startedAt: null, endsAt: null, bankedMs: 60_000 };
  control.changed();
  const event = await watcher.next();
  assert.deepEqual([event.event, event.session.state, event.session.remainingMs], ['session', 'paused', 1_440_000]);
  assert.equal((await other.ask({ id: 9, command: 'status' })).id, 9);
  state.session = null;
  control.changed();
  assert.equal((await watcher.next()).session, null);
});
test('bad, unknown, internal and oversized requests never reach the timer', async t => {
  const { file, control, state } = await setup(t);
  await control.start();
  const c = await client(t, file);
  for (const line of ['nonsense', '[]', '{"id":{},"command":"pause"}', '{"command":"endHardSession"}', '{"command":"pause","extra":1}',
    '{"command":"start","kind":"focus","minutes":25,"endsAt":5}', '{"command":"resume","endsAt":5}', '{"command":"status","x":1}']) {
    assert.equal((await c.ask(line)).reason, 'invalid-command', line);
  }
  const big = await c.ask('x'.repeat(MAX_LINE + 1));
  assert.equal(big.reason, 'too-large');
  await c.closed;
  assert.deepEqual(state.commands, []);
});
test('the number of clients is bounded', async t => {
  const { file, control } = await setup(t);
  await control.start();
  const all = [];
  for (let i = 0; i < MAX_CLIENTS; i++) { all.push(await client(t, file)); await all[i].ask({ command: 'status' }); }
  await (await client(t, file)).closed;
  assert.equal((await all[0].ask({ command: 'status' })).ok, true);
});
test('a client that closes its side after asking still gets every answer', { timeout: 5000 }, async t => {
  const { file, control, state } = await setup(t);
  await control.start();
  state.reply = async () => { await new Promise(resolve => setTimeout(resolve, 60)); return { ok: true, session: SESSION }; };
  const c = await client(t, file);
  c.socket.end('{"id":1,"command":"pause"}\n{"id":2,"command":"status"}\n');
  assert.deepEqual([(await c.next()).id, (await c.next()).id], [2, 1]);
  await c.closed;
});
test('idle clients make room for others; a watcher may stay quiet', { timeout: 5000 }, async t => {
  const { file, control } = await setup(t, { idleMs: 80 });
  await control.start();
  const watcher = await client(t, file);
  await watcher.ask({ command: 'watch' });
  const idle = [];
  for (let i = 1; i < MAX_CLIENTS; i++) idle.push(await client(t, file));
  await Promise.all(idle.map(c => c.closed));
  assert.equal((await (await client(t, file)).ask({ command: 'status' })).ok, true);
  assert.equal((await watcher.ask({ id: 5, command: 'status' })).id, 5);
});
test('command, session and result checks', () => {
  for (const good of [{ command: 'start' }, { command: 'start', kind: 'break', minutes: 5 }, { command: 'start', kind: 'focus', minutes: 600, replace: true, endsAt: 1 },
    { command: 'resume', endsAt: 1 }, { command: 'add-task', title: 'x' }, { command: 'complete-task' }]) assert.equal(validCommand(good), true, JSON.stringify(good));
  for (const bad of [null, 'pause', {}, { command: 'toString' }, { command: 'start', kind: 'focus' }, { command: 'start', minutes: 5 }, { command: 'start', replace: true },
    { command: 'start', kind: 'focus', minutes: 0 }, { command: 'start', kind: 'focus', minutes: 1.5 }, { command: 'start', kind: 'focus', minutes: 601 },
    { command: 'add-task' }, { command: 'add-task', title: ' ' }, { command: 'add-task', title: 'x'.repeat(201) }]) assert.equal(validCommand(bad), false, JSON.stringify(bad));
  assert.equal(validSession(SESSION), true);
  for (const bad of [null, { ...SESSION, extra: 1 }, { ...SESSION, segId: '' }, { ...SESSION, totalMs: NaN }, { ...SESSION, task: { id: 't' } }, { ...SESSION, state: 'x' }]) assert.equal(validSession(bad), false);
  assert.equal(validControlResult({ ok: true, session: SESSION, taskId: 'a' }), true);
  assert.equal(validControlResult({ ok: true }), false);
  assert.equal(validControlResult({ ok: false, session: SESSION }), false);
  assert.equal(describe({ ...SESSION, totalMs: null, endsAt: null }, 1_060_000).remainingMs, null);
  assert.equal(describe(null), null);
});

test('only well-formed desktop requests and allowlisted settings can cross the socket', async t => {
  const { file, state, control } = await setup(t, { quit: () => assert.fail('unexpected quit') });
  await control.start();
  const c = await client(t, file);
  for (const command of [{ command: 'lengths', rounds: 2 }, { command: 'set-lengths' }, { command: 'set-lengths', focus: 25, break: 0 },
    { command: 'set-lengths', rounds: 13 }, { command: 'set-lengths', longBreak: 1.2 }, { command: 'settings', value: 1 },
    { command: 'settings', name: 'hardMode', value: 'false' }, { command: 'settings', name: '__proto__' }, { command: 'settings', name: 'mode' },
    { command: 'settings', name: 'alertVolume', value: 2 }, { command: 'settings', name: 'display', value: 'none' },
    { command: 'pick-task' }, { command: 'pick-task', task: ' ' }, { command: 'list-tasks', done: true }, { command: 'stats-today', clear: true },
    { command: 'open', path: 'file' }, { command: 'quit', force: true }, { command: ['quit'] }]) {
    assert.equal((await c.ask(command)).reason, 'invalid-command', JSON.stringify(command));
  }
  assert.deepEqual(state.commands, []);
  for (const bad of [{ settings: { mode: 'countdown' } }, { stats: { minutes: -1, blocks: 0 } }, { tasks: [{ id: 'x', title: 'X' }] },
    { lengths: { focus: 0, break: 1, longBreak: 1, rounds: 1 } }, { extra: true }]) {
    assert.equal(validControlResult({ ok: true, session: SESSION, ...bad }), false);
  }
  // Saved lengths may hold part of a minute (an imported backup); the reply still goes out.
  assert.equal(validControlResult({ ok: true, session: SESSION, lengths: { focus: 30, break: 7.5, longBreak: 15, rounds: 4 } }), true);
  for (const lengths of [{ focus: 30, break: 601, longBreak: 15, rounds: 4 }, { focus: 30, break: 7.5, longBreak: 15, rounds: 4.5 }, { focus: '30', break: 5, longBreak: 15, rounds: 4 }])
    assert.equal(validControlResult({ ok: true, session: SESSION, lengths }), false);
  // A stored volume may hold more decimals than a command may set; it is still reported.
  assert.equal(validControlResult({ ok: true, session: SESSION, settings: { alertVolume: 0.1234, tickVolume: 0.25 } }), true);
  assert.equal(validCommand({ command: 'settings', name: 'alertVolume', value: 0.1234 }), false);
  for (const alertVolume of [1.5, -0.1, '0.5', NaN])
    assert.equal(validControlResult({ ok: true, session: SESSION, settings: { alertVolume } }), false);
});
