const { contextBridge, ipcRenderer } = require('electron');

const mini = process.argv.includes('--mini-timer');
const validAttentionCommand = value => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 3 && value.action === 'answerAttention' && ['continue', 'stop', 'dismiss'].includes(value.choice) && typeof value.segId === 'string' && value.segId.length > 0 && value.segId.length <= 128;
const validTimerCommand = value => validAttentionCommand(value) || (typeof value === 'string' ? ['toggle', 'pause', 'reset', 'skip', 'undo', 'stop', 'stopSound', 'stopAndPause', 'beginEndHold', 'cancelEndHold'].includes(value) : !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 && value.action === 'endHardSession' && typeof value.reason === 'string' && value.reason.length <= 500);
// Mirrors validCommand in control.cjs, which is the check of record; a sandboxed preload cannot load it.
const minutes = v => Number.isInteger(v) && v >= 1 && v <= 600;
const controlFields = {
  open: {}, quit: {}, lengths: {}, 'stats-today': {}, 'list-tasks': {},
  'set-lengths': { focus: minutes, break: minutes, longBreak: minutes, rounds: v => Number.isInteger(v) && v >= 1 && v <= 12 },
  settings: { name: v => typeof v === 'string', value: v => ['boolean', 'string'].includes(typeof v) || Number.isFinite(v) },
  'pick-task': { task: v => typeof v === 'string' && v.length <= 500 && !!v.trim() },
  start: { kind: v => v === 'focus' || v === 'break', minutes, replace: v => typeof v === 'boolean', endsAt: v => Number.isFinite(v) && v >= 0 },
  resume: { endsAt: v => Number.isFinite(v) && v >= 0 }, pause: {}, stop: {}, skip: {}, reset: {},
  'add-task': { title: v => typeof v === 'string' && v.length <= 200 },
  'complete-task': { task: v => typeof v === 'string' && v.length <= 500 },
  'set-action': { action: v => typeof v === 'string' && v.length <= 500 },
  kindle: { on: v => typeof v === 'boolean' },
};
const validControlCommand = value => !!value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(controlFields, value.command) &&
  Object.keys(value).every(key => key === 'command' || (Object.hasOwn(controlFields[value.command], key) && controlFields[value.command][key](value[key])));
function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
const floatTimer = (open) => typeof open === 'boolean' ? ipcRenderer.invoke('desktop:float-timer', open) : Promise.resolve(false);
contextBridge.exposeInMainWorld('desktop', Object.freeze(mini ? {
  mini: true,
  onTimerState: (callback) => subscribe('desktop:timer-state', callback),
  requestTimerState: () => ipcRenderer.send('desktop:timer-state-request'),
  audioControl: (value) => ipcRenderer.send('desktop:audio-control', value),
  requestAudioState: () => ipcRenderer.send('desktop:audio-request'),
  onAudioState: (callback) => subscribe('desktop:audio-state', callback),
  onAudioLevels: (callback) => subscribe('desktop:audio-levels', callback),
  floatTimer: (open) => open === false ? floatTimer(false) : Promise.resolve(false),
  showMain: () => ipcRenderer.send('desktop:show-main'),
  onIslandSide: (callback) => subscribe('desktop:island-side', callback),
  dragIsland: (phase, x, y) => { if (['start', 'move', 'end'].includes(phase) && Number.isFinite(x) && Number.isFinite(y)) ipcRenderer.send('desktop:island-drag', { phase, x, y }); },
  resizeIsland: (width, height, rest) => { if (Number.isFinite(width) && Number.isFinite(height)) ipcRenderer.send('desktop:island-size', { width: Math.ceil(width), height: Math.ceil(height),
    ...(Number.isFinite(rest?.width) && Number.isFinite(rest?.height) ? { rest: { width: Math.ceil(rest.width), height: Math.ceil(rest.height) } } : {}) }); },
  timerControl: (action) => { if (validTimerCommand(action) || action === 'endSession') return ipcRenderer.invoke('desktop:timer-control', action); return Promise.resolve({ ok: false, reason: 'invalid-command' }); },
} : {
  platform: process.platform,
  getFullScreen: () => ipcRenderer.invoke('desktop:get-fullscreen'),
  onFullScreenChange: (callback) => subscribe('desktop:fullscreen-state', value => { if (typeof value === 'boolean') callback(value); }),
  cloud: Object.freeze({
    signIn: (email, password) => ipcRenderer.invoke('desktop:cloud-signIn', email, password),
    signOut: () => ipcRenderer.invoke('desktop:cloud-signOut'),
    status: () => ipcRenderer.invoke('desktop:cloud-status'),
    request: (method, path, body) => ipcRenderer.invoke('desktop:cloud-request', method, path, body),
    openReset: () => ipcRenderer.invoke('desktop:cloud-reset'),
  }),
  getSecureDns: () => ipcRenderer.invoke('desktop:dns-get'),
  setSecureDns: (url) => ipcRenderer.invoke('desktop:dns-set', url),
  setTopIsland: (enabled) => { if (typeof enabled === 'boolean') ipcRenderer.send('desktop:island-enabled', enabled); },
  setFloatingPreferences: (value) => ipcRenderer.invoke('desktop:floating-preferences', value),
  onFloatingPreferences: (callback) => subscribe('desktop:floating-preferences', callback),
  publishAudioState: (value) => ipcRenderer.send('desktop:audio-state', value),
  publishAudioLevels: (value) => ipcRenderer.send('desktop:audio-levels', value),
  onAudioAction: (callback) => subscribe('desktop:audio-action', callback),
  onAudioRequest: (callback) => subscribe('desktop:audio-request', callback),
  onMenuCommand: (callback) => subscribe('desktop:menu-command', value => {
    if (['settings', 'home', 'focus', 'ambient', 'tasks', 'sounds', 'notes', 'toggle', 'skip', 'reset', 'shortcuts', 'stop', 'stopSound', 'stopAndPause', 'endSession'].includes(value)) callback(value);
  }),
  parkingStatus: () => ipcRenderer.invoke('desktop:parking-status'),
  setGlobalHotkeys: (value) => {
    const keys = ['showApp', 'toggle', 'stop', 'skip'];
    const flag = !!value && typeof value === 'object' && 'recording' in value;
    const valid = !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === (flag ? 5 : 4) &&
      (!flag || typeof value.recording === 'boolean') &&
      keys.every(key => value[key] === null || (typeof value[key] === 'string' && value[key].length <= 64));
    if (!valid) return Promise.resolve(null);
    return ipcRenderer.invoke('desktop:global-hotkeys', { showApp: value.showApp, toggle: value.toggle, stop: value.stop, skip: value.skip, ...(flag ? { recording: value.recording } : {}) });
  },
  getConnections: () => ipcRenderer.invoke('desktop:connections-get'),
  setConnections: (patch) => patch && typeof patch === 'object' && !Array.isArray(patch) ? ipcRenderer.invoke('desktop:connections-set', patch) : Promise.resolve(null),
  connectionStatus: () => ipcRenderer.invoke('desktop:connections-status'),
  onConnectionStatus: (callback) => subscribe('desktop:connections-status', callback),
  connectionAction: (name, value) => typeof name === 'string' && (value === undefined || typeof value === 'string') ? ipcRenderer.invoke('desktop:connections-act', name, value) : Promise.resolve(null),
  publishBlock: (report) => { if (report && typeof report === 'object') ipcRenderer.send('desktop:block-report', report); },
  toggleFullScreen: () => ipcRenderer.invoke('desktop:toggle-fullscreen'),
  onFullScreenTransition: (callback) => subscribe('desktop:fullscreen-transition', value => { if (value === 'start' || value === 'end') callback(value); }),
  consumeSuspensionAt: () => { const value = ipcRenderer.sendSync('desktop:consume-suspension-at'); return value && typeof value.at === 'number' && Number.isFinite(value.at) && typeof value.suspended === 'boolean' ? { at: value.at, suspended: value.suspended } : null; },
  consumeSuspension: () => ipcRenderer.sendSync('desktop:consume-suspension') === true,
  onLifecycle: (callback) => subscribe('desktop:lifecycle', value => { if (value === 'resume' || value === 'activate' || value === 'suspend') callback(value); }),
  onParked: (callback) => subscribe('desktop:parked', callback),
  publishTimerState: (value) => ipcRenderer.send('desktop:timer-state', value),
  setStatus(text) {
    if (typeof text === 'string') ipcRenderer.send('desktop:status', text.slice(0, 64));
  },
  attention(kind, segId) {
    if (kind !== 'focus-done' && kind !== 'break-over') return;
    if (typeof segId === 'string' && segId.length > 0 && segId.length <= 128) ipcRenderer.send('desktop:attention', kind, segId);
    else ipcRenderer.send('desktop:attention', kind);
  },
  release() { ipcRenderer.send('desktop:release'); },
  floatTimer,
  onFloatTimer: (callback) => subscribe('desktop:floating-state', callback),
  windowEvent: (action) => { if (['minimise', 'floating', 'restore', 'full'].includes(action)) ipcRenderer.send('desktop:window-event', action); },
  armAlarm: (alarm) => ipcRenderer.invoke('desktop:arm-alarm', alarm),
  setCustomAlert: (wav) => wav === null || (wav instanceof Uint8Array && wav.length <= 1024 * 1024) ? ipcRenderer.invoke('desktop:custom-alert', wav) : Promise.resolve(false),
  disarmAlarm: () => ipcRenderer.send('desktop:disarm-alarm'),
  speak: (input) => ipcRenderer.invoke('desktop:speak', input),
  cancelSpeech: () => ipcRenderer.send('desktop:cancel-speech'),
  notificationStatus: () => ipcRenderer.invoke('desktop:notification-status'),
  testReminder: (text, notice) => ipcRenderer.invoke('desktop:test-reminder', typeof text === 'string' ? text : undefined,
    notice && typeof notice === 'object' ? { title: notice.title, body: notice.body } : undefined),
  nudge: (text) => typeof text === 'string' && text.trim() ? ipcRenderer.invoke('desktop:nudge', text.slice(0, 200)) : Promise.resolve(false),
  preventSleep: (on) => { if (typeof on === 'boolean') ipcRenderer.send('desktop:prevent-sleep', on); },
  onTimerRequest: (callback) => subscribe('desktop:timer-request', ({ id, command, origin }) => {
    if (!validTimerCommand(command) || (origin !== undefined && !['accelerator', 'pointer'].includes(origin))) return;
    Promise.resolve().then(() => callback(command, origin)).then(result => ipcRenderer.send('desktop:timer-result', id, result))
      .catch(() => ipcRenderer.send('desktop:timer-result', id, { ok: false, reason: 'stale-segment' }));
  }),
  publishControlSession: (value) => ipcRenderer.send('desktop:control-session', value),
  onControlRequest: (callback) => subscribe('desktop:control-request', ({ id, command }) => {
    const cli = !!command && typeof command.cli === 'string' && Number.isFinite(command.expires);
    if (!cli && !validControlCommand(command)) return;
    // No answer on failure: the main process gives up on its own and says the app is not ready.
    Promise.resolve().then(() => callback(command)).then(result => ipcRenderer.send('desktop:control-result', id, result)).catch(() => {});
  }),
  setPixelSync: (on) => typeof on === 'boolean' || on === null ? ipcRenderer.invoke('desktop:pixel-sync', on) : Promise.resolve(null),
  onPixelSyncStatus: (callback) => subscribe('desktop:pixel-sync-status', value => { if (['off', 'waiting', 'limited', 'connected'].includes(value)) callback(value); }),
  onTimerAction: (callback) => subscribe('desktop:timer-action', callback),
  onFlush: (callback) => subscribe('desktop:flush', (id) => {
    Promise.resolve().then(callback).then(() => ipcRenderer.send('desktop:flushed', id)).catch(() => {});
  }),
}));

// Native probes for our throwaway packaged smoke process only. They add no
// keys to the public bridge and are absent in normal runs.
if (!mini && process.argv.includes('--smoke-test')) {
  contextBridge.exposeInMainWorld('__desktopSmokeDiagnostics', () => ipcRenderer.invoke('desktop:smoke-diagnostics'));
  contextBridge.exposeInMainWorld('__desktopSmokeFocus', () => ipcRenderer.send('desktop:smoke-focus'));
  contextBridge.exposeInMainWorld('__desktopSmokePark', () => ipcRenderer.send('desktop:smoke-park'));
  contextBridge.exposeInMainWorld('__desktopSmokeQuit', () => ipcRenderer.send('desktop:smoke-quit'));
  contextBridge.exposeInMainWorld('__desktopSmokeClose', () => ipcRenderer.send('desktop:smoke-close'));
  contextBridge.exposeInMainWorld('__desktopSmokeState', () => ipcRenderer.sendSync('desktop:smoke-state'));
}
