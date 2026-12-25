const path = require('node:path');
const { APP_ORIGIN } = require('./security.cjs');
const { readJSON, writeJSON } = require('./native-services.cjs');
const ISLAND_URL = `${APP_ORIGIN}/?mini=1&island=1`;
const LIMITS = Object.freeze({ minWidth: 120, maxWidth: 560, minHeight: 36, maxHeight: 300 });
const validSize = value => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 &&
  Number.isFinite(value.width) && Number.isFinite(value.height) && value.width > 0 && value.height > 0;
/** A pill wider or taller than the limits still gets a window, just a capped one, never a stale size. */
const clampSize = value => ({ width: Math.min(LIMITS.maxWidth, Math.max(LIMITS.minWidth, value.width)), height: Math.min(LIMITS.maxHeight, Math.max(LIMITS.minHeight, value.height)) });
/** Top centre of the display's usable area, just under the menu bar (and the notch, which sits inside it). */
/** With an anchor (the pill's top centre where the person dragged it), the pill sits there, pulled back inside the display. */
function islandBounds(size, display, anchor = null) {
  const area = display.workArea;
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
  const middle = rest.x + rest.width / 2, reach = LIMITS.maxWidth / 2;
  return {
    up: rest.y + LIMITS.maxHeight > area.y + area.height && rest.y + rest.height - LIMITS.maxHeight >= area.y,
    align: middle + reach > area.x + area.width ? 'right' : middle - reach < area.x ? 'left' : 'center',
  };
}
/** The window for a parked pill: it grows away from the near edges and keeps the pill's own edge where it rests. */
function parkedBounds(size, rest, area) {
  const { up, align } = islandSide(rest, area);
  const width = Math.round(Math.min(area.width, size.width)), height = Math.round(Math.min(area.height, size.height));
  const x = align === 'right' ? rest.x + rest.width - width : align === 'left' ? rest.x : rest.x + (rest.width - width) / 2;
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
function safeRead(file) { try { return readJSON(file); } catch { return null; } }
function createIsland({ BrowserWindow, screen, smokeTest = false, platform = process.platform, lingerMs = LINGER_MS, setTimer = setTimeout, clearTimer = clearTimeout, stateFile = null }) {
  // enabled is unknown until the dashboard reports the saved setting, so a person who turned it off never sees a flash.
  let window = null, enabled = null, wanted = false, covered = false, linger = null, shown = null, size = { width: 240, height: 44 }, rest = size, displayId = null, drag = null;
  // Where the person dragged the pill (its top centre, in screen points), or null for the default spot. Remembered across launches.
  const saved = stateFile ? safeRead(stateFile) : null;
  let anchor = validPoint(saved?.anchor) ? { x: saved.anchor.x, y: saved.anchor.y } : null;
  // The menu-bar display (where the notch is); the cursor's display if the platform cannot say.
  const primary = () => screen.getPrimaryDisplay?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const display = () => screen.getAllDisplays?.().find(d => d.id === displayId) ?? primary();
  // The island is an extra: nothing it does may throw into the timer feed or the main window's IPC.
  // A window that fails to open is not retried until the person turns the setting off and on again.
  let failed = false;
  // Set once the app starts quitting. A pill opened after that is a window nobody closes, which keeps the app running.
  let disposed = false;
  const safely = (fn, fallback) => { try { return fn(); } catch (error) { failed = true; try { close(); } catch { window = null; } console.error('[island]', error); return fallback; } };
  // A dragged pill belongs to whichever display is nearest its spot now, so unplugging a monitor brings it back on screen.
  const home = () => anchor ? (screen.getDisplayNearestPoint?.({ x: Math.round(anchor.x), y: Math.round(anchor.y) }) ?? display()) : display();
  // Where the pill sits when closed. Dragging, clamping and saving all use this, never the taller window of an open player.
  const resting = () => islandBounds(rest, home(), anchor);
  const bounds = () => anchor ? parkedBounds(size, resting(), home().workArea) : islandBounds(size, display());
  const place = () => safely(() => {
    if (!window || window.isDestroyed()) return;
    window.setBounds(bounds());
    window.webContents.send('desktop:island-side', anchor ? islandSide(resting(), home().workArea) : { up: false, align: 'center' });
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
      const start = islandBounds(rest, display());
      if (Math.hypot(anchor.x - (start.x + start.width / 2), anchor.y - start.y) <= SNAP_HOME) anchor = null;
      else { const b = resting(); anchor = { x: b.x + b.width / 2, y: b.y }; }
      remember();
    }
    place();
    return true;
  }
  const metrics = () => place();
  function close() { if (window && !window.isDestroyed()) window.destroy(); window = null; }
  function open() {
    if (window && !window.isDestroyed()) return;
    displayId = primary().id;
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
    created.setAlwaysOnTop(true, 'status');
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    if (platform === 'darwin') created.setWindowButtonVisibility?.(false);
    const guard = (event, url) => { if ((event.url ?? url) !== ISLAND_URL) event.preventDefault(); };
    for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) created.webContents.on(event, guard);
    created.webContents.on('will-attach-webview', event => event.preventDefault());
    created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    created.webContents.on('render-process-gone', () => { if (window === created) close(); });
    for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(name, metrics);
    created.on('closed', () => {
      for (const name of ['display-added', 'display-removed', 'display-metrics-changed']) screen.removeListener(name, metrics);
      if (window === created) window = null;
    });
    created.once('ready-to-show', () => { ready = true; if (window === created) sync(); });
    void created.loadURL(ISLAND_URL).catch(() => { if (window === created) close(); });
  }
  const stopLinger = () => { if (linger !== null) { clearTimer(linger); linger = null; } };
  const sync = () => safely(() => {
    if (disposed || !(enabled === true && (wanted || linger !== null) && !failed)) { stopLinger(); close(); return; }
    open();
    // In front of its own app the pill would sit on top of its twin: keep the window, just out of sight.
    if (!window || window.isDestroyed() || !window.islandReady?.()) return;
    // Only on a change: this runs on every tick of the timer feed, and re-ordering the window each second is not free.
    if (shown === !covered) return;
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
    /** The main window came to the front (true) or left it (false). */
    setCovered(value) { covered = !!value; sync(); },
    drag: dragTo,
    resize(value) { if (!validSize(value)) return false; size = clampSize(value); if (size.height <= REST_MAX_HEIGHT) rest = size; place(); return true; },
    /** The app is quitting: close the pill and never open another, whatever still arrives while it shuts down. */
    dispose() { disposed = true; stopLinger(); close(); },
    send(channel, value) { safely(() => { if (window && !window.isDestroyed()) window.webContents.send(channel, value); }); },
    trusted(event) { return safely(() => !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === ISLAND_URL, false); },
    snapshot: () => window && !window.isDestroyed() ? { bounds: window.getBounds(), visible: window.isVisible(), enabled, anchor } : { enabled, open: false, anchor },
  };
}
/** Live means a block is running or paused part-way, an alarm is ringing, or sound is actually playing. Audio that is
 *  only loaded (a paused station) is not live: it used to keep the pill over other apps for good. */
const islandWanted = (timer, audio) => !!(timer?.running || timer?.hasProgress || timer?.ringing || timer?.sounding || audio?.playing);
/** Not live, but audio is loaded and paused: worth a short linger after a pause, never a reason to open. */
const islandResumable = (timer, audio) => !islandWanted(timer, audio) && !!audio?.available;
module.exports = { createIsland, islandBounds, islandWanted, islandResumable, LINGER_MS, validSize, clampSize, ISLAND_URL, LIMITS };
