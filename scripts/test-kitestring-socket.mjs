import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import control from '../desktop/control.cjs';
import { main, socketPath } from './kitestring.mjs';

// The real control socket in a temporary folder, with a canned page behind it. Nothing here reaches the installed app.
const CLI = fileURLToPath(new URL('./kitestring.mjs', import.meta.url));
const SESSION = { segId: 's', kind: 'focus', segment: 'focus', state: 'paused', totalMs: 1_500_000, endsAt: null, startedAt: null, bankedMs: 300_000,
  finished: [], hardLocked: false, mode: 'pomodoro', task: { id: 't', title: 'Read' } };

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

const view = { source: 'desktop', status: 'paused', segment: 'focus', elapsed: 300, remaining: 1200, hardLocked: false };
test('each command sends one request and shows the timer like the other timer commands', async t => {
  const { socket, commands } = await app(t, command => ({ ok: true, session: SESSION, ...(command.command.endsWith('task') ? { taskId: 'n' } : {}) }));
  for (const line of ['timer start --for 1h30m', 'timer start --for 5 --break --replace', 'timer reset']) {
    assert.deepEqual(await run(socket, ...line.split(' ')), { code: 0, out: 'paused: focus, 5:00 elapsed, 20:00 left (desktop)\n', err: '' }, line);
  }
  assert.deepEqual(JSON.parse((await run(socket, 'timer', 'start', '--for', '7', '--json')).out), { ok: true, ...view });
  assert.equal((await run(socket, 'task', 'done')).code, 0);
  assert.equal((await run(socket, 'task', 'add', '--title', ' New one ')).out, 'added: New one\n');
  assert.equal((await run(socket, 'task', 'done', '--task', 'New one')).code, 0);
  assert.deepEqual(commands, [{ command: 'start', kind: 'focus', minutes: 90 }, { command: 'start', kind: 'break', minutes: 5, replace: true }, { command: 'reset' },
    { command: 'start', kind: 'focus', minutes: 7 }, { command: 'complete-task' }, { command: 'add-task', title: 'New one' }, { command: 'complete-task', task: 'New one' }]);
});
test('kindle shows and switches the sync', async t => {
  let kindle = { on: false, status: 'off' };
  const { socket, commands } = await app(t, () => ({ ok: true, session: SESSION, kindle }));
  assert.equal((await run(socket, 'kindle', 'status')).out, 'off\n');
  kindle = { on: true, status: 'waiting' };
  assert.equal((await run(socket, 'kindle', 'on')).out, 'on: Pixel Companion is not open\n');
  kindle = { on: true, status: 'connected' };
  assert.deepEqual(JSON.parse((await run(socket, 'kindle', 'status', '--json')).out), { ok: true, on: true, status: 'connected' });
  kindle = { on: false, status: 'off' };
  assert.equal((await run(socket, 'kindle', 'off')).code, 0);
  assert.deepEqual(commands, [{ command: 'kindle' }, { command: 'kindle', on: true }, { command: 'kindle' }, { command: 'kindle', on: false }]);
  kindle = { on: true, status: 'odd' };
  assert.equal((await run(socket, 'kindle', 'status')).code, 3); // The socket itself drops such an answer.
});
test('a refusal exits 1 with the reason', async t => {
  const { socket } = await app(t, () => ({ ok: false, reason: 'hard-mode', message: 'Hard mode: this block runs to the end', session: SESSION }));
  const { code, err } = await run(socket, 'timer', 'reset');
  assert.deepEqual([code, err], [1, 'kitestring: Hard mode: this block runs to the end\n']);
  assert.deepEqual(JSON.parse((await run(socket, 'timer', 'reset', '--json')).out).error, { code: 'app', message: 'Hard mode: this block runs to the end', reason: 'hard-mode' });
});
test('usage errors exit 2 before anything is sent', async t => {
  const { socket, commands } = await app(t);
  for (const line of ['task', 'task nope', 'kindle', 'kindle maybe', 'kindle on now', 'timer pause --for 5m', 'timer start --break', 'timer start --for 0', 'timer start --for 11h', 'timer start --for 90s',
    'timer start --for 5m --source companion', 'task add', 'timer reset --source desktop']) {
    assert.equal((await run(socket, ...line.split(' '))).code, 2, line);
  }
  assert.deepEqual(commands, []);
  for (const line of ['timer start --help', 'task add -h', 'task --help', 'kindle --help']) assert.equal((await run('/nowhere', ...line.split(' '))).code, 0, line);
});
test('an app that is absent, silent or not Kitestring exits 3', async t => {
  const dir = folder(t);
  assert.equal((await run(join(dir, 'none.sock'), 'kindle', 'status')).code, 3);
  for (const [name, answer] of [['silent', null], ['other', 'HTTP/1.1 400\n']]) {
    const server = createServer(s => { s.on('error', () => {}); if (answer) s.write(answer); }).listen(join(dir, name));
    await new Promise(resolve => server.on('listening', resolve));
    assert.equal((await run(join(dir, name), 'kindle', 'status')).code, 3, name);
    server.close();
  }
});
test('watch prints each change until the app quits', async t => {
  const { socket, state, server } = await app(t);
  const child = spawn(process.execPath, [CLI, 'timer', 'watch'], { env: { ...process.env, KITESTRING_CONTROL_SOCKET: socket } });
  t.after(() => child.kill());
  let out = '';
  const line = () => new Promise(resolve => child.stdout.once('data', chunk => { out += chunk; resolve(); }));
  await line();
  state.session = { ...SESSION, bankedMs: 0, state: 'idle' }; const next = line(); server.changed(); await next;
  const exit = new Promise(resolve => child.on('exit', resolve));
  await server.close();
  assert.equal(await exit, 3);
  assert.equal(out, 'paused: focus, 5:00 elapsed, 20:00 left (desktop)\nidle: focus, 0:00 elapsed, 25:00 left (desktop)\n');
});
test('finds the profile folder the app uses', t => {
  const home = folder(t), support = join(home, 'Library/Application Support');
  assert.equal(socketPath({}, home), join(support, 'Kitestring/control.sock'));
  mkdirSync(join(support, 'Custom Pomodoro'), { recursive: true });
  writeFileSync(join(support, 'Custom Pomodoro/control.sock'), '');
  assert.equal(socketPath({}, home), join(support, 'Custom Pomodoro/control.sock'));
});
