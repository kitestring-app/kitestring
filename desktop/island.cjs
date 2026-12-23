const path = require('node:path');
const { APP_ORIGIN } = require('./security.cjs');
const ISLAND_URL = `${APP_ORIGIN}/?mini=1&island=1`;
const LIMITS = Object.freeze({ minWidth: 120, maxWidth: 560, minHeight: 36, maxHeight: 120 });
const validSize = value => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 &&
  Number.isFinite(value.width) && Number.isFinite(value.height) && value.width > 0 && value.height > 0;
/** A pill wider or taller than the limits still gets a window, just a capped one, never a stale size. */
const clampSize = value => ({ width: Math.min(LIMITS.maxWidth, Math.max(LIMITS.minWidth, value.width)), height: Math.min(LIMITS.maxHeight, Math.max(LIMITS.minHeight, value.height)) });
/** Top centre of the display's usable area, just under the menu bar (and the notch, which sits inside it). */
function islandBounds(size, display) {
  const area = display.workArea;
  const width = Math.round(Math.min(area.width, size.width)), height = Math.round(Math.min(area.height, size.height));
  return { width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + 6) };
}

/**
 * The Mac's top-of-screen island: a small always-on-top pill with the timer and music, on every Space and over
 * full-screen apps. It exists only while something is live (a block in progress or audio loaded) and the person
 * has not turned it off. It never takes keyboard focus from the app you are working in.
 */
function createIsland({ BrowserWindow, screen, smokeTest = false, platform = process.platform }) {
  // enabled is unknown until the dashboard reports the saved setting, so a person who turned it off never sees a flash.
  let window = null, enabled = null, wanted = false, size = { width: 240, height: 44 }, displayId = null;
  // The menu-bar display (where the notch is); the cursor's display if the platform cannot say.
  const primary = () => screen.getPrimaryDisplay?.() ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const display = () => screen.getAllDisplays?.().find(d => d.id === displayId) ?? primary();
  // The island is an extra: nothing it does may throw into the timer feed or the main window's IPC.
  // A window that fails to open is not retried until the person turns the setting off and on again.
  let failed = false;
  const safely = (fn, fallback) => { try { return fn(); } catch (error) { failed = true; try { close(); } catch { window = null; } console.error('[island]', error); return fallback; } };
  const place = () => safely(() => { if (window && !window.isDestroyed()) window.setBounds(islandBounds(size, display())); });
  const metrics = () => place();
  function close() { if (window && !window.isDestroyed()) window.destroy(); window = null; }
  function open() {
    if (window && !window.isDestroyed()) return;
    displayId = primary().id;
    const created = new BrowserWindow({
      ...islandBounds(size, display()), show: false, frame: false, transparent: true, hasShadow: false, roundedCorners: false,
      backgroundColor: '#00000000', resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
        additionalArguments: ['--mini-timer', ...(smokeTest ? ['--smoke-test'] : [])] },
    });
    window = created;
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
    created.once('ready-to-show', () => { if (!created.isDestroyed()) created.showInactive(); });
    void created.loadURL(ISLAND_URL).catch(() => { if (window === created) close(); });
  }
  const sync = () => safely(() => { if (enabled === true && wanted && !failed) open(); else close(); });
  return {
    setEnabled(value) { if (typeof value !== 'boolean') return false; if (value !== enabled) failed = false; enabled = value; sync(); return true; },
    setWanted(value) { wanted = !!value; sync(); },
    resize(value) { if (!validSize(value)) return false; size = clampSize(value); place(); return true; },
    close,
    send(channel, value) { safely(() => { if (window && !window.isDestroyed()) window.webContents.send(channel, value); }); },
    trusted(event) { return safely(() => !!window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame?.url === ISLAND_URL, false); },
    snapshot: () => window && !window.isDestroyed() ? { bounds: window.getBounds(), visible: window.isVisible(), enabled } : { enabled, open: false },
  };
}
/** Live means a block is running or paused part-way, an alarm is ringing, or the dashboard has audio loaded. */
const islandWanted = (timer, audio) => !!(timer?.running || timer?.hasProgress || timer?.ringing || timer?.sounding || audio?.available);
module.exports = { createIsland, islandBounds, islandWanted, validSize, clampSize, ISLAND_URL, LIMITS };
