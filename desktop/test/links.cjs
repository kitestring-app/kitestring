const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseLink, createLinks } = require('../links.cjs');
const { validCommand } = require('../control.cjs');
const { DEFAULTS, createConnections, registerConnections } = require('../connections.cjs');

function fixture({ on = true, state = 'idle', hardLocked = false, tasks = [], refuse = {}, live = true } = {}) {
  const sent = [], told = [], opened = [];
  const f = { sent, told, opened, on, session: live ? { state, hardLocked } : null };
  f.links = createLinks({ enabled: () => f.on, session: () => f.session, open: view => opened.push(view), tell: text => told.push(text),
    wait: async () => { f.waits = (f.waits ?? 0) + 1; f.onWait?.(); }, readyMs: 1000,
    request: async command => {
      assert.equal(validCommand(command), true, JSON.stringify(command));
      sent.push(command);
      if (refuse[command.command]) return { ok: false, message: refuse[command.command] };
      if (command.command === 'lengths') return { ok: true, lengths: { focus: 25, break: 5, longBreak: 15, rounds: 4 } };
      if (command.command === 'add-task') tasks.push({ title: command.title });
      if (command.command === 'list-tasks') return { ok: true, tasks: [...tasks] };
      return { ok: true };
    } });
  f.links.ready();
  return f;
}

test('reads the supported links and refuses everything else', () => {
  assert.deepEqual(parseLink('kitestring://start?minutes=25&action=Write%20intro&task=Essay&replace=1'), { action: 'start', minutes: 25, pin: 'Write intro', task: 'Essay', replace: true });
  for (const same of ['kitestring://pause', 'kitestring://pause/', 'kitestring:///pause', 'kitestring:pause', 'KITESTRING://Pause']) assert.deepEqual(parseLink(same), { action: 'pause' }, same);
  assert.deepEqual(parseLink('kitestring://open?view=tasks'), { action: 'open', view: 'tasks' });
  assert.deepEqual(parseLink('kitestring://add-task?title=Call%0Amum'), { action: 'add-task', title: 'Call mum' });
  for (const bad of ['kitestring://', 'kitestring://quit', 'kitestring://reset', 'kitestring://settings', 'kitestring://constructor', 'https://start', 'kitestring://a@start', 'kitestring://start#x',
    'kitestring://start?minutes=0', 'kitestring://start?minutes=601', 'kitestring://start?minutes=2.5', 'kitestring://start?minutes=5&minutes=6', 'kitestring://start?action=a&action=b',
    'kitestring://start?kind=nap', 'kitestring://start?other=1', 'kitestring://pause?x=1', 'kitestring://open?view=quit', 'kitestring://add-task', 'kitestring://add-task?title=%20',
    `kitestring://add-task?title=${'x'.repeat(201)}`, `kitestring://start?task=${'x'.repeat(5000)}`, '', 42, null]) assert.equal(parseLink(bad), null, String(bad));
});

test('does nothing but explain itself while links are off', async () => {
  const f = fixture({ on: false });
  await f.links.receive('kitestring://start?minutes=5');
  await f.links.receive('kitestring://open');
  assert.deepEqual([f.sent, f.opened], [[], []]);
  assert.equal(f.told.length, 2);
  assert.match(f.told[0], /Links are off/);
  f.on = true;
  await f.links.receive('kitestring://nonsense');
  assert.match(f.told[2], /does not understand/);
  await f.links.receive('kitestring://open?view=notes');
  assert.deepEqual(f.opened, [undefined, 'notes'], 'a refused link never blocks the next one');
});

test('starts a block with a length, a task and a pinned action, in that order', async () => {
  const f = fixture({ tasks: [{ title: 'Other' }] });
  await f.links.receive('kitestring://start?minutes=40&task=Essay&action=Outline');
  assert.deepEqual(f.sent, [{ command: 'list-tasks' }, { command: 'add-task', title: 'Essay' }, { command: 'list-tasks' }, { command: 'pick-task', task: '2' },
    { command: 'set-action', action: 'Outline' }, { command: 'start', kind: 'focus', minutes: 40, replace: false }]);
  assert.deepEqual(f.told, []);
});

test('an existing task is picked, never added twice, even when its name is a number', async () => {
  const f = fixture({ tasks: [{ title: 'a' }, { title: '1' }, { title: '1' }] });
  await f.links.receive('kitestring://start?task=1');
  assert.deepEqual(f.sent, [{ command: 'list-tasks' }, { command: 'pick-task', task: '2' }, { command: 'start' }]);
});

test('a kind without minutes uses the saved length', async () => {
  const f = fixture();
  await f.links.receive('kitestring://start?kind=break');
  assert.deepEqual(f.sent.at(-1), { command: 'start', kind: 'break', minutes: 5, replace: false });
});

test('a block in progress is left alone, task and action included', async () => {
  for (const [options, url, expected] of [
    [{ state: 'running' }, 'kitestring://start?minutes=5&task=X&action=Y', /already running/],
    [{ state: 'paused' }, 'kitestring://start?minutes=5&task=X', /paused/],
    [{ state: 'running', hardLocked: true }, 'kitestring://start?minutes=5&task=X&replace=1', /Hard mode/],
  ]) {
    const f = fixture(options);
    await f.links.receive(url);
    assert.deepEqual(f.sent, []);
    assert.match(f.told[0], expected);
  }
  const f = fixture({ state: 'running' });
  await f.links.receive('kitestring://start?minutes=5&replace=1');
  assert.deepEqual(f.sent, [{ command: 'start', kind: 'focus', minutes: 5, replace: true }]);
});

test('toggle follows the timer, and a refusal is passed on', async () => {
  const running = fixture({ state: 'running', refuse: { pause: 'Hard mode: this block runs to the end' } });
  await running.links.receive('kitestring://toggle');
  assert.deepEqual(running.sent, [{ command: 'pause' }]);
  assert.deepEqual(running.told, ['Hard mode: this block runs to the end']);
  const paused = fixture({ state: 'paused' });
  await paused.links.receive('kitestring://toggle');
  assert.deepEqual(paused.sent, [{ command: 'start' }]);
});

test('a link that launches the app waits for the timer, then runs once', async () => {
  const f = fixture({ live: false });
  f.onWait = () => { if (f.waits === 3) f.session = { state: 'idle', hardLocked: false }; };
  await f.links.receive('kitestring://start');
  assert.deepEqual(f.sent, [{ command: 'start' }]);
  const never = fixture({ live: false });
  await never.links.receive('kitestring://start');
  assert.match(never.told[0], /not ready/);
});

test('links before ready are held, in order, and a flood is capped', async () => {
  const opened = [];
  const links = createLinks({ enabled: () => true, session: () => ({ state: 'idle' }), open: view => { if (view) opened.push(view); }, tell() {}, request() {} });
  for (let i = 0; i < 30; i++) void links.receive(`kitestring://open?view=${i ? 'notes' : 'tasks'}`);
  assert.deepEqual(opened, []);
  await links.ready();
  assert.equal(opened.length, 10);
  assert.equal(opened[0], 'tasks');
});

test('connections start off, persist, and take only known values from the main page', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-connections-')), file = path.join(dir, 'connections.json');
  try {
    const connections = createConnections({ file });
    assert.deepEqual(connections.get(), DEFAULTS);
    for (const name of ['links', 'webhook', 'webhookAll', 'focus', 'calendar', 'slack', 'reminders']) assert.equal(DEFAULTS[name], false, name);
    for (const bad of [null, [], {}, { links: 1 }, { links: true, other: true }, { constructor: true }, { focusOn: '--help' }, { calendarName: 'a\nb' }]) assert.equal(connections.change(bad), null);
    const handlers = new Map();
    registerConnections({ handle: (name, fn) => handlers.set(name, fn), on() {} }, { trusted: event => event.ok, connections, hub: { changed() {} } });
    assert.equal(handlers.get('desktop:connections-set')({ ok: false }, { links: true }), null);
    assert.equal(handlers.get('desktop:connections-get')({ ok: false }), null);
    assert.equal(handlers.get('desktop:connections-set')({ ok: true }, { links: true }).links, true);
    assert.equal(createConnections({ file }).get().links, true);
    fs.writeFileSync(file, '{"links":"yes"}');
    assert.equal(createConnections({ file }).get().links, false);
    assert.equal(createConnections({ file: path.join(file, 'nope'), log() {} }).change({ links: true }), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a view waits for the page when the link itself launched the app', async () => {
  const f = fixture({ live: false });
  f.onWait = () => { assert.deepEqual(f.opened, [undefined], 'the window is already up'); if (f.waits === 3) f.session = { state: 'idle' }; };
  await f.links.receive('kitestring://open?view=tasks');
  assert.deepEqual([f.opened, f.told], [[undefined, 'tasks'], []]);
});

test('the packaged app claims the kitestring scheme', () => {
  assert.deepEqual(require('../package.json').build.protocols, [{ name: 'Kitestring', schemes: ['kitestring'] }]);
});
