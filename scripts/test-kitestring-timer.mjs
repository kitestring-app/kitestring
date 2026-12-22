import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import control from '../desktop/control.cjs';
import { main, socketPath } from './kitestring-timer.mjs';

// The real control socket in a temporary folder, with a canned page behind it. Nothing here reaches the installed app.
const CLI = fileURLToPath(new URL('./kitestring-timer.mjs', import.meta.url));
const SESSION = { segId: 's', kind: 'focus', segment: 'focus', state: 'paused', totalMs: 1_500_000, endsAt: null, startedAt: null, bankedMs: 300_000,
  finished: null, hardLocked: false, mode: 'pomodoro', task: { id: 't', title: 'Read' } };

const folder = t => { const dir = mkdtempSync(join(realpathSync('/tmp'), 'ks-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
async function app(t, reply = () => ({ ok: true, session: SESSION })) {
  const socket = join(folder(t), 'control.sock'), commands = [], state = { session: SESSION };
  const server = control.createControl({ file: socket, session: () => state.session, request: async command => { commands.push(command); return reply(command); }, log() {} });
  assert.equal(await server.start(), true);
  t.after(() => server.close());
  return { socket, commands, state, server };
}
async function run(socket, ...argv) {
  let out = '', err = '';
  const code = await main(argv, { env: { KITESTRING_CONTROL_SOCKET: socket }, stdout: text => { out += text; }, stderr: text => { err += text; }, timeoutMs: 1000 });
  return { code, out, err };
}

test('reports the block as text and as JSON', async t => {
  const { socket } = await app(t);
  assert.deepEqual(await run(socket, 'status'), { code: 0, out: 'paused: focus, 20:00 left of 25:00, task: Read\n', err: '' });
  const json = JSON.parse((await run(socket, 'status', '--json')).out);
  assert.deepEqual([json.ok, json.session.state, json.session.remainingMs], [true, 'paused', 1_200_000]);
});
test('each command sends one request', async t => {
  const { socket, commands } = await app(t, command => ({ ok: true, session: SESSION, ...(command.command.endsWith('task') ? { taskId: 'n' } : {}) }));
  for (const line of ['start', 'start --for 1h30m', 'start --for 5 --break --replace', 'pause', 'resume', 'stop', 'skip', 'reset', 'task done']) assert.equal((await run(socket, ...line.split(' '))).code, 0, line);
  assert.equal((await run(socket, 'task', 'add', '--title', ' New one ')).out, 'added: New one\n');
  assert.equal((await run(socket, 'task', 'done', '--task', 'New one')).code, 0);
  assert.deepEqual(commands, [{ command: 'start' }, { command: 'start', kind: 'focus', minutes: 90 }, { command: 'start', kind: 'break', minutes: 5, replace: true },
    { command: 'pause' }, { command: 'resume' }, { command: 'stop' }, { command: 'skip' }, { command: 'reset' }, { command: 'complete-task' },
    { command: 'add-task', title: 'New one' }, { command: 'complete-task', task: 'New one' }]);
});
test('a refusal exits 1 with the reason', async t => {
  const { socket } = await app(t, () => ({ ok: false, reason: 'hard-mode', message: 'Hard mode: this block runs to the end', session: SESSION }));
  const { code, err } = await run(socket, 'pause');
  assert.deepEqual([code, err], [1, 'kitestring-timer: Hard mode: this block runs to the end\n']);
  assert.deepEqual(JSON.parse((await run(socket, 'pause', '--json')).out).error, { code: 'hard-mode', message: 'Hard mode: this block runs to the end' });
});
test('usage errors exit 2 before anything is sent', async t => {
  const { socket, commands } = await app(t);
  for (const line of ['', 'nope', 'task', 'task nope', 'pause now', 'pause --for 5m', 'start --break', 'start --for 0', 'start --for 11h', 'start --for 90s', 'task add', 'status --x']) {
    assert.equal((await run(socket, ...line.split(' ').filter(Boolean))).code, 2, line);
  }
  assert.deepEqual(commands, []);
  for (const line of ['--help', 'start --help', 'task add -h', 'task --help']) assert.equal((await run('/nowhere', ...line.split(' '))).code, 0, line);
});
test('an app that is absent, silent or not Kitestring exits 3', async t => {
  const dir = folder(t);
  assert.equal((await run(join(dir, 'none.sock'), 'status')).code, 3);
  for (const [name, answer] of [['silent', null], ['other', 'HTTP/1.1 400\n']]) {
    const server = createServer(s => { s.on('error', () => {}); if (answer) s.write(answer); }).listen(join(dir, name));
    await new Promise(resolve => server.on('listening', resolve));
    assert.equal((await run(join(dir, name), 'status')).code, 3, name);
    server.close();
  }
});
test('watch prints each change until the app quits', async t => {
  const { socket, state, server } = await app(t);
  const child = spawn(process.execPath, [CLI, 'watch'], { env: { ...process.env, KITESTRING_CONTROL_SOCKET: socket } });
  t.after(() => child.kill());
  let out = '';
  const line = () => new Promise(resolve => child.stdout.once('data', chunk => { out += chunk; resolve(); }));
  await line();
  state.session = { ...SESSION, bankedMs: 0, state: 'idle' }; const next = line(); server.changed(); await next;
  const exit = new Promise(resolve => child.on('exit', resolve));
  await server.close();
  assert.equal(await exit, 3);
  assert.equal(out, 'paused: focus, 20:00 left of 25:00, task: Read\nidle: focus, 25:00 left of 25:00, task: Read\n');
});
test('finds the profile folder the app uses', t => {
  const home = folder(t), support = join(home, 'Library/Application Support');
  assert.equal(socketPath({}, home), join(support, 'Kitestring/control.sock'));
  mkdirSync(join(support, 'Custom Pomodoro'), { recursive: true });
  writeFileSync(join(support, 'Custom Pomodoro/control.sock'), '');
  assert.equal(socketPath({}, home), join(support, 'Custom Pomodoro/control.sock'));
});
