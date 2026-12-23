const { readJSON, writeJSON } = require('./native-services.cjs');

// Main-process projections of renderer-owned, persisted settings.
const DEFAULT_FLOATING_PREFERENCES = Object.freeze({ floatingTimer: false, floatingOnTop: true, menuBarTime: true, showMenuBar: true });
const preferenceKeys = Object.keys(DEFAULT_FLOATING_PREFERENCES);
function validPreferences(value) {
  const valid = !!(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === preferenceKeys.length && preferenceKeys.every(key => typeof value[key] === 'boolean'));
  if (!valid) console.warn('Rejected invalid floating preferences');
  return valid;
}
function validAudioCommand(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    (value.action === 'volume' ? Object.keys(value).length === 2 && Number.isFinite(value.value) && value.value >= 0 && value.value <= 1 :
      Object.keys(value).length === 1 && ['mute', 'toggle', 'next', 'prev'].includes(value.action));
}
// What may ride along with the four base fields. Each is optional; anything else rejects the whole state.
const text = max => value => typeof value === 'string' && value.length > 0 && value.length <= max;
// Cover art is a plain HTTPS address with no credentials; the renderer's CSP decides which hosts may load.
const artUrl = value => { if (typeof value !== 'string' || value.length > 400) return false; try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; } };
const AUDIO_EXTRAS = Object.freeze({
  label: value => typeof value === 'string' && value.length <= 80,
  kind: value => ['radio', 'mix', 'music'].includes(value),
  title: text(120), detail: text(120), art: artUrl,
  hue: value => Number.isInteger(value) && value >= 0 && value < 360,
  glyph: value => typeof value === 'string' && /^[a-z0-9-]{1,32}$/.test(value),
  next: value => value === true,
  since: value => Number.isSafeInteger(value) && value > 0,
});
const AUDIO_BASE = ['volume', 'muted', 'playing', 'available'];
function validAudioState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return AUDIO_BASE.every(key => keys.includes(key)) && keys.every(key => AUDIO_BASE.includes(key) || (Object.hasOwn(AUDIO_EXTRAS, key) && AUDIO_EXTRAS[key](value[key]))) &&
    Number.isFinite(value.volume) && value.volume >= 0 && value.volume <= 1 &&
    ['muted', 'playing', 'available'].every(key => typeof value[key] === 'boolean');
}
/** A handful of 0-100 band levels for the remotes' bars. */
function validAudioLevels(value) {
  return Array.isArray(value) && value.length >= 1 && value.length <= 8 && value.every(v => Number.isInteger(v) && v >= 0 && v <= 100);
}
function createFloatingControls({ floating, tray, notify, stateFile, setMenuBarVisible = () => {}, sendAudio = () => {} }) {
  // Last audio state the dashboard published: lets the tray offer music play/pause without opening the app.
  let audio = null;
  // A startup mirror avoids briefly creating a hidden tray before IndexedDB loads.
  // The renderer remains the settings source once it connects.
  const saved = readJSON(stateFile);
  let state = { ...DEFAULT_FLOATING_PREFERENCES,
    showMenuBar: typeof saved?.showMenuBar === 'boolean' ? saved.showMenuBar : true };
  let pendingShowMenuBar = null;
  let ready = false, status = 'Kitestring';
  // True while the open floating timer exists only because a focus block started
  // (Settings > Extras > Window when focus starts). It is never saved as the setting.
  let openedForFocus = false, focusWindowLost = () => {};
  const refreshTray = () => { tray()?.setTitle(state.menuBarTime ? status : ''); tray()?.setToolTip(status); };
  function apply(next, publish) {
    // A person's own floating-timer change owns the window from here on.
    if (publish && next.floatingTimer !== state.floatingTimer) openedForFocus = false;
    const changed = preferenceKeys.some(key => next[key] !== state[key]);
    state = { ...next };
    floating.setOnTop(state.floatingOnTop);
    const open = floating.open(state.floatingTimer);
    state.floatingTimer = open;
    if (stateFile) {
      try { writeJSON(stateFile, { showMenuBar: state.showMenuBar }); }
      catch { console.error('Unable to save menu bar visibility'); }
    }
    setMenuBarVisible(state.showMenuBar);
    refreshTray();
    if (publish && changed) notify(savedState());
    return open;
  }
  // What the renderer saves: a floating timer opened for focus is never saved as on.
  const savedState = () => ({ ...state, floatingTimer: openedForFocus ? false : state.floatingTimer });
  return {
    restoreMenuBar() { setMenuBarVisible(state.showMenuBar); },
    sync(value) {
      if (!validPreferences(value)) return false;
      const pending = pendingShowMenuBar;
      pendingShowMenuBar = null;
      ready = true;
      if (value.floatingTimer) openedForFocus = false;
      // A saved "off" must not close the floating timer a running focus block opened.
      const next = openedForFocus ? { ...value, floatingTimer: true } : value;
      apply(pending === null ? next : { ...next, showMenuBar: pending }, false);
      // Preserve an app-menu action made before the renderer subscribed.
      if (pending !== null) notify(savedState());
      return true;
    },
    appMenuItem() {
      return { label: 'Show in Menu Bar', type: 'checkbox', checked: state.showMenuBar,
        click: item => {
          if (typeof item.checked !== 'boolean') return;
          if (!ready) pendingShowMenuBar = item.checked;
          apply({ ...state, showMenuBar: item.checked }, true);
        } };
    },
    change(patch) { return apply({ ...state, ...patch }, true); },
    opened(open) {
      // The floating timer opened for focus failed to load or crashed: the caller brings the dashboard back.
      if (!open && openedForFocus) { openedForFocus = false; focusWindowLost(); }
      if (state.floatingTimer !== open) { state = { ...state, floatingTimer: open }; notify(savedState()); }
    },
    // Window actions on focus start/end: open or close without rewriting the saved setting.
    openForFocus() {
      if (state.floatingTimer) return true;
      const open = apply({ ...state, floatingTimer: true }, false);
      openedForFocus = open;
      return open;
    },
    onFocusWindowLost(callback) { focusWindowLost = typeof callback === 'function' ? callback : () => {}; },
    closeForFocus() {
      if (!openedForFocus) return false;
      openedForFocus = false;
      apply({ ...state, floatingTimer: false }, false);
      return true;
    },
    setAudio(value) { audio = validAudioState(value) ? { ...value } : null; },
    /** Tray items for whatever is loaded in Sounds: one play/pause line named after the track. */
    audioMenu() {
      if (!audio?.available) return [];
      const name = audio.label ? ` — ${audio.label}` : '';
      // The song itself, when the station names it, as a line you can read without opening anything.
      const song = audio.title ? [{ label: `♪ ${audio.title}${audio.detail ? ` · ${audio.detail}` : ''}`.slice(0, 90), enabled: false }] : [];
      return [...song, { label: `${audio.playing ? 'Pause Music' : 'Play Music'}${name}`.slice(0, 90), click: () => sendAudio({ action: 'toggle' }) },
        ...audio.next ? [{ label: 'Next Station', click: () => sendAudio({ action: 'next' }) }] : []];
    },
    setStatus(value) { status = value; refreshTray(); },
    refreshTray,
    snapshot: () => ({ ...state }),
    menu() {
      return [
        ['Floating timer', 'floatingTimer'], ['Keep floating timer on top', 'floatingOnTop'], ['Show time in menu bar', 'menuBarTime'],
      ].map(([label, key]) => ({ label, type: 'checkbox', checked: state[key], enabled: ready && (key !== 'menuBarTime' || state.showMenuBar),
        click: item => { if (ready && (key !== 'menuBarTime' || state.showMenuBar) && typeof item.checked === 'boolean') apply({ ...state, [key]: item.checked }, true); } }));
    },
  };
}
function registerFloatingControls(ipc, { trustedMain, floating, controls, sendMain }) {
  ipc.handle('desktop:floating-preferences', (event, value) => trustedMain(event) ? controls.sync(value) : false);
  ipc.on('desktop:audio-control', (event, value) => { if (floating.trusted(event) && validAudioCommand(value)) sendMain('desktop:audio-action', value); });
  ipc.on('desktop:audio-state', (event, value) => { if (trustedMain(event) && validAudioState(value)) { controls.setAudio?.(value); floating.send('desktop:audio-state', value); } });
  // Levels are a firehose by design (about ten a second): forwarded as they come, never stored.
  ipc.on('desktop:audio-levels', (event, value) => { if (trustedMain(event) && validAudioLevels(value)) floating.send('desktop:audio-levels', value); });
  ipc.on('desktop:audio-request', event => { if (floating.trusted(event)) sendMain('desktop:audio-request'); });
}
module.exports = { DEFAULT_FLOATING_PREFERENCES, validPreferences, validAudioCommand, validAudioState, validAudioLevels, createFloatingControls, registerFloatingControls };
