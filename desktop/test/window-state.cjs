const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWindowState, fitWindow } = require('../window-state.cjs');
const { createCrashGuard, createUpdateWatch } = require('../recovery.cjs');

const area = { x: 0, y: 25, width: 1440, height: 875 };
function fixture(t, saved) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ks-window-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'window.json');
  if (saved !== undefined) fs.writeFileSync(file, saved);
  const window = Object.assign(new EventEmitter(), { bounds: { x: 10, y: 40, width: 800, height: 600 }, full: false, small: false,
    getBounds() { return this.bounds; }, isDestroyed: () => false, isFullScreen() { return this.full; }, isMinimized() { return this.small; } });
  const timers = new Map(); let id = 0; let moving = false;
  const state = createWindowState({ file, screen: { getDisplayMatching: () => ({ workArea: area }) }, isTransitioning: () => moving,
    setTimer: fn => { timers.set(++id, fn); return id; }, clearTimer: key => timers.delete(key) });
  return { file, window, state, timers, moving: value => { moving = value; }, elapse() { for (const [key, fn] of [...timers]) { timers.delete(key); fn(); } }, read: () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null };
}

test('a first launch uses the default size and lets macOS place it', t => {
  assert.deepEqual(fixture(t).state.bounds(), { width: 1280, height: 820 });
});
test('damaged or impossible saved places are ignored', t => {
  for (const saved of ['not json', '{}', '{"bounds":{"x":0,"y":0,"width":-5,"height":600}}', '{"bounds":{"x":null,"y":0,"width":800,"height":600}}', '{"bounds":{"x":1e9,"y":0,"width":800,"height":600}}'])
    assert.deepEqual(fixture(t, saved).state.bounds(), { width: 1280, height: 820 }, saved);
});
test('a window left on a display that has gone comes back whole on the one that is left', () => {
  assert.deepEqual(fitWindow({ x: 3000, y: -900, width: 1600, height: 1000 }, area), { x: 0, y: 25, width: 1440, height: 875 });
  assert.deepEqual(fitWindow({ x: 3000, y: 200, width: 900, height: 600 }, area), { x: 540, y: 200, width: 900, height: 600 });
  assert.deepEqual(fitWindow({ x: 10, y: 40, width: 300, height: 200 }, area), { x: 10, y: 40, width: 720, height: 540 });
});
test('a drag is written once, after it settles, and never in full screen, minimised or mid-animation', t => {
  const h = fixture(t);
  h.state.track(h.window);
  for (let i = 0; i < 20; i++) h.window.emit('move');
  assert.equal(h.timers.size, 1);
  assert.equal(h.read(), null);
  h.elapse();
  assert.deepEqual(h.read(), { bounds: { x: 10, y: 40, width: 800, height: 600 } });
  h.window.bounds = { x: 0, y: 0, width: 1440, height: 900 };
  h.window.full = true; h.window.emit('resize'); h.elapse(); h.window.full = false;
  h.window.small = true; h.state.save(); h.window.small = false;
  h.moving(true); h.state.save(); h.moving(false);
  assert.equal(h.read().bounds.width, 800);
  h.state.save();
  assert.equal(h.read().bounds.width, 1440);
  assert.deepEqual(h.state.bounds(), { x: 0, y: 25, width: 1440, height: 875 });
});
test('crashes far apart are retried, three in a minute are not', () => {
  let now = 0;
  const guard = createCrashGuard({ now: () => now });
  for (let i = 0; i < 5; i++) { now += 60_000; assert.equal(guard.retry(), true); }
  now += 60_000;
  assert.deepEqual([guard.retry(), guard.retry(), guard.retry()], [true, true, false]);
  guard.reset();
  assert.equal(guard.retry(), true);
});
test('an update is a changed app file, not a missing one or one that never existed', t => {
  const { file } = fixture(t, 'old build');
  const watch = createUpdateWatch({ file, fs });
  assert.equal(watch.replaced(), false);
  fs.rmSync(file);
  assert.equal(watch.replaced(), false, 'half-way through an install');
  fs.writeFileSync(file, 'a newer build');
  assert.equal(watch.replaced(), true);
  assert.equal(createUpdateWatch({ file: file + '.none', fs }).replaced(), false);
});

test('the running copy restarts into an update only when nothing would be interrupted', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'main.cjs'), 'utf8');
  const code = source.slice(source.indexOf('function restartIntoUpdate()'), source.indexOf('function showWindow()'));
  const idle = { running: false, hasProgress: false, ringing: false };
  const run = (over = {}) => {
    const calls = [];
    const result = require('node:vm').runInNewContext(`${code}; restartIntoUpdate()`, { quitting: false, smokeTest: false, timerMenuState: idle, islandAudio: null,
      updateWatch: { replaced: () => true }, process: { argv: ['/app', '--background', '--timer-port=1'] },
      app: { relaunch: options => calls.push([...options.args]), quit: () => calls.push('quit') }, ...over });
    return [result, calls];
  };
  assert.deepEqual(run(), [true, [['--timer-port=1'], 'quit']], 'and comes back with its window');
  for (const over of [{ quitting: true }, { timerMenuState: { ...idle, running: true } }, { timerMenuState: { ...idle, hasProgress: true } }, { timerMenuState: { ...idle, ringing: true } },
    { islandAudio: { playing: true } }, { updateWatch: { replaced: () => false } }, { updateWatch: undefined }]) assert.deepEqual(run(over), [false, []]);
});
