const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createBlocks } = require('../blocks.cjs');
const { createConnections, createHub } = require('../connections.cjs');
const { createSecrets } = require('../secrets.cjs');
const { webhookUrl } = require('../webhook.cjs');
const { ADD_EVENTS, LIST_CALENDARS } = require('../mac-apps.cjs');

const MIN = 60_000, T = 1_800_000_000_000;
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const report = patch => ({ segId: 'a', segment: 'focus', state: 'running', totalMs: 25 * MIN, endsAt: T + 25 * MIN, bankedMs: 0, task: 'Essay', action: 'Outline', last: null, ...patch });
const last = patch => ({ segId: 'a', segment: 'focus', completed: true, ms: 25 * MIN, stretches: [{ start: T, end: T + 25 * MIN }], tasks: ['Essay'], ...patch });
const idle = (patch = {}) => report({ segId: 'b', segment: 'short', state: 'idle', totalMs: 5 * MIN, endsAt: null, last: last(), ...patch });
const keychain = () => { const k = { open: true, isEncryptionAvailable: () => k.open, encryptString: s => Buffer.from(`x${Buffer.from(s).toString('base64')}`), decryptString: b => Buffer.from(b.toString().slice(1), 'base64').toString() }; return k; };

function fixture({ dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connections-')), answers = {}, replies = [] } = {}) {
  const f = { dir, ran: [], posts: [], timers: [], answers, replies, keychain: keychain() };
  f.connections = createConnections({ file: path.join(dir, 'connections.json'), log: () => {} });
  f.blocks = createBlocks({ now: () => T });
  f.secrets = createSecrets({ file: path.join(dir, 'secrets.enc'), safeStorage: f.keychain });
  f.hub = createHub({ connections: f.connections, blocks: f.blocks, secrets: f.secrets, markerFile: path.join(dir, 'on'), publish: status => { f.status = status; },
    timer: (fn, ms) => { f.timers.push({ fn, ms }); },
    fetch: async (url, init) => { f.posts.push({ url, body: JSON.parse(init.body), init }); const reply = f.replies.shift() ?? 200; if (reply === 'down') throw new Error('down'); return new Response(null, { status: reply }); },
    run: async (file, args) => { f.ran.push([path.basename(file), ...args]); const answer = f.answers[args[0] === 'run' ? args[1] : args[0]] ?? 'ok'; if (answer instanceof Error) throw answer; return answer; } });
  f.set = patch => { const saved = f.connections.change(patch); f.hub.changed(); return saved; };
  return f;
}

test('nothing is sent or run until a connection is on', async () => {
  const f = fixture();
  f.blocks.update(report()); f.blocks.update(idle()); await tick();
  await f.hub.act('webhook-url', 'https://example.com/hook');
  f.blocks.update(report({ segId: 'c' })); f.blocks.update(idle({ segId: 'd', last: last({ segId: 'c' }) })); await tick();
  assert.deepEqual([f.ran, f.posts], [[], []]);
});

test('works out what happened from one report to the next', () => {
  const blocks = createBlocks({ now: () => T }), seen = [];
  blocks.listen(events => seen.push(...events.map(e => `${e.type} ${e.segId}`)));
  assert.equal(blocks.update({ ...report(), extra: 1 }), false);
  assert.equal(blocks.update(report({ last: last({ stretches: [{ start: 5, end: 1 }] }) })), false);
  blocks.update(report()); // How things stood at launch is not news.
  assert.deepEqual(seen, []);
  blocks.update(report({ task: 'Other' }));
  blocks.update(report({ state: 'paused', bankedMs: MIN }));
  blocks.update(report({ bankedMs: MIN }));
  blocks.update(report({ segId: 'b', segment: 'short', last: last() })); // Finished, and the break started by itself.
  blocks.update(idle({ segId: 'c', segment: 'focus', last: last({ segId: 'b', segment: 'short', completed: false }) }));
  assert.deepEqual(seen, ['paused a', 'resumed a', 'finished a', 'started b', 'stopped b']);
});

test('the webhook posts a finished block once, with names only if wanted', async () => {
  const f = fixture();
  await f.hub.act('webhook-url', 'https://example.com/hook?key=secret');
  f.set({ webhook: true });
  f.blocks.update(report({ state: 'idle' })); f.blocks.update(report()); f.blocks.update(idle()); await tick();
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.posts[0].body, { app: 'kitestring', version: 1, event: 'focus.finished', id: 'a', at: new Date(T + 25 * MIN).toISOString(), segment: 'focus', plannedMinutes: 25, minutes: 25,
    startedAt: new Date(T).toISOString(), endedAt: new Date(T + 25 * MIN).toISOString(), task: 'Essay', action: 'Outline' });
  assert.equal(f.posts[0].init.redirect, 'error');
  assert.equal(f.status.webhook.ok, true);
  assert.equal(JSON.stringify(f.status).includes('secret'), false);
  assert.equal(f.status.webhookHost, 'example.com');
  assert.equal(fs.readFileSync(path.join(f.dir, 'secrets.enc'), 'utf8').includes('example'), false);
  f.set({ webhookAll: true, webhookNames: false });
  f.blocks.update(report({ segId: 'c' })); f.blocks.update(idle({ segId: 'd', last: null })); await tick();
  assert.deepEqual(f.posts.slice(1).map(p => p.body.event), ['focus.started', 'focus.stopped']);
  assert.equal(f.posts.slice(1).some(p => 'task' in p.body || 'action' in p.body), false);
});

test('the webhook tries again after an outage, but not after a refusal or once the address changes', async () => {
  const f = fixture({ replies: ['down', 503, 200, 404, 'down'] });
  await f.hub.act('webhook-url', 'https://example.com/hook');
  f.set({ webhook: true });
  const finish = async id => { f.blocks.update(report({ segId: id })); f.blocks.update(idle({ segId: `${id}-next`, last: last({ segId: id }) })); await tick(); };
  await finish('a');
  assert.match(f.status.webhook.message, /Trying again/);
  f.timers.shift().fn(); await tick(); f.timers.shift().fn(); await tick();
  assert.deepEqual([f.posts.length, f.timers.length, f.status.webhook.ok], [3, 0, true]);
  await finish('b');
  assert.deepEqual([f.timers.length, f.status.webhook.message], [0, 'The address answered with error 404.']);
  await finish('c');
  await f.hub.act('webhook-url', 'https://other.example/hook');
  f.timers.shift().fn(); await tick();
  assert.equal(f.posts.length, 5, 'a block meant for the old address never reaches the new one');
});

test('accepts https anywhere and http only on your own network', () => {
  for (const good of ['https://hooks.example.com/a?b=c', 'http://localhost:8123/api', 'http://homeassistant.local:8123/x', 'http://192.168.1.4/x', 'http://172.20.0.2/', 'http://[::1]:80/']) assert.ok(webhookUrl(good), good);
  for (const bad of ['http://example.com', 'http://10.example.com/', 'http://172.32.0.1/', 'ftp://localhost', 'https://a:b@example.com', 'javascript:alert(1)', 'nope', '', null, `https://e.com/${'x'.repeat(2050)}`]) assert.equal(webhookUrl(bad), null, String(bad));
});

test('a locked Keychain refuses a save and never loses what is stored', async () => {
  const f = fixture();
  f.keychain.open = false;
  assert.equal((await f.hub.act('webhook-url', 'https://example.com/')).ok, false);
  f.keychain.open = true;
  await f.hub.act('webhook-url', 'https://example.com/');
  const locked = keychain(); locked.open = false;
  const later = createSecrets({ file: path.join(f.dir, 'secrets.enc'), safeStorage: locked });
  assert.equal(later.get('webhook'), null);
  assert.equal(later.set('webhook', null), false);
  locked.open = true;
  assert.equal(later.get('webhook'), 'https://example.com/');
});

test('Focus goes on with a focus block and off on pause, break, switch-off and quit', async () => {
  const f = fixture();
  f.blocks.update(report());
  f.set({ focus: true, focusOn: 'DND on', focusOff: 'DND off' }); await tick();
  const names = () => f.ran.splice(0).map(r => r[2]);
  assert.deepEqual(names(), ['DND on']);
  f.blocks.update(report({ task: 'Other' })); await tick();
  assert.deepEqual(names(), []);
  f.blocks.update(report({ state: 'paused' })); await tick();
  f.blocks.update(report()); await tick();
  f.blocks.update(report({ segId: 'b', segment: 'short', last: last() })); await tick();
  assert.deepEqual(names(), ['DND off', 'DND on', 'DND off']);
  f.blocks.update(report({ segId: 'c' })); await tick();
  f.set({ focus: false }); await tick();
  f.set({ focus: true }); await tick();
  assert.deepEqual(names(), ['DND on', 'DND off', 'DND on']);
  const closed = f.hub.stop();
  assert.deepEqual(names(), ['DND off'], 'runs at once, before the app is gone');
  assert.equal((await closed)[0], true);
  assert.equal(fs.existsSync(path.join(f.dir, 'on')), false);
});

test('Focus left on by a crash goes off at the next launch, and a failure is not repeated in a loop', async () => {
  const f = fixture();
  f.set({ focus: true, focusOn: 'DND on', focusOff: 'DND off' });
  f.blocks.update(report()); await tick();
  const next = fixture({ dir: f.dir });
  next.blocks.update(idle()); await tick();
  assert.deepEqual(next.ran, [['shortcuts', 'run', 'DND off']]);
  next.answers['DND on'] = Object.assign(new Error('x'), { detail: 'no such shortcut' });
  next.blocks.update(report({ segId: 'c' })); await tick();
  assert.equal(next.ran.length, 2);
  assert.match(next.status.focus.message, /“DND on” did not run/);
  next.blocks.update(idle({ segId: 'd' })); await tick();
  assert.deepEqual(next.ran.slice(2), [['shortcuts', 'run', 'DND off']], 'it may have failed after turning the Focus on');
});

test('Calendar gets one event per stretch of a finished focus block', async () => {
  const f = fixture();
  f.set({ calendar: true, calendarName: 'Work "x"' });
  const stretches = [{ start: T, end: T + 10 * MIN }, { start: T + 20 * MIN, end: T + 35 * MIN }, { start: T + 40 * MIN, end: T + 40 * MIN + 10 }];
  f.blocks.update(report()); f.blocks.update(idle({ last: last({ stretches, tasks: ['Essay', 'Notes'] }) })); await tick();
  assert.equal(f.ran.length, 1);
  assert.deepEqual(JSON.parse(f.ran[0].at(-1)), { calendar: 'Work "x"', events: stretches.slice(0, 2).map(s => ({ title: 'Focus: Essay, Notes', ...s })) });
  f.blocks.update(report({ segId: 'c' })); f.blocks.update(idle({ segId: 'd', last: last({ segId: 'c', completed: false }) }));
  f.blocks.update(report({ segId: 'd', segment: 'short' })); f.blocks.update(idle({ segId: 'e', last: last({ segId: 'd', segment: 'short' }) })); await tick();
  assert.equal(f.ran.length, 1, 'stopped blocks and breaks stay out');
  f.answers['-l'] = Object.assign(new Error('x'), { detail: 'Not authorized to send Apple events to Calendar. (-1743)' });
  assert.match((await f.hub.act('calendars')).message, /Privacy & Security, Automation/);
});

test('Calendar leaves out twins, a switched-off queue, and time already added before an undo', async () => {
  const f = fixture({ answers: { '-l': '["Work","Home","Work"]' } });
  assert.deepEqual(await f.hub.act('calendars'), { ok: true, items: ['Home'], message: 'More than one calendar is called “Work”. Rename one to use it here.' });
  f.answers['-l'] = 'ambiguous'; f.ran.length = 0;
  f.set({ calendar: true, calendarName: 'Home' });
  const finish = (id, end) => { f.blocks.update(report({ segId: id, totalMs: null })); f.blocks.update(idle({ segId: `${id}2`, last: last({ segId: id, stretches: [{ start: T, end: T + end * MIN }] }) })); };
  finish('a', 25); await tick();
  assert.match(f.status.calendar.message, /More than one/);
  f.answers['-l'] = 'ok';
  finish('a', 26); await tick();
  assert.equal(JSON.parse(f.ran.at(-1).at(-1)).events[0].start, T, 'a refused write is not counted as added');
  finish('a', 40); await tick();
  assert.deepEqual(JSON.parse(f.ran.at(-1).at(-1)).events, [{ title: 'Focus: Essay', start: T + 26 * MIN, end: T + 40 * MIN }]);
  finish('b', 25); f.set({ calendar: false }); await tick();
  assert.equal(f.ran.length, 3);
});

test('the Calendar scripts do what they say, against a stand-in for the app', () => {
  const pushed = [], calendars = [{ name: () => 'Holidays', writable: () => false }, { name: () => 'Work', writable: () => true, events: { push: e => pushed.push(e) } }];
  const Application = name => { assert.equal(name, 'Calendar'); return { calendars: () => calendars, Event: e => e }; };
  assert.deepEqual(JSON.parse(vm.runInNewContext(`(${LIST_CALENDARS})`, { Application })()), ['Work']);
  const add = vm.runInNewContext(`(${ADD_EVENTS})`, { Application });
  assert.equal(add([JSON.stringify({ calendar: 'Work', events: [{ title: 'Focus', start: T, end: T + MIN }] })]), 'ok');
  assert.deepEqual([pushed[0].summary, +pushed[0].startDate, +pushed[0].endDate], ['Focus', T, T + MIN]);
  calendars.push(calendars[1]);
  assert.equal(add([JSON.stringify({ calendar: 'Work', events: [] })]), 'ambiguous');
  assert.equal(add([JSON.stringify({ calendar: 'Holidays', events: [] })]), 'no-calendar');
});

test('clearing removes the address and every choice, and lets go of Focus', async () => {
  const f = fixture();
  await f.hub.act('webhook-url', 'https://example.com/');
  f.set({ webhook: true, focus: true, focusOn: 'DND on', focusOff: 'DND off' });
  f.blocks.update(report()); await tick();
  assert.deepEqual(await f.hub.act('clear'), { ok: true });
  assert.equal(f.ran.at(-1)[2], 'DND off');
  assert.deepEqual([f.connections.get().webhook, f.connections.get().focusOff, f.hub.status().webhookHost, fs.existsSync(path.join(f.dir, 'secrets.enc'))], [false, '', null, false]);
  f.set({ focus: true, focusOn: 'DND on', focusOff: 'DND off' }); await tick();
  f.answers['DND off'] = Object.assign(new Error('x'), { detail: '' });
  await f.hub.act('clear');
  const next = fixture({ dir: f.dir });
  next.blocks.update(idle()); await tick();
  assert.deepEqual(next.ran, [['shortcuts', 'run', 'DND off']], 'a failed release is tried again at the next launch');
  for (const bad of ['constructor', 'nope', 5]) assert.equal(await f.hub.act(bad), null);
});
