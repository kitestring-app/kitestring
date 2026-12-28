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
  const server = control.createControl({ file: socket, quit: () => { state.quitting = true; }, session: () => state.session, request: async command => { commands.push(command); return reply(command); }, log() {} });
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
  assert.equal((await run(socket, 'kindle', 'on')).out, 'on: Quillperch is not open\n');
  kindle = { on: true, status: 'limited' };
  assert.match((await run(socket, 'kindle', 'status')).out, /KiteString is off in Quillperch/);
  kindle = { on: true, status: 'connected' };
  assert.deepEqual(JSON.parse((await run(socket, 'kindle', 'status', '--json')).out), { ok: true, on: true, status: 'connected' });
  kindle = { on: false, status: 'off' };
  assert.equal((await run(socket, 'kindle', 'off')).code, 0);
  assert.deepEqual(commands, [{ command: 'kindle' }, { command: 'kindle', on: true }, { command: 'kindle' }, { command: 'kindle' }, { command: 'kindle', on: false }]);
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

test('saved lengths use a single request, including a valued --break for lengths only', async t => {
  const lengths = { focus: 90, break: 7, longBreak: 20, rounds: 5 };
  const { socket, commands } = await app(t, () => ({ ok: true, session: SESSION, lengths }));
  assert.equal((await run(socket, 'lengths')).out, 'focus 90m, break 7m, long break 20m, rounds 5\n');
  const saved = await run(socket, '--json', 'lengths', 'set', '--focus', '1h30m', '--break', '7m', '--long-break=20', '--rounds', '5');
  assert.deepEqual(JSON.parse(saved.out), { ok: true, ...lengths });
  assert.equal((await run(socket, 'lengths', 'set', '--break', '7')).code, 0);
  assert.deepEqual(commands, [{ command: 'lengths' }, { command: 'set-lengths', ...lengths }, { command: 'set-lengths', break: 7 }]);
});

test('settings list, get and set keep typed values, and a locked refusal is final', async t => {
  const settings = { autoRun: 'cycle', hardMode: true, display: 'remaining', ticking: 'off', alertVolume: 0.85 };
  const { socket, commands } = await app(t, ({ name, value }) => {
    if (name === 'hardMode' && value === false) return { ok: false, reason: 'hard-mode', message: 'Locked', session: SESSION };
    if (value !== undefined) settings[name] = value;
    return { ok: true, session: SESSION, settings: name ? { [name]: settings[name] } : settings };
  });
  assert.deepEqual(JSON.parse((await run(socket, 'settings', 'list', '--json')).out), { ok: true, settings });
  assert.equal((await run(socket, 'settings', 'get', 'auto-run')).out, 'autoRun: cycle\n');
  for (const [name, arg, value] of [['display', 'elapsed', 'elapsed'], ['alertVolume', '0', 0], ['hardMode', 'on', true], ['ticking', 'both', 'both']]) {
    assert.deepEqual(JSON.parse((await run(socket, 'settings', 'set', name, arg, '--json')).out), { ok: true, name, value });
    assert.deepEqual(commands.at(-1), { command: 'settings', name, value });
  }
  const refused = await run(socket, 'settings', 'set', 'hard-mode', 'off', '--json');
  assert.equal(refused.code, 1);
  assert.equal(JSON.parse(refused.out).error.reason, 'hard-mode');
  assert.equal(commands.length, 7);
});

test('task list marks the current row, pick accepts number or name and stats today reads totals', async t => {
  const tasks = [{ id: 'a', title: 'Read notes', current: false }, { id: 'b', title: 'Write', current: true }];
  const { socket, commands } = await app(t, ({ command }) => ({ ok: true, session: SESSION, ...(command === 'list-tasks' ? { tasks }
    : command === 'pick-task' ? { taskId: 'a' } : { stats: { minutes: 33, blocks: 2 } }) }));
  assert.equal((await run(socket, 'task', 'list')).out, '  1. Read notes\n* 2. Write\n');
  assert.deepEqual(JSON.parse((await run(socket, 'task', 'list', '--json')).out).tasks[1], { ...tasks[1], number: 2 });
  for (const task of ['1', 'Read notes']) {
    assert.deepEqual(JSON.parse((await run(socket, 'task', 'pick', task, '--json')).out), { ok: true, taskId: 'a' });
    assert.deepEqual(commands.at(-1), { command: 'pick-task', task });
  }
  assert.deepEqual(JSON.parse((await run(socket, 'stats', 'today', '--json')).out), { ok: true, minutes: 33, blocks: 2 });
  assert.deepEqual(commands.at(-1), { command: 'stats-today' });
});

test('open launches once, waits for the page, and quit requests normal shutdown', async t => {
  const file = join(folder(t), 'control.sock');
  let launches = 0, requests = 0, quits = 0, out = '';
  const server = control.createControl({ file, session: () => SESSION, quit: () => quits++,
    request: async () => ++requests === 1 ? { ok: false, reason: 'unavailable', message: 'Starting', session: SESSION } : { ok: true, session: SESSION } });
  t.after(() => server.close());
  const open = () => main(['open', '--json'], { env: { KITESTRING_CONTROL_SOCKET: file }, timeoutMs: 1500,
    launchApp: async () => { launches++; await server.start(); }, stdout: text => { out = text; } });
  assert.equal((await run(file, 'open')).code, 3); // A custom socket must never launch the installed app.
  assert.equal(await open(), 0);
  assert.deepEqual(JSON.parse(out), { ok: true, status: 'ready' });
  assert.equal(requests, 2);
  assert.equal(await open(), 0);
  assert.equal(launches, 1);
  assert.deepEqual(JSON.parse((await run(file, 'quit', '--json')).out), { ok: true, status: 'quitting' });
  assert.equal(quits, 1);
});

const newCommands = ['lengths', 'lengths set --focus 30m', 'settings list', 'settings get display', 'settings set display hidden',
  'task list', 'task pick 1', 'stats today', 'open', 'quit'];
test('all new commands have help, report refusals, and never quit after a refusal', async t => {
  const { socket, state, commands } = await app(t, () => ({ ok: false, reason: 'busy', message: 'Busy', session: SESSION }));
  for (const line of newCommands) {
    assert.match((await run(socket, ...line.split(' '), '--help')).out, /^Usage: kitestring/, line);
    const result = await run(socket, ...line.split(' '), '--json');
    assert.equal(result.code, 1, line);
    assert.equal(JSON.parse(result.out).error.reason, 'busy');
  }
  assert.equal(commands.length, newCommands.length);
  assert.equal(state.quitting, undefined);
});

test('bad options, arity and values fail before sending anything', async t => {
  const { socket, commands } = await app(t);
  for (const line of ['lengths set', 'lengths --focus 4', 'lengths set --focus 1m --break 0', 'lengths set --break', 'lengths set --long-break 601m',
    'lengths set --focus 0 --focus 25', 'lengths set --rounds 1.5', 'lengths set --rounds 13', 'settings list display', 'settings get', 'settings get constructor',
    'settings set display', 'settings set hardMode maybe', 'settings set alert-volume 2', 'settings set ticking on', 'task pick', 'task pick 0', 'task list 2',
    'stats tomorrow', 'stats today --break', 'open extra', 'quit --replace']) {
    const result = await run(socket, ...line.split(' '), '--json');
    assert.equal(result.code, 2, line);
    assert.equal(JSON.parse(result.out).error.code, 'usage');
  }
  assert.deepEqual(commands, []);
});

test('open fails if the dashboard stays unavailable or the launcher fails', async t => {
  const { socket } = await app(t, () => ({ ok: false, reason: 'unavailable', message: 'Starting', session: SESSION }));
  for (const file of [socket, join(folder(t), 'missing.sock')]) {
    let out = '';
    const code = await main(['open', '--json'], { env: { KITESTRING_CONTROL_SOCKET: file }, timeoutMs: 120,
      launchApp: () => { throw new Error('cannot launch'); }, stdout: text => { out = text; } });
    assert.equal(code, 3);
    assert.equal(JSON.parse(out).error.code, 'unreachable');
  }
});

test('task list handles a list larger than a timer reply and keeps terminal controls out of titles', async t => {
  const tasks = Array.from({ length: 500 }, (_, i) => ({ id: String(i), title: 'x'.repeat(160) + '\n\x1b', current: i === 499 }));
  const { socket } = await app(t, () => ({ ok: true, session: SESSION, tasks }));
  const { code, out } = await run(socket, 'task', 'list');
  assert.equal(code, 0);
  assert.equal(out.trim().split('\n').length, 500);
  assert.equal(out.includes('\x1b'), false);
  assert.match(out, /\* 500\. /);
});
