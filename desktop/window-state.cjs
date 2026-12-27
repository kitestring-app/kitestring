const { readJSON, writeJSON } = require('./native-services.cjs');
const DEFAULT_SIZE = Object.freeze({ width: 1280, height: 820 });
const MIN_SIZE = Object.freeze({ minWidth: 720, minHeight: 540 });
const validRect = value => !!value && typeof value === 'object' && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]) && Math.abs(value[key]) < 1e6) && value.width > 0 && value.height > 0;

/** A saved window, resized and pulled back so all of it is on the display it is nearest to now. */
function fitWindow(saved, area) {
  const fit = (size, min, room) => Math.round(Math.min(room, Math.max(min, size)));
  const width = fit(saved.width, MIN_SIZE.minWidth, area.width), height = fit(saved.height, MIN_SIZE.minHeight, area.height);
  const within = (value, low, span) => Math.round(Math.min(Math.max(value, low), low + span));
  return { width, height, x: within(saved.x, area.x, area.width - width), y: within(saved.y, area.y, area.height - height) };
}

/**
 * The dashboard's size and place, kept across launches. Only an ordinary window is remembered: full screen, minimised
 * and mid-animation sizes are not where the person put it. A display that has gone since is handled on the way back in.
 */
function createWindowState({ file, screen, isTransitioning = () => false, delayMs = 500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const stored = readJSON(file)?.bounds;
  let last = validRect(stored) ? stored : null, tracked = null, timer = null;
  const usable = window => window && !window.isDestroyed() && !window.isFullScreen() && !window.isMinimized() && !isTransitioning();
  function save() {
    clearTimer(timer); timer = null;
    if (!usable(tracked)) return;
    const { x, y, width, height } = tracked.getBounds();
    if (last && last.x === x && last.y === y && last.width === width && last.height === height) return;
    last = { x, y, width, height };
    try { writeJSON(file, { bounds: last }); } catch { /* A place that fails to save must not disturb closing or quitting. */ }
  }
  return {
    /** Constructor bounds for the next window. */
    bounds: () => last ? fitWindow(last, screen.getDisplayMatching(last).workArea) : { ...DEFAULT_SIZE },
    track(window) {
      tracked = window;
      const later = () => { clearTimer(timer); timer = setTimer(save, delayMs); timer?.unref?.(); };
      window.on('move', later); window.on('resize', later);
    },
    save,
  };
}
module.exports = { createWindowState, fitWindow, DEFAULT_SIZE, MIN_SIZE };
