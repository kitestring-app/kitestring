const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createIsland, islandBounds, usableArea, islandWanted, islandResumable, validSize, ISLAND_URL } = require('../island.cjs');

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
    showInactive() { this.shown = true; this.orders = (this.orders ?? 0) + 1; }
    hide() { this.shown = false; this.orders = (this.orders ?? 0) + 1; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    loadURL(url) { this.loaded = url; return Promise.resolve(); }
  }
  const display = { id: 1, workArea: { x: 0, y: 25, width: 1512, height: 920 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display, getAllDisplays: () => [display] });
  const timers = [];
  const clock = { now: 10_000, hidden: false };
  const island = createIsland({ BrowserWindow: FakeWindow, screen, platform: 'darwin', now: () => clock.now, isHidden: () => clock.hidden,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } });
  return { island, windows, screen, timers, clock, Window: FakeWindow, elapse: () => { for (const t of timers.splice(0)) t.fn(); } };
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
  assert.equal(w.options.type, 'panel', 'a panel is what floats over another app in full screen');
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
  assert.deepEqual(w.bounds, { width: 352, height: 284, x: 476, y: 31 }, 'from the resting pill\'s own left edge');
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

test('stays for Undo after a Reset or Skip with no audio, and goes when the offer ends', () => {
  const h = fixture();
  const feed = timer => h.island.setWanted(islandWanted(timer, null), islandResumable(timer, null));
  const idle = { running: false, hasProgress: false, ringing: false, sounding: false };
  h.island.setEnabled(true);
  feed({ ...idle, undoable: true });
  assert.equal(h.windows.length, 0, 'an offer alone never opens the pill');
  feed({ ...idle, running: true, hasProgress: true });
  const [w] = h.windows;
  feed({ ...idle, undoable: true });
  assert.equal(w.destroyed, false, 'the Undo button is on screen');
  feed({ ...idle, undoable: false });
  assert.equal(w.destroyed, true, 'the offer ended');
  feed({ ...idle, running: true }); feed({ ...idle, undoable: true }); feed({ ...idle, running: true, hasProgress: true });
  assert.equal(h.windows[1].destroyed, false, 'Undo puts the block back and the pill stays');
  assert.equal(h.timers.length, 0);
});

test('steps aside while the main window is in front and returns when it leaves', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setCovered(true); h.island.setWanted(true);
  const [w] = h.windows;
  w.emit('ready-to-show');
  assert.equal(w.shown, false, 'never flashes over its own app');
  h.island.setCovered(false); h.elapse();
  assert.equal(w.shown, true);
  const orders = w.orders;
  for (let tick = 0; tick < 5; tick++) h.island.setWanted(true);
  assert.equal(w.orders, orders, 'the timer feed does not re-order the window every second');
  h.island.setCovered(true); h.elapse();
  assert.equal(w.shown, false);
  assert.equal(w.destroyed, false, 'kept loaded so it is back at once');
  h.island.setCovered(false); h.island.setWanted(false);
  assert.equal(w.destroyed, true);
});

/** The pill on screen over another app, as when Finder is in front. */
function overFinder() {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  w.emit('ready-to-show');
  assert.equal(w.shown, true);
  const press = () => w.webContents.emit('before-mouse-event', {}, { type: 'mouseDown' });
  return { ...h, w, press };
}

test('a press that makes macOS activate Kitestring still lands: the pill never leaves under the pointer', () => {
  for (const order of ['activation first', 'press first']) {
    const h = overFinder();
    if (order === 'activation first') { h.island.setCovered(true); h.press(); }
    else { h.press(); h.island.setCovered(true); }
    h.clock.now += 100; h.island.setCovered(true);
    h.elapse(); h.island.setWanted(true);
    assert.equal(h.w.shown, true, order);
  }
});

test('switching to the main window on purpose hides the pill, even right after a press on it', () => {
  const h = overFinder();
  h.island.setCovered(true);
  assert.equal(h.w.shown, true, 'waits for the focus events to settle');
  h.elapse();
  assert.equal(h.w.shown, false);
  const again = overFinder();
  again.press();
  again.island.setCovered(true, { sure: true });
  assert.equal(again.w.shown, false, 'the time on the pill opens the main window');
  const later = overFinder();
  later.press(); later.clock.now += 1000;
  later.island.setCovered(true); later.elapse();
  assert.equal(later.w.shown, false, 'an old press does not count');
});

test('a quick switch away and back settles on where it ended', () => {
  const h = overFinder(), orders = h.w.orders;
  h.island.setCovered(true); h.island.setCovered(false);
  assert.equal(h.timers.length, 0);
  assert.equal(h.w.orders, orders, 'no flicker');
});

test('Cmd+H stays hidden: the pill does not bring the app back, and returns once it is shown again', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setCovered(true); h.island.setWanted(true);
  const [w] = h.windows;
  w.emit('ready-to-show');
  h.island.setCovered(false); // the main window loses focus as macOS hides the app
  h.clock.hidden = true; h.elapse();
  for (let tick = 0; tick < 3; tick++) h.island.setWanted(true);
  assert.equal(w.shown, false);
  assert.equal(h.timers.length, 1, 'one check waiting, however often the timer reports');
  h.elapse();
  assert.equal(w.shown, false);
  h.clock.hidden = false; h.elapse();
  assert.equal(w.shown, true);
  h.clock.hidden = true; h.island.setCovered(true); h.elapse(); h.island.setCovered(false); h.elapse();
  h.island.setWanted(false);
  assert.equal(h.timers.length, 0, 'nothing left running once the pill closes');
});

test('a pill opened while the app is hidden waits too', () => {
  const h = fixture();
  h.clock.hidden = true;
  h.island.setEnabled(true); h.island.setWanted(true);
  h.windows[0].emit('ready-to-show');
  assert.equal(h.windows[0].shown, false);
});

test('drags to a new spot, stays on a visible display, and snaps home when dropped there', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  assert.equal(h.island.drag({ phase: 'move', x: 10, y: 10 }), false, 'no move without a start');
  for (const bad of [null, {}, { phase: 'start', x: NaN, y: 1 }, { phase: 'start', x: 1e9, y: 1 }, { phase: 'fly', x: 1, y: 1 }]) assert.equal(h.island.drag(bad), false);
  assert.equal(h.island.drag({ phase: 'start', x: 756, y: 50 }), true);
  assert.equal(h.island.drag({ phase: 'move', x: 356, y: 250 }), true);
  assert.deepEqual(w.bounds, { width: 240, height: 44, x: 236, y: 231 });
  h.island.resize({ width: 400, height: 50 });
  assert.deepEqual(w.bounds, { width: 400, height: 50, x: 156, y: 231 }, 'grows around the same centre');
  h.island.drag({ phase: 'end', x: -5000, y: 9000 });
  assert.deepEqual(w.bounds, { width: 400, height: 50, x: 0, y: 895 }, 'pulled back inside the work area');
  assert.deepEqual(h.island.snapshot().anchor, { x: 200, y: 895 });
  h.island.drag({ phase: 'start', x: 200, y: 900 });
  h.island.drag({ phase: 'end', x: 766, y: 46 });
  assert.equal(h.island.snapshot().anchor, null, 'dropped near home: back to the default');
  assert.deepEqual(w.bounds, { width: 400, height: 50, x: 556, y: 31 });
});

test('remembers the dragged spot across launches and ignores a damaged file', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'island-')), 'island.json');
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 25, width: 1512, height: 920 } }) });
  class W extends EventEmitter {
    constructor(o) { super(); this.bounds = { x: o.x, y: o.y, width: o.width, height: o.height }; this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setBounds(b) { this.bounds = b; } getBounds() { return this.bounds; } isDestroyed() { return false; } isVisible() { return true; } loadURL() { return Promise.resolve(); }
  }
  const make = () => { const windows = []; class T extends W { constructor(o) { super(o); windows.push(this); } }
    const island = createIsland({ BrowserWindow: T, screen, platform: 'darwin', stateFile: file }); island.setEnabled(true); island.setWanted(true); return { island, w: windows[0] }; };
  const a = make();
  assert.deepEqual(a.w.bounds, { width: 240, height: 44, x: 636, y: 31 });
  a.island.drag({ phase: 'start', x: 756, y: 40 }); a.island.drag({ phase: 'end', x: 1156, y: 340 });
  assert.deepEqual(make().w.bounds, { width: 240, height: 44, x: 1036, y: 331 }, 'opens where it was left');
  fs.writeFileSync(file, '{"anchor":{"x":"left","y":null}}');
  assert.deepEqual(make().w.bounds, { width: 240, height: 44, x: 636, y: 31 });
  fs.writeFileSync(file, 'not json');
  assert.deepEqual(make().w.bounds, { width: 240, height: 44, x: 636, y: 31 });
});

test('shows as soon as it is ready when nothing covers it, and other platforms get an ordinary window', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  assert.equal(w.shown, false);
  w.emit('ready-to-show');
  assert.equal(w.shown, true);
  const windows = [];
  class Plain extends EventEmitter { constructor(o) { super(); this.options = o; windows.push(this); this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} }); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} isDestroyed() { return false; } loadURL() { return Promise.resolve(); } }
  const other = createIsland({ BrowserWindow: Plain, screen: h.screen, platform: 'linux' });
  other.setEnabled(true); other.setWanted(true);
  assert.equal('type' in windows[0].options, false);
});

test('parks at the very bottom and in the corners even while the player is open, and opens away from the edge', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  const side = () => w.webContents.sent.filter(([channel]) => channel === 'desktop:island-side').at(-1)[1];
  h.island.resize({ width: 200, height: 54 });
  assert.deepEqual(side(), { up: false, align: 'left' });
  h.island.resize({ width: 352, height: 282 }); // the pointer is on the pill, so its player is open
  h.island.drag({ phase: 'start', x: 756, y: 50 });
  h.island.drag({ phase: 'end', x: 756, y: 5000 });
  // Work area ends at 945: the resting pill's lowest spot is 891, and that is what is saved.
  assert.equal(h.island.snapshot().anchor.y, 891);
  assert.deepEqual(side(), { up: true, align: 'left' });
  assert.deepEqual(w.bounds, { width: 352, height: 282, x: 656, y: 663 }, 'opens upwards, bottom edge on the pill');
  h.island.resize({ width: 200, height: 54 });
  assert.deepEqual(w.bounds, { width: 200, height: 54, x: 656, y: 891 });

  h.island.resize({ width: 352, height: 282 });
  h.island.drag({ phase: 'start', x: 756, y: 900 });
  h.island.drag({ phase: 'end', x: 5000, y: 900 });
  assert.deepEqual(side(), { up: true, align: 'right' });
  assert.equal(w.bounds.x + w.bounds.width, 1512);
  h.island.resize({ width: 200, height: 54 });
  assert.deepEqual(w.bounds, { width: 200, height: 54, x: 1312, y: 891 }, 'flush in the corner once closed');
  h.island.drag({ phase: 'start', x: 1400, y: 900 });
  h.island.drag({ phase: 'end', x: -5000, y: 300 });
  assert.deepEqual(side(), { up: false, align: 'left' });
  assert.equal(w.bounds.x, 0);
});

test('once the app is quitting the pill is gone for good, whatever arrives while the app shuts down', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setCovered(true); h.island.setWanted(true);
  assert.equal(h.windows.length, 1);
  h.island.dispose();
  assert.equal(h.windows[0].destroyed, true);
  // The main window closing uncovers the pill, and timer, audio and setting updates still arrive while data is flushed.
  h.island.setCovered(false); h.island.setWanted(true); h.island.setWanted(false, true); h.island.setEnabled(false); h.island.setEnabled(true); h.island.setWanted(true);
  h.elapse();
  assert.equal(h.windows.length, 1, 'a window opened now would keep the app from quitting');
  assert.equal(h.timers.length, 0);
});

test('opening on hover never moves the resting pill: it grows at one end only', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  const rest = { width: 200, height: 54 };
  h.island.resize({ ...rest, rest });
  assert.equal(w.bounds.x, 656);
  h.island.resize({ width: 416, height: 54, rest });
  assert.deepEqual(w.bounds, { width: 416, height: 54, x: 656, y: 31 }, 'the left end, where the time and Pause are, stays put');
  h.island.resize({ width: 416, height: 284, rest });
  assert.equal(w.bounds.x, 656);
  // Near the right edge it grows the other way and the right end stays put.
  h.island.resize({ ...rest, rest });
  h.island.drag({ phase: 'start', x: 700, y: 50 }); h.island.drag({ phase: 'end', x: 5000, y: 300 });
  assert.equal(w.bounds.x + w.bounds.width, 1512);
  h.island.resize({ width: 416, height: 54, rest });
  assert.equal(w.bounds.x + w.bounds.width, 1512);
  for (const bad of [{ ...rest, rest: null }, { ...rest, rest: { width: 1 } }, { ...rest, rest: { ...rest, x: 1 } }]) assert.equal(h.island.resize(bad), false);
});

test('an auto-hiding menu bar does not put the pill behind the camera notch', () => {
  const bounds = { x: 0, y: 0, width: 1512, height: 982 };
  const hidden = { internal: true, bounds, workArea: bounds };
  assert.deepEqual(usableArea(hidden), { x: 0, y: 37, width: 1512, height: 945 });
  assert.equal(islandBounds({ width: 200, height: 54 }, hidden).y, 43);
  assert.equal(islandBounds({ width: 200, height: 54 }, hidden, { x: 756, y: 0 }).y, 37, 'nor when dragged there');
  const shown = { internal: true, bounds, workArea: { x: 0, y: 38, width: 1512, height: 944 } };
  assert.deepEqual(usableArea(shown), shown.workArea, 'the menu bar already covers it');
  for (const [width, height] of [[1470, 956], [1710, 1107], [1728, 1117], [1800, 1169]]) {
    const area = usableArea({ internal: true, bounds: { x: 0, y: 0, width, height }, workArea: { x: 0, y: 0, width, height } });
    assert.ok(area.y >= 32 && area.y <= 45, `${width}x${height}: ${area.y}`);
  }
  // No notch: a 16:10 MacBook, and any external display whatever its shape.
  for (const display of [{ internal: true, bounds: { x: 0, y: 0, width: 1440, height: 900 } }, { internal: false, bounds }, { internal: true, bounds: { x: 0, y: 0, width: 2240, height: 1260 } }])
    assert.equal(usableArea({ ...display, workArea: display.bounds }).y, 0);
});

test('follows the menu bar when another display becomes the main one', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  const [w] = h.windows;
  const external = { id: 2, workArea: { x: 1512, y: 25, width: 1920, height: 1055 } };
  h.screen.getAllDisplays = () => [{ id: 1, workArea: { x: 0, y: 0, width: 1512, height: 982 } }, external];
  h.screen.getPrimaryDisplay = () => external;
  h.screen.emit('display-metrics-changed');
  assert.deepEqual(w.bounds, { width: 240, height: 44, x: 2352, y: 31 });
});

test('a block that ends mid-drag keeps the spot reached so far', () => {
  const h = fixture();
  h.island.setEnabled(true); h.island.setWanted(true);
  h.island.drag({ phase: 'start', x: 756, y: 50 }); h.island.drag({ phase: 'move', x: 356, y: 250 });
  h.island.setWanted(false);
  assert.deepEqual(h.island.snapshot().anchor, { x: 356, y: 231 });
  h.island.setWanted(true);
  assert.equal(h.windows[1].bounds.x, 236);
  assert.equal(h.island.drag({ phase: 'move', x: 1, y: 1 }), false, 'the old drag is over');
});

test('a pill page that keeps dying is retried twice, then left closed until the setting is toggled', () => {
  const h = fixture();
  const quiet = console.error; console.error = () => {};
  try {
    h.island.setEnabled(true); h.island.setWanted(true);
    for (let i = 0; i < 6; i++) { h.windows.at(-1).webContents.emit('render-process-gone'); h.island.setWanted(true); }
    assert.equal(h.windows.length, 3);
    h.island.setEnabled(false); h.island.setEnabled(true);
    assert.equal(h.windows.length, 4);
  } finally { console.error = quiet; }
});

test('the pill is told to stay behind when it opens, before it is shown', () => {
  const h = fixture(), told = [];
  class Window extends h.Window {}
  const island = createIsland({ BrowserWindow: Window, screen: h.screen, platform: 'darwin', stayBehind: (window, options) => told.push([window.shown, options]) });
  island.setEnabled(true); island.setWanted(true);
  assert.equal(told.length, 1);
  assert.ok(!told[0][0]); assert.deepEqual(told[0][1], { platform: 'darwin' });
  island.dispose();
});
