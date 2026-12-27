const path = require('node:path');
const { APP_ORIGIN } = require('./security.cjs');
const { readJSON, writeJSON } = require('./native-services.cjs');
const panel = require('./panel.cjs');
const ISLAND_URL = `${APP_ORIGIN}/?mini=1&island=1`;
const LIMITS = Object.freeze({ minWidth: 120, maxWidth: 560, minHeight: 36, maxHeight: 300 });
const plainSize = value => !!value && typeof value === 'object' && !Array.isArray(value) && Number.isFinite(value.width) && Number.isFinite(value.height) && value.width > 0 && value.height > 0;
/** The window's size, plus (optionally) the size the pill has at rest, with nothing opened by hover. */
const validSize = value => plainSize(value) && Object.keys(value).every(key => ['width', 'height', 'rest'].includes(key)) &&
  (value.rest === undefined || (plainSize(value.rest) && Object.keys(value.rest).length === 2));
/** A pill wider or taller than the limits still gets a window, just a capped one, never a stale size. */
const clampSize = value => ({ width: Math.min(LIMITS.maxWidth, Math.max(LIMITS.minWidth, value.width)), height: Math.min(LIMITS.maxHeight, Math.max(LIMITS.minHeight, value.height)) });
/**
 * How far the camera notch reaches down a display. The usable area normally starts below the menu bar, which hides the
 * notch, but with an auto-hiding menu bar it starts at the very top and the pill would sit behind the camera. macOS
 * does not hand Electron the notch, so it is read from the shape: a notched MacBook screen is a 16:10 panel plus the
 * strip beside the camera (1512 x 982 is 1512 x 945 plus 37).
 */
function notchHeight(display) {
  if (!display?.internal || !display.bounds) return 0;
  const strip = Math.round(display.bounds.height - display.bounds.width * 0.625);
  return strip >= 24 && strip <= 60 ? strip : 0;
}
/** The part of a display the pill may use: the work area, less any notch the menu bar is not already covering. */
function usableArea(display) {
  const area = display.workArea, top = Math.max(area.y, (display.bounds?.y ?? area.y) + notchHeight(display));
  return { x: area.x, y: top, width: area.width, height: area.height - (top - area.y) };
}
/** Top centre of the display's usable area, just under the menu bar (and the notch, which sits inside it). */
/** With an anchor (the pill's top centre where the person dragged it), the pill sits there, pulled back inside the display. */
function islandBounds(size, display, anchor = null) {
  const area = usableArea(display);
  const width = Math.round(Math.min(area.width, size.width)), height = Math.round(Math.min(area.height, size.height));
  if (!anchor) return { width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + 6) };
  const within = (value, low, high) => Math.round(Math.min(Math.max(value, low), Math.max(low, high)));
  return { width, height, x: within(anchor.x - width / 2, area.x, area.x + area.width - width), y: within(anchor.y, area.y, area.y + area.height - height) };
}
const validPoint = value => !!value && typeof value === 'object' && Number.isFinite(value.x) && Number.isFinite(value.y) && Math.abs(value.x) < 1e6 && Math.abs(value.y) < 1e6;
/** Dropped this close to its home under the menu bar, the pill snaps back and follows the default again. */
const SNAP_HOME = 28;
/** Anything taller than this is the pill with its player open; the resting pill is about 54 points. */
const REST_MAX_HEIGHT = 90;
/** Which way a parked pill opens, so its player stays on screen and the pill itself does not move under the pointer. */
function islandSide(rest, area) {
  return {
    up: rest.y + LIMITS.maxHeight > area.y + area.height && rest.y + rest.height - LIMITS.maxHeight >= area.y,
    // Always one end or the other, never the middle: growing from the centre slid Pause away from under the pointer.
    align: rest.x + LIMITS.maxWidth > area.x + area.width ? 'right' : 'left',
  };
}
/** The window around the pill: it grows away from the near edges and keeps the pill's own edge where it rests. */
function parkedBounds(size, rest, area) {
  const { up, align } = islandSide(rest, area);
  const width = Math.round(Math.min(area.width, size.width)), height = Math.round(Math.min(area.height, size.height));
  const x = align === 'right' ? rest.x + rest.width - width : rest.x;
  const y = up ? rest.y + rest.height - height : rest.y;
  const within = (value, low, span) => Math.round(Math.min(Math.max(value, low), low + span));
  return { width, height, x: within(x, area.x, area.width - width), y: within(y, area.y, area.height - height) };
}

/**
 * The Mac's top-of-screen island: a small always-on-top pill with the timer and music, on every Space and over
 * full-screen apps. It exists only while something is live (a block in progress, an alarm, or sound actually
 * playing) and the person has not turned it off. It steps aside while the Kitestring window itself is in front,
 * which already shows the same pill, and it lingers a few seconds after a pause so the play button is still there.
 * It never takes keyboard focus from the app you are working in.
 */
const LINGER_MS = 8000;
/** Switching apps sends a burst of focus events, in no fixed order. The pill follows where they settle. */
const SETTLE_MS = 200;
/** A press on the pill can make macOS activate Kitestring, with its events landing just before or after the press. */
const PRESS_MS = 500;
const HIDDEN_CHECK_MS = 1000;
function safeRead(file) { try { return readJSON(file); } catch { return null; } }
function createIsland({ BrowserWindow, screen, smokeTest = false, platform = process.platform, lingerMs = LINGER_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now, stateFile = null, isHidden = () => false, stayBehind = panel.stayBehind }) {
  // enabled is unknown until the dashboard reports the saved setting, so a person who turned it off never sees a flash.
  let window = null, enabled = null, wanted = false, covered = false, settle = null, hiddenCheck = null, pressedAt = -Infinity, linger = null, shown = null, size = { width: 240, height: 44 }, rest = size, drag = null, crashes = [];
  // Where the person dragged the pill (its top centre, in screen points), or null for the default spot. Remembered across launches.
  const saved = stateFile ? safeRead(stateFile) : null;
  let anchor = validPoint(saved?.anchor) ? { x: saved.anchor.x, y: saved.anchor.y } : null;
  // The menu-bar display (where the notch is); the cursor's display if the platform cannot say.
  const primary = () => screen.getPrimaryDisplay?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // The island is an extra: nothing it does may throw into the timer feed or the main window's IPC.
  // A window that fails to open is not retried until the person turns the setting off and on again.
  let failed = false;
  // Set once the app starts quitting. A pill opened after that is a window nobody closes, which keeps the app running.
  let disposed = false;
  const safely = (fn, fallback) => { try { return fn(); } catch (error) { failed = true; try { close(); } catch { window = null; } console.error('[island]', error); return fallback; } };
  // A dragged pill belongs to whichever display is nearest its spot now, so unplugging a monitor brings it back on screen.
  const home = () => anchor ? (screen.getDisplayNearestPoint?.({ x: Math.round(anchor.x), y: Math.round(anchor.y) }) ?? primary()) : primary();
  // Where the pill sits when closed. Dragging, clamping and saving all use this, never the taller window of an open player.
  const resting = () => islandBounds(rest, home(), anchor);
  const bounds = () => parkedBounds(size, resting(), usableArea(home()));
  const place = () => safely(() => {
    if (!window || window.isDestroyed()) return;
    window.setBounds(bounds());
    window.webContents.send('desktop:island-side', islandSide(resting(), usableArea(home())));
  });
  const remember = () => { if (stateFile) { try { writeJSON(stateFile, { anchor }); } catch { /* A position that fails to save must not disturb the timer. */ } } };
  /** The pill reports a drag in screen points: start, each move, end. Only the island's own window may call this. */
  function dragTo(value) {
    if (!value || typeof value !== 'object' || !validPoint(value) || !window || window.isDestroyed()) return false;
    if (value.phase === 'start') {
      const b = resting();
      drag = { from: { x: b.x + b.width / 2, y: b.y }, pointer: { x: value.x, y: value.y } };
      return true;
    }
    if (!drag || (value.phase !== 'move' && value.phase !== 'end')) return false;
    anchor = { x: drag.from.x + value.x - drag.pointer.x, y: drag.from.y + value.y - drag.pointer.y };
    if (value.phase === 'end') {
      drag = null;
      const start = islandBounds(rest, primary());
      if (Math.hypot(anchor.x - (start.x + start.width / 2), anchor.y - start.y) <= SNAP_HOME) anchor = null;
      else { const b = resting(); anchor = { x: b.x + b.width / 2, y: b.y }; }
      remember();
    }
    place();
    return true;
  }
  const metrics = () => place();
  function close() {
    if (hiddenCheck !== null) { clearTimer(hiddenCheck); hiddenCheck = null; }
    // A block can end mid-drag. The spot reached so far is where the person was putting it.
    if (drag) { drag = null; if (anchor) { const b = resting(); anchor = { x: b.x + b.width / 2, y: b.y }; } remember(); }
    // Out of sight first: closing a window that is on screen makes macOS look for another of ours to bring forward.
    if (window && !window.isDestroyed()) { window.hide?.(); window.destroy(); } window = null;
  }
  /** The pill's page died or would not load. The next tick opens a fresh one, unless it keeps happening. */
  function lost() {
    const at = now();
    crashes = [...crashes.filter(t => at - t < 60_000), at];
    if (crashes.length >= 3) { failed = true; crashes = []; console.error('[island] closed after repeated failures'); }
    close();
  }
  function open() {
    if (window && !window.isDestroyed()) return;
    const created = new BrowserWindow({
      // A nonactivating panel is the only kind of window macOS lets a regular (Dock) app float over another app's
      // full-screen Space; an ordinary always-on-top window stays behind on the desktop Space.
      ...(platform === 'darwin' ? { type: 'panel' } : {}),
      ...bounds(), show: false, frame: false, transparent: true, hasShadow: false, roundedCorners: false,
      backgroundColor: '#00000000', resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
        additionalArguments: ['--mini-timer', ...(smokeTest ? ['--smoke-test'] : [])] },
    });
    window = created; let ready = false; created.islandReady = () => ready; shown = null;
    stayBehind(created, { platform });
    created.setAlwaysOnTop(true, 'status');
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    if (platform === 'darwin') created.setWindowButtonVisibility?.(false);
    const guard = (event, url) => { if ((event.url ?? url) !== ISLAND_URL) event.preventDefault(); };
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) created.webContents.on(event, guard);
    created.webContents.on('will-attach-webview', event => event.preventDefault());
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('render-process-gone', () => { if (window === created) lost(); });
    // Kitestring coming forward because the pill was pressed is not the person switching to it. Hiding the pill then
    // took it away between the press and the release, so Pause never happened.
    created.webContents.on('before-mouse-event', (_event, mouse) => { if (mouse?.type === 'mouseDown') { pressedAt = now(); if (settle?.value) stopSettle(); } });
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(name, metrics);
    created.on('closed', () => {
      for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.removeListener(name, metrics);
      if (window === created) window = null;
    });
    created.once('ready-to-show', () => { ready = true; if (window === created) sync(); });
    void created.loadURL(ISLAND_URL).catch(() => { if (window === created) lost(); });
  }
  const stopSettle = () => { if (settle) { clearTimer(settle.timer); settle = null; } };
  const stopLinger = () => { if (linger !== null) { clearTimer(linger); linger = null; } };
  const sync = () => safely(() => {
    if (disposed || !(enabled === true && (wanted || linger !== null) && !failed)) { stopLinger(); close(); return; }
    open();
    // In front of its own app the pill would sit on top of its twin: keep the window, just out of sight.
    if (!window || window.isDestroyed() || !window.islandReady?.()) return;
    // Only on a change: this runs on every tick of the timer feed, and re-ordering the window each second is not free.
    if (shown === !covered) return;
    // Showing any window brings the whole app back, so after Cmd+H the pill stays away with the rest. macOS does not
    // say when the app is shown again without being activated, so look again until it is.
    if (!covered && isHidden()) { hiddenCheck ??= setTimer(() => { hiddenCheck = null; sync(); }, HIDDEN_CHECK_MS); return; }
    shown = !covered;
    if (covered) window.hide?.(); else window.showInactive?.();
  });
  return {
    setEnabled(value) { if (typeof value !== 'boolean') return false; if (value !== enabled) failed = false; enabled = value; sync(); return true; },
    /** `resumable`: nothing is live now, but something the pill controls was just paused. It stays a few seconds, then goes. */
    setWanted(value, resumable = false) {
      const next = !!value, was = wanted || linger !== null;
      wanted = next;
      if (next || !resumable || !was) stopLinger();
      else if (linger === null && !disposed) linger = setTimer(() => { linger = null; sync(); }, lingerMs);
      sync();
    },
    /** The main window came to the front (true) or left it (false). `sure`: the person did it, on purpose, just now. */
    setCovered(value, { sure = false } = {}) {
      const next = !!value;
      stopSettle();
      if (sure) pressedAt = -Infinity;
      else if (next && now() - pressedAt < PRESS_MS) return;
      const apply = () => { settle = null; covered = next; sync(); };
      // Nothing on screen to flicker, or the person asked for the main window: no need to wait.
      if (sure || !window || next === covered) apply(); else settle = { value: next, timer: setTimer(apply, SETTLE_MS) };
    },
    drag: dragTo,
    resize(value) { if (!validSize(value)) return false; size = clampSize(value); if (value.rest) rest = clampSize(value.rest); else if (size.height <= REST_MAX_HEIGHT) rest = size; place(); return true; },
    /** The app is quitting: close the pill and never open another, whatever still arrives while it shuts down. */
    dispose() { disposed = true; stopSettle(); stopLinger(); close(); },
    send(channel, value) { safely(() => { if (window && !window.isDestroyed()) window.webContents.send(channel, value); }); },
    trusted(event) { return safely(() => !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === ISLAND_URL, false); },
    snapshot: () => window && !window.isDestroyed() ? { bounds: window.getBounds(), visible: window.isVisible(), enabled, anchor } : { enabled, open: false, anchor },
  };
}
/** Live means a block is running or paused part-way, an alarm is ringing, or sound is actually playing. Audio that is
 *  only loaded (a paused station) is not live: it used to keep the pill over other apps for good. */
const islandWanted = (timer, audio) => !!(timer?.running || timer?.hasProgress || timer?.ringing || timer?.sounding || audio?.playing);
/** Not live, but audio is loaded and paused, or the block just reset or skipped can be undone: worth a short linger,
 *  never a reason to open. The dashboard withdraws `undoable` when the offer ends, which closes the pill. */
const islandResumable = (timer, audio) => !islandWanted(timer, audio) && !!(audio?.available || timer?.undoable);
module.exports = { createIsland, islandBounds, usableArea, islandWanted, islandResumable, LINGER_MS, validSize, clampSize, ISLAND_URL, LIMITS };
