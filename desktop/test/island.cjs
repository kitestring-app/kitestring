const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIsland, islandBounds, islandWanted, islandResumable, validSize, ISLAND_URL } = require('../island.cjs');

function fixture() {
  const windows = [];
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.bounds = { x: options.x, y: options.y, width: options.width, height: options.height };
      this.destroyed = false; this.shown = false; this.level = null; this.spaces = null; this.loaded = null; windows.push(this);
      this.webContents = Object.assign(new EventEmitter(), { sent: [], send: (...args) => this.webContents.sent.push(args), setWindowOpenHandler() {}, mainFrame: { url: ISLAND_URL } });
    }
    setAlwaysOnTop(on, level) { this.level = [on, level]; }
    setVisibleOnAllWorkspaces(on, options) { this.spaces = [on, options]; }
    setBounds(b) { this.bounds = b; }
    getBounds() { return this.bounds; }
    isVisible() { return this.shown; }
    showInactive() { this.shown = true; }
    hide() { this.shown = false; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    loadURL(url) { this.loaded = url; return Promise.resolve(); }
  }
  const display = { id: 1, workArea: { x: 0, y: 25, width: 1512, height: 920 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display, getAllDisplays: () => [display] });
  const timers = [];
  const island = createIsland({ BrowserWindow: FakeWindow, screen, platform: 'darwin',
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } });
  return { island, windows, screen, timers, elapse: () => { for (const t of timers.splice(0)) t.fn(); } };
}

test('opens only while live and enabled, never focusable, over every Space and full-screen app', () => {
  const h = fixture();
  h.island.setWanted(true);
  assert.equal(h.windows.length, 0, 'waits for the saved setting before ever showing');
  h.island.setWanted(false);
  h.island.setEnabled(true);
  assert.equal(h.windows.length, 0);
  h.island.setWanted(true);
  assert.equal(h.windows.length, 1);
  const [w] = h.windows;
  assert.equal(w.loaded, ISLAND_URL);
  assert.equal(w.options.focusable, false);
  assert.equal(w.options.transparent, true);
  assert.deepEqual(w.level, [true, 'status']);
  assert.deepEqual(w.spaces, [true, { visibleOnFullScreen: true, skipTransformProcessType: true }]);
  assert.ok(w.options.webPreferences.additionalArguments.includes('--mini-timer'));
  assert.equal(w.options.webPreferences.sandbox, true);
  h.island.setEnabled(false);
  assert.equal(w.destroyed, true);
  h.island.setEnabled(true);
  assert.equal(h.windows.length, 2);
  h.island.setWanted(false);
  assert.equal(h.windows[1].destroyed, true);
});

test('centres under the menu bar and follows the pill size within limits', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  assert.deepEqual(w.bounds, { width: 240, height: 44, x: 636, y: 31 });
  assert.equal(h.island.resize({ width: 400, height: 50 }), true);
  assert.deepEqual(w.bounds, { width: 400, height: 50, x: 556, y: 31 });
  for (const bad of [null, {}, { width: -1, height: 50 }, { width: NaN, height: 50 }, { width: 400, height: 50, x: 0 }]) assert.equal(h.island.resize(bad), false);
  assert.deepEqual(w.bounds, { width: 400, height: 50, x: 556, y: 31 });
  assert.equal(h.island.resize({ width: 616, height: 54 }), true, 'an over-wide pill is capped, not ignored');
  assert.deepEqual(w.bounds, { width: 560, height: 54, x: 476, y: 31 });
  assert.equal(h.island.resize({ width: 352, height: 284 }), true, 'the opened player fits under the pill');
  assert.deepEqual(w.bounds, { width: 352, height: 284, x: 580, y: 31 });
  assert.equal(h.island.resize({ width: 352, height: 900 }), true);
  assert.equal(w.bounds.height, 300);
  assert.equal(validSize({ width: 120, height: 36 }), true);
  assert.deepEqual(islandBounds({ width: 2000, height: 50 }, { workArea: { x: 0, y: 0, width: 800, height: 600 } }), { width: 800, height: 50, x: 0, y: 6 });
});

test('trusts only its own main frame at the island URL', () => {
  const h = fixture();
  assert.equal(h.island.trusted({ sender: {}, senderFrame: {} }), false);
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  const frame = w.webContents.mainFrame;
  assert.equal(h.island.trusted({ sender: w.webContents, senderFrame: frame }), true);
  assert.equal(h.island.trusted({ sender: w.webContents, senderFrame: { url: ISLAND_URL } }), false);
  frame.url = 'app://custom-pomodoro/?mini=1';
  assert.equal(h.island.trusted({ sender: w.webContents, senderFrame: frame }), false);
  h.island.send('desktop:timer-state', { running: true });
  assert.deepEqual(w.webContents.sent, [['desktop:timer-state', { running: true }]]);
});

test('is live while a block runs or is part-way, or sound is playing; loaded but paused audio is not live', () => {
  assert.equal(islandWanted({ running: false, hasProgress: false }, null), false);
  assert.equal(islandWanted({ running: true, hasProgress: false }, null), true);
  assert.equal(islandWanted({ running: false, hasProgress: true }, null), true);
  assert.equal(islandWanted({ running: false, hasProgress: false }, { available: true, playing: false }), false, 'a paused station does not hold the pill up');
  assert.equal(islandWanted({ running: false, hasProgress: false }, { available: true, playing: true }), true);
  assert.equal(islandResumable({ running: false, hasProgress: false }, { available: true, playing: false }), true);
  assert.equal(islandResumable({ running: true }, { available: true, playing: false }), false);
  assert.equal(islandResumable({ running: false }, null), false);
  assert.equal(islandWanted({ running: false, hasProgress: false, ringing: true }, null), true, 'stays while the alarm rings');
  assert.equal(islandWanted({ running: false, hasProgress: false, ringing: false, sounding: true }, null), true);
});

test('a failing island window never throws into the timer feed, and is not retried until re-enabled', () => {
  let attempts = 0;
  class Broken { constructor() { attempts++; throw new Error('no window'); } }
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1512, height: 920 } }) });
  const island = createIsland({ BrowserWindow: Broken, screen, platform: 'darwin' });
  const quiet = console.error; console.error = () => {};
  try {
    island.setEnabled(true);
    assert.doesNotThrow(() => island.setWanted(true));
    assert.doesNotThrow(() => island.setWanted(true));
    assert.equal(attempts, 1, 'no retry loop on every timer tick');
    assert.doesNotThrow(() => island.send('desktop:timer-state', {}));
    assert.doesNotThrow(() => island.resize({ width: 200, height: 40 }));
    assert.equal(island.trusted({ sender: {} }), false);
    island.setEnabled(false); island.setEnabled(true);
    assert.equal(attempts, 2, 'turning the setting off and on tries again');
  } finally { console.error = quiet; }
});

test('lingers briefly after a pause, then goes; paused audio alone never opens it', () => {
  const h = fixture();
  h.island.setEnabled(true);
  h.island.setWanted(false, true);
  assert.equal(h.windows.length, 0, 'the app opening with a paused station shows nothing');
  assert.equal(h.timers.length, 0);
  h.island.setWanted(true);
  const [w] = h.windows;
  h.island.setWanted(false, true); h.island.setWanted(false, true);
  assert.equal(w.destroyed, false, 'still there right after the pause');
  assert.equal(h.timers.length, 1, 'one countdown however often state is re-sent');
  assert.equal(h.timers[0].ms, 8000);
  h.island.setWanted(true);
  assert.equal(h.timers.length, 0, 'playing again cancels the countdown');
  h.island.setWanted(false, true);
  h.elapse();
  assert.equal(w.destroyed, true);
  h.island.setWanted(true); h.island.setWanted(false);
  assert.equal(h.windows[1].destroyed, true, 'a block that ends or resets goes at once');
});

test('steps aside while the main window is in front and returns when it leaves', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setCovered(true); h.island.setWanted(true);
  const [w] = h.windows;
  w.emit('ready-to-show');
  assert.equal(w.shown, false, 'never flashes over its own app');
  h.island.setCovered(false);
  assert.equal(w.shown, true);
  h.island.setCovered(true);
  assert.equal(w.shown, false);
  assert.equal(w.destroyed, false, 'kept loaded so it is back at once');
  h.island.setCovered(false); h.island.setWanted(false);
  assert.equal(w.destroyed, true);
});
