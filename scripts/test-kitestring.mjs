import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import alertFiles from '../desktop/alert-files.cjs';
import { desktopStart, main } from './kitestring.mjs';

// Every test talks to a fake companion on a private loopback port, or to a temporary state file.
// Nothing here reaches port 4747, the installed app, its profile, or the network.
const CLI = fileURLToPath(new URL('./kitestring.mjs', import.meta.url));
const NOW = 1_800_000_000_000;

/** A stand-in for scripts/companion.mjs: same routes, same header rule, canned state. */
async function companion(t, overrides = {}) {
  const state = { alarm: null, version: 1, requests: [], ...overrides };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    state.requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    const send = (code, value, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(typeof value === 'string' ? value : JSON.stringify(value));
    };
    if (state.reply) return state.reply(req, res, send);
    if (req.method !== 'GET' && req.headers['x-custom-pomodoro'] !== '1') return send(403, { ok: false });
    if (req.url === '/api/health' && req.method === 'GET') return send(200, { ok: true, version: state.version, alarm: state.alarm });
    if (['POST /api/alarm', 'DELETE /api/alarm', 'DELETE /api/speech', 'POST /api/test'].includes(`${req.method} ${req.url}`)) return send(200, { ok: true });
    return send(404, { ok: false });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  state.url = `http://127.0.0.1:${server.address().port}`;
  return state;
}

/**
 * The real request handler from scripts/companion.mjs behind a private loopback port. As in
 * test-companion.mjs, its files, saved state, notifier and sound players are stubbed: `ran` records
 * what it would have executed.
 */
async function realCompanion(t) {
  const ran = [];
  let handler;
  const server = createServer((req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const source = readFileSync(new URL('./companion.mjs', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '')
    .replaceAll('import.meta.url', JSON.stringify(new URL('./companion.mjs', import.meta.url).href));
  await vm.runInNewContext(`(async () => {${source}\n})()`, {
    ...path, URL, Buffer, alertFiles, console: { log() {} },
    process: { argv: ['node', 'companion.mjs', String(port)] },
    fileURLToPath: () => '/fixture/scripts/companion.mjs', homedir: () => '/fixture/home',
    realpath: async value => value, mkdirSync() {}, writeFileSync() {}, existsSync: () => true,
    readFileSync() { throw new Error('no saved alarm'); },
    readFile: async file => file.endsWith('_headers') ? "/*\n  Content-Security-Policy: default-src 'none'\n" : Buffer.from('fixture'),
    execFile: (file, args) => { ran.push([file, ...args]); return { kill() {} }; },
    createServer: fn => { handler = fn; return { listen() {} }; },
    // A pending alarm must not keep the test process alive.
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
  });
  return { url: `http://127.0.0.1:${port}`, ran };
}

/** A loopback port with nothing listening on it. */
async function closedPort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** Runs the CLI in-process with every outside dependency injected. */
async function run(argv, { url = 'http://127.0.0.1:1', stateFile = '/nonexistent/pending-alarm.json', started = null, desktopUrl, timeoutMs = 400, now = () => NOW } = {}) {
  let out = '', err = '';
  const code = await main(argv, {
    env: { KITESTRING_URL: url, KITESTRING_STATE_FILE: stateFile },
    stdout: text => { out += text; }, stderr: text => { err += text; },
    now, desktopUrl, desktopStartedAt: () => started, timeoutMs,
  });
  return { code, out, err, json: () => JSON.parse(out) };
}

function stateFile(t, content, mtimeMs = NOW) {
  const folder = mkdtempSync(path.join(tmpdir(), 'kitestring-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'pending-alarm.json');
  writeFileSync(file, content);
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

function cli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { PATH: '/usr/bin:/bin', KITESTRING_URL: 'http://127.0.0.1:1', KITESTRING_STATE_FILE: '/nonexistent/pending-alarm.json', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code, out, err }));
  });
}

test('help exists at every level, exits 0 and contacts nothing', async t => {
  const server = await companion(t);
  for (const argv of [['--help'], ['-h'], ['status', '--help'], ['alarm', '--help'], ['alarm', 'set', '--help'],
    ['alarm', 'clear', '--help'], ['alarm', 'test', '--help'], ['speech', '--help'], ['speech', 'stop', '--help']]) {
    const result = await run(argv, { url: server.url });
    assert.equal(result.code, 0, argv.join(' '));
    assert.match(result.out, /^Usage: kitestring/, argv.join(' '));
    assert.equal(result.err, '');
  }
  assert.match((await run(['--help'])).out, /status[\s\S]*alarm set[\s\S]*alarm clear[\s\S]*alarm test[\s\S]*speech stop/);
  assert.match((await run(['--help'])).out, /Exit codes[\s\S]*0[\s\S]*1[\s\S]*2[\s\S]*3/);
  assert.match((await run(['alarm', 'set', '--help'])).out, /--in[\s\S]*--at[\s\S]*--kind[\s\S]*--volume[\s\S]*--sound[\s\S]*--speak[\s\S]*--text/);
  assert.equal(server.requests.length, 0);
});

test('usage errors exit 2 before any request is made', async t => {
  const server = await companion(t);
  const long = 'x'.repeat(141);
  for (const argv of [
    [], ['bogus'], ['status', 'extra'], ['status', '--bogus'], ['status', '--source', 'elsewhere'], ['status', '--volume', '1'],
    ['alarm'], ['alarm', 'bogus'], ['speech'], ['speech', 'start'],
    ['alarm', 'set'], ['alarm', 'set', '--in', '5m', '--at', '2027-01-15T08:00:00Z'],
    ['alarm', 'set', '--in', '5'], ['alarm', 'set', '--in', '0m'], ['alarm', 'set', '--in', 'soon'], ['alarm', 'set', '--in', '25h'],
    ['alarm', 'set', '--at', 'tomorrow'], ['alarm', 'set', '--at', String(NOW - 1000)], ['alarm', 'set', '--at', String(NOW + 25 * 3600_000)],
    ['alarm', 'set', '--in', '5m', '--kind', 'lunch'], ['alarm', 'set', '--in', '5m', '--volume', '2'], ['alarm', 'set', '--in', '5m', '--volume', 'loud'],
    ['alarm', 'set', '--in', '5m', '--sound', 'gong'], ['alarm', 'set', '--in', '5m', '--text=-rf'], ['alarm', 'set', '--in', '5m', '--text', long],
    ['alarm', 'set', '--in', '5m', '--text', 'two\nlines'], ['alarm', 'clear', '--in', '5m'], ['alarm', 'test', '--speak'],
  ]) {
    const plain = await run(argv, { url: server.url });
    assert.equal(plain.code, 2, argv.join(' '));
    assert.equal(plain.out, '', argv.join(' '));
    assert.match(plain.err, /kitestring: .+\n[\s\S]*--help/, argv.join(' '));
    const json = await run([...argv, '--json'], { url: server.url });
    assert.equal(json.code, 2, argv.join(' '));
    assert.equal(json.json().ok, false);
    assert.equal(json.json().error.code, 'usage');
    assert.equal(json.err, '');
  }
  assert.equal(server.requests.length, 0);
});

test('the companion address must be loopback http', async () => {
  for (const url of ['http://example.com:4747', 'https://127.0.0.1:4747', 'http://127.0.0.1:4747/app', 'http://user:pw@127.0.0.1:4747', 'nonsense']) {
    const result = await run(['status', '--source', 'companion', '--json'], { url });
    assert.equal(result.code, 2, url);
    assert.equal(result.json().error.code, 'usage');
  }
});

test('status reads a running alarm from the companion without sending anything else', async t => {
  const server = await companion(t, { alarm: { at: NOW + 41_200, kind: 'break-over', volume: 0.5, speak: false, alertSound: 'bell', text: 'private words' } });
  const result = await run(['status', '--json'], { url: server.url });
  assert.equal(result.code, 0);
  assert.deepEqual(result.json(), { ok: true, status: 'running', kind: 'break', remaining: 42, endsAt: new Date(NOW + 41_200).toISOString(), source: 'companion' });
  assert.doesNotMatch(result.out, /private/);
  assert.equal(result.out.trim().split('\n').length, 1);
  assert.deepEqual(server.requests.map(r => `${r.method} ${r.url}`), ['GET /api/health']);
  assert.equal(server.requests[0].headers['x-custom-pomodoro'], undefined);
  assert.equal(server.requests[0].headers.origin, undefined);

  const plain = await run(['status'], { url: server.url });
  assert.equal(plain.code, 0);
  assert.match(plain.out, /^running: break, 0:42 left/);
  assert.doesNotMatch(plain.out, /private/);
});

test('status reports idle when no alarm is armed', async t => {
  const server = await companion(t);
  const result = await run(['status', '--json', '--source', 'companion'], { url: server.url });
  assert.equal(result.code, 0);
  assert.deepEqual(result.json(), { ok: true, status: 'idle', source: 'companion' });
  assert.match((await run(['status'], { url: server.url })).out, /^idle: /);
});

test('status exits 3 when nothing usable answers', async t => {
  const refused = await run(['status', '--json'], { url: await closedPort() });
  assert.equal(refused.code, 3);
  assert.equal(refused.json().ok, false);
  assert.equal(refused.json().error.code, 'unreachable');
  assert.match(refused.json().error.message, /^the Mac app is not running and no companion answers at http:\/\/127\.0\.0\.1:\d+ /);
  assert.match((await run(['status', '--json', '--source', 'companion'], { url: await closedPort() })).json().error.message, /^no companion answers at /);

  const plain = await run(['status'], { url: await closedPort() });
  assert.equal(plain.code, 3);
  assert.equal(plain.out, '');
  assert.match(plain.err, /^kitestring: /);

  const other = await companion(t, { reply: (_req, _res, send) => send(200, '<!doctype html><title>Something else</title>', 'text/html') });
  assert.equal((await run(['status', '--json'], { url: other.url })).code, 3);

  const huge = await companion(t, { reply: (_req, _res, send) => send(200, { ok: true, version: 1, alarm: null, pad: 'x'.repeat(40_000) }) });
  assert.equal((await run(['status', '--json'], { url: huge.url })).code, 3);

  const silent = await companion(t, { reply: () => {} });
  const slow = await run(['status', '--json'], { url: silent.url, timeoutMs: 150 });
  assert.equal(slow.code, 3);
  assert.match(slow.json().error.message, /timed out/);
});

test('status exits 1 when the companion answers but refuses or is unusable', async t => {
  const forbidden = await companion(t, { reply: (_req, _res, send) => send(403, { ok: false }) });
  const refused = await run(['status', '--json'], { url: forbidden.url });
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.json().error, { code: 'app', message: 'the companion refused the request (HTTP 403)', status: 403 });

  assert.equal((await run(['status', '--json'], { url: (await companion(t, { version: 2 })).url })).code, 1);
  for (const alarm of [{ at: NOW - 5, kind: 'focus-done' }, { at: NOW + 5000, kind: 'other' }, { at: '5', kind: 'focus-done' },
    { at: NOW + 25 * 3600_000, kind: 'focus-done' }, [], 'soon']) {
    const server = await companion(t, { alarm });
    assert.equal((await run(['status', '--json'], { url: server.url })).code, 1, JSON.stringify(alarm));
  }
});

test('status prefers the running Mac app and only reads its state file', async t => {
  const server = await companion(t, { alarm: { at: NOW + 9000, kind: 'break-over' } });
  const data = JSON.stringify({ at: NOW + 1_499_001, kind: 'focus-done', text: 'private words', announcement: { phase: 'break' } });
  const file = stateFile(t, data);
  const result = await run(['status', '--json'], { url: server.url, stateFile: file, started: NOW - 60_000 });
  assert.equal(result.code, 0);
  assert.deepEqual(result.json(), { ok: true, status: 'running', kind: 'focus', remaining: 1500, endsAt: new Date(NOW + 1_499_001).toISOString(), source: 'desktop' });
  assert.match((await run(['status'], { stateFile: file, started: NOW - 60_000 })).out, /^running: focus, 25:00 left/);
  assert.equal(readFileSync(file, 'utf8'), data);
  assert.equal(server.requests.length, 0);

  const idle = await run(['status', '--json'], { url: server.url, stateFile: stateFile(t, 'null'), started: NOW - 60_000 });
  assert.deepEqual(idle.json(), { ok: true, status: 'idle', source: 'desktop' });
  assert.equal(server.requests.length, 0);

  // The Mac app allows alarms up to 48 hours ahead.
  const far = stateFile(t, JSON.stringify({ at: NOW + 30 * 3600_000, kind: 'break-over' }));
  assert.equal((await run(['status', '--json'], { stateFile: far, started: NOW - 1 })).json().remaining, 108_000);
});

test('a missing, stale or malformed Mac app state file is unavailable, never guessed', async t => {
  const server = await companion(t, { alarm: { at: NOW + 9000, kind: 'break-over' } });
  const good = JSON.stringify({ at: NOW + 5000, kind: 'focus-done' });
  const cases = [
    ['/nonexistent/pending-alarm.json', NOW - 60_000],
    [stateFile(t, good, NOW - 120_000), NOW - 60_000], // Written before this launch: the app never restores old alarms.
    [stateFile(t, '{'), NOW - 60_000],
    [stateFile(t, '[]'), NOW - 60_000],
    [stateFile(t, 'null' + ' '.repeat(20_000)), NOW - 60_000],
    [stateFile(t, JSON.stringify({ at: NOW - 1, kind: 'focus-done' })), NOW - 60_000],
    [stateFile(t, JSON.stringify({ at: true, kind: 'focus-done' })), NOW - 60_000],
    [stateFile(t, JSON.stringify({ at: NOW + 5000, kind: 'other' })), NOW - 60_000],
    [stateFile(t, JSON.stringify({ at: NOW + 49 * 3600_000, kind: 'focus-done' })), NOW - 60_000],
  ];
  for (const [file, started] of cases) {
    const result = await run(['status', '--json'], { url: server.url, stateFile: file, started });
    assert.equal(result.code, 3, file);
    assert.equal(result.json().error.code, 'unreachable');
  }
  assert.equal(server.requests.length, 0);
});

test('--source picks one side explicitly', async t => {
  const server = await companion(t, { alarm: { at: NOW + 9000, kind: 'break-over' } });
  const file = stateFile(t, JSON.stringify({ at: NOW + 5000, kind: 'focus-done' }));
  const viaCompanion = await run(['status', '--json', '--source', 'companion'], { url: server.url, stateFile: file, started: NOW - 1000 });
  assert.equal(viaCompanion.json().source, 'companion');
  assert.equal(viaCompanion.json().remaining, 9);

  const viaDesktop = await run(['status', '--json', '--source=desktop'], { url: server.url, stateFile: file, started: NOW - 1000 });
  assert.equal(viaDesktop.json().source, 'desktop');

  const notRunning = await run(['status', '--json', '--source', 'desktop'], { url: server.url, stateFile: file, started: null });
  assert.equal(notRunning.code, 3);
  assert.match(notRunning.json().error.message, /not running/);
  assert.equal(server.requests.length, 1);

  const auto = await run(['status', '--json'], { url: server.url, stateFile: file, started: null });
  assert.equal(auto.json().source, 'companion');
});

test('desktopStart finds the main app process of this user and nothing else', () => {
  const rows = [
    'Mon Dec 21 19:36:02 2026 /Applications/Kitestring.app/Contents/Frameworks/Kitestring Helper (Renderer).app/Contents/MacOS/Kitestring Helper (Renderer)',
    'Mon Dec 21 19:30:00 2026 /usr/bin/Kitestring',
    'Tue Dec  1 09:05:07 2026 /Applications/Kitestring.app/Contents/MacOS/Kitestring',
    'Mon Dec 21 19:36:00 2026 /sbin/launchd',
  ].join('\n');
  assert.equal(desktopStart(rows), new Date(2026, 11, 1, 9, 5, 7).getTime());
  assert.equal(desktopStart('Mon Dec 21 19:36:00 2026 /sbin/launchd\n'), null);
  assert.equal(desktopStart('garbage /Applications/Kitestring.app/Contents/MacOS/Kitestring'), null);
  assert.equal(desktopStart(''), null);
});

test('alarm set sends exactly what the companion validates', async t => {
  const server = await companion(t);
  const full = await run(['alarm', 'set', '--in', '25m', '--kind', 'break-over', '--volume', '0.4', '--sound', 'bell', '--speak', '--text', 'Stand up', '--json'], { url: server.url });
  assert.equal(full.code, 0);
  const sent = { at: NOW + 1_500_000, kind: 'break-over', volume: 0.4, speak: true, alertSound: 'bell', text: 'Stand up' };
  assert.deepEqual(full.json(), { ok: true, alarm: { ...sent, endsAt: new Date(sent.at).toISOString() } });
  const [request] = server.requests;
  assert.equal(`${request.method} ${request.url}`, 'POST /api/alarm');
  assert.equal(request.headers['x-custom-pomodoro'], '1');
  assert.equal(request.headers['content-type'], 'application/json');
  assert.equal(request.headers.origin, undefined);
  assert.deepEqual(request.body, sent);

  const defaults = await run(['alarm', 'set', '--in', '1h30m15s'], { url: server.url });
  assert.equal(defaults.code, 0);
  assert.match(defaults.out, /^alarm set: focus-done at /);
  assert.deepEqual(server.requests[1].body, { at: NOW + 5_415_000, kind: 'focus-done', volume: 0.85, speak: false, alertSound: 'signature' });

  await run(['alarm', 'set', '--at', new Date(NOW + 60_000).toISOString()], { url: server.url });
  assert.equal(server.requests[2].body.at, NOW + 60_000);
  await run(['alarm', 'set', '--at', String(NOW + 90_000), '--volume', '0'], { url: server.url });
  assert.deepEqual([server.requests[3].body.at, server.requests[3].body.volume], [NOW + 90_000, 0]);
  assert.equal(server.requests.length, 4);
});

test('alarm clear, alarm test and speech stop map to one request each', async t => {
  const server = await companion(t);
  assert.deepEqual((await run(['alarm', 'clear', '--json'], { url: server.url })).json(), { ok: true });
  assert.deepEqual((await run(['alarm', 'test', '--json', '--kind', 'break-over', '--volume', '0.2', '--sound', 'wood', '--text', 'Back to it'], { url: server.url })).json(), { ok: true });
  assert.deepEqual((await run(['alarm', 'test', '--json'], { url: server.url })).json(), { ok: true });
  assert.deepEqual((await run(['speech', 'stop', '--json'], { url: server.url })).json(), { ok: true });
  assert.deepEqual(server.requests.map(r => [r.method, r.url, r.headers['x-custom-pomodoro'], r.body]), [
    ['DELETE', '/api/alarm', '1', null],
    ['POST', '/api/test', '1', { kind: 'break-over', volume: 0.2, alertSound: 'wood', text: 'Back to it' }],
    ['POST', '/api/test', '1', { kind: 'focus-done', volume: 0.85, alertSound: 'signature' }],
    ['DELETE', '/api/speech', '1', null],
  ]);
  const plain = await run(['alarm', 'clear'], { url: server.url });
  assert.deepEqual([plain.code, plain.out, plain.err], [0, 'alarm cleared\n', '']);
});

test('a refusal from the companion exits 1 and an absent companion exits 3', async t => {
  const strict = await companion(t, { reply: (_req, _res, send) => send(400, { ok: false }) });
  const refused = await run(['alarm', 'set', '--in', '5m', '--json'], { url: strict.url });
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.json(), { ok: false, error: { code: 'app', message: 'the companion refused the request (HTTP 400)', status: 400 } });
  const plain = await run(['alarm', 'clear'], { url: strict.url });
  assert.deepEqual([plain.code, plain.out], [1, '']);
  assert.match(plain.err, /^kitestring: the companion refused the request \(HTTP 400\)\n$/);

  const closed = await closedPort();
  for (const argv of [['alarm', 'set', '--in', '5m'], ['alarm', 'clear'], ['alarm', 'test'], ['speech', 'stop']]) {
    const result = await run([...argv, '--json'], { url: closed });
    assert.equal(result.code, 3, argv.join(' '));
    assert.equal(result.json().error.code, 'unreachable');
  }
});

test('every command is accepted by the real companion handler', async t => {
  const server = await realCompanion(t);
  const kitestring = argv => run([...argv, '--json'], { url: server.url, now: Date.now });
  assert.deepEqual((await kitestring(['status'])).json(), { ok: true, status: 'idle', source: 'companion' });

  const set = await kitestring(['alarm', 'set', '--in', '10m', '--kind', 'break-over', '--volume', '0.4', '--sound', 'bell', '--speak', '--text', 'Stand up']);
  assert.equal(set.code, 0, set.out);
  const armed = (await kitestring(['status'])).json();
  assert.deepEqual([armed.status, armed.kind, armed.source, armed.endsAt], ['running', 'break', 'companion', set.json().alarm.endsAt]);
  assert.ok(armed.remaining > 590 && armed.remaining <= 600, String(armed.remaining));
  assert.deepEqual(server.ran, []);

  const rang = await kitestring(['alarm', 'test', '--volume', '0.3', '--sound', 'wood', '--text', 'Back to it']);
  assert.equal(rang.code, 0, rang.out);
  assert.deepEqual(server.ran.map(([file]) => path.basename(file)), ['terminal-notifier', 'afplay']);
  assert.ok(server.ran[0].includes('Back to it'));
  assert.deepEqual(server.ran[1].slice(1), ['-v', '0.3', '/fixture/dist/alerts/wood-focus-done.wav']);
  assert.equal((await kitestring(['status'])).json().status, 'running');

  assert.equal((await kitestring(['speech', 'stop'])).code, 0);
  assert.equal((await kitestring(['alarm', 'set', '--at', String(Date.now() + 60_000)])).code, 0);
  assert.equal((await kitestring(['alarm', 'clear'])).code, 0);
  assert.deepEqual((await kitestring(['status'])).json(), { ok: true, status: 'idle', source: 'companion' });
  assert.equal(server.ran.length, 2);
});

test('the executable works unattended, also through a symlink', async t => {
  const server = await companion(t, { alarm: { at: Date.now() + 600_000, kind: 'focus-done' } });
  const help = await cli([CLI, '--help']);
  assert.deepEqual([help.code, help.err], [0, '']);
  assert.match(help.out, /^Usage: kitestring/);

  const usage = await cli([CLI]);
  assert.deepEqual([usage.code, usage.out], [2, '']);

  const folder = mkdtempSync(path.join(tmpdir(), 'kitestring-cli-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const link = path.join(folder, 'kitestring');
  symlinkSync(CLI, link);
  const status = await cli([link, 'status', '--source', 'companion', '--json'], { KITESTRING_URL: server.url });
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.out).status, 'running');
  assert.equal(status.err, '');

  const down = await cli([link, 'status', '--source', 'companion', '--json'], { KITESTRING_URL: await closedPort() });
  assert.equal(down.code, 3);
  assert.equal(JSON.parse(down.out).error.code, 'unreachable');
});

test('timer commands use the selected app once and return confirmed state', async t => {
  const timer = { status: 'paused', segment: 'focus', remaining: 50, elapsed: 10, hardLocked: false };
  const server = await companion(t, { reply: (_, __, send) => send(200, { ok: true, timer }) });
  for (const action of ['status', 'start', 'pause', 'resume', 'skip', 'stop']) {
    const args = ['timer', action];
    assert.equal((await run([...args, '--help'])).code, 0);
    const response = await run([...args, '--json'], server);
    assert.equal(response.code, 0, response.out);
    assert.deepEqual(response.json(), { ok: true, source: 'companion', ...timer });
    const req = server.requests.at(-1);
    assert.equal(req.url, '/api/timer');
    assert.equal(req.method, action === 'status' ? 'GET' : 'POST');
    assert.deepEqual(req.body, action === 'status' ? null : { action });
    if (action !== 'status') assert.equal(req.headers['x-custom-pomodoro'], '1');
  }
  for (const args of [['timer','toggle'],['timer','stop','--source','remote'],['timer','start','--in','1h']]) {
    assert.equal((await run(args, server)).code, 2);
  }
  assert.equal(server.requests.length, 6);
  const desktop = await companion(t, { reply: (_, __, send) => send(409, { ok: false, reason: 'hard-mode' }) });
  const refused = await run(['timer','skip','--json'], {url:server.url, started:NOW, desktopUrl:desktop.url});
  assert.equal(refused.code, 1);
  assert.match(refused.out, /hard-mode/);
  assert.equal(desktop.requests.length, 1);
  assert.equal(server.requests.length, 6);
});

test('timer refuses missing, malformed or disconnected owners', async t => {
  for (const timer of [null, {}, {status:'running',segment:'focus',remaining:-1,elapsed:3,hardLocked:false}]) {
    const server = await companion(t, { reply: (_, __, send) => send(200, {ok:true,timer}) });
    assert.equal((await run(['timer','status'],server)).code,1);
  }
  const missing = await companion(t, { reply: (_, __, send) => send(503, {ok:false}) });
  assert.equal((await run(['timer','pause'],missing)).code,3);
});
