const { createTimerCommands, validTimerCommand } = require('./timer-commands.cjs');
const { app, dialog, globalShortcut, BrowserWindow, ipcMain, Menu, nativeImage, protocol, screen, session, shell, Tray, Notification, powerSaveBlocker, powerMonitor, safeStorage, nativeTheme } = require('electron');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createCloud, registerCloud } = require('./cloud.cjs');
const CLOUD_ORIGIN = 'https://kitestring.custom-pomodoro.workers.dev';
const LEGACY_CLOUD_ORIGIN = 'https://custom-pomodoro.custom-pomodoro.workers.dev';
const { createCustomAlert } = require('./custom-alert.cjs');
const { createNativeServices } = require('./native-services.cjs');
const { createParking } = require('./parking.cjs');
const { createGlobalHotkeys, registerGlobalHotkeys } = require('./global-hotkeys.cjs');
const { createFloating } = require('./floating.cjs');
const { createIsland, islandWanted, islandResumable } = require('./island.cjs');
const { createFloatingControls, registerFloatingControls } = require('./floating-controls.cjs');
const { applicationMenu, registerMenuCommands, validMenuCommand, timerMenuItems, validTimerState } = require('./menu.cjs');
const { createQuitGuard } = require('./quit.cjs');
const { createAppHandler } = require('./protocol.cjs');
const { shouldBlockYouTube, youtubeEmbedHeaders } = require('./youtube-policy.cjs');
const { APP_ORIGIN, LOGIN_ITEMS_URL, isAppURL, isExternalURL, mayGrant, statusText } = require('./security.cjs');
const { initialAttention, decideAttention, RATE_LIMIT_MS } = require('./attention.cjs');
const { createBanners, moveMainToDisplay } = require('./multi-monitor.cjs');
const fs = require('node:fs');
const { createAttentionLog } = require('./attention-log.cjs');
const { attachFullscreen } = require('./fullscreen.cjs');
const { createShowWorkspaces } = require('./show-workspaces.cjs');
const { createControl, validCommand: validControlCommand, validSession, validControlResult, validCliResult } = require('./control.cjs');
const { createPixelSync } = require('./pixel-sync.cjs');
const { createWindowState, MIN_SIZE } = require('./window-state.cjs');
const { createCrashGuard, createUpdateWatch } = require('./recovery.cjs');
const { createWindowEvents, registerWindowEvents } = require('./window-events.cjs');
const { createBlocks } = require('./blocks.cjs');
const { createConnections, createHub, registerConnections } = require('./connections.cjs');
const { createSecrets } = require('./secrets.cjs');
const { createLinks } = require('./links.cjs');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);

const { prepareIdentity } = require('./identity.cjs');
const { createDns, registerDns } = require('./dns.cjs');
prepareIdentity(app);
app.setAppUserModelId('local.custom-pomodoro.desktop');
let window;
let fullscreen;
let tray;
let trayVisibilityVersion = 0;
let quitting = false;
let startHidden = app.commandLine.hasSwitch('background');
let windowState;
let updateWatch;
const crashGuard = createCrashGuard({ now: () => performance.now() });
let floatedForAttention = false;
let attention = initialAttention();
let releaseTimer;
let bounceId = null;
const showWorkspaces = createShowWorkspaces({ isAttentionActive: () => attention.releaseAt !== null,
  isTransitioning: () => fullscreen.isTransitioning(), setTimer: setTimeout, clearTimer: clearTimeout });
let attentionSegment = null;
let attentionKind = null;
let currentStatus = '';
let timerMenuState = { segment: 'focus', running: false, hasProgress: false, ringing: false, sounding: false };
let globalStopRegistered = false;
let soundWindowTimer;
function updateTimerState(value) {
  const changed = JSON.stringify(timerMenuState) !== JSON.stringify(value);
  const wasSounding = timerMenuState.sounding;
  timerMenuState = { ...value };
  if (value.sounding && !wasSounding) {
    clearTimeout(soundWindowTimer);
    soundWindowTimer = setTimeout(() => updateTimerState({ ...timerMenuState, sounding: false }), 12_000);
    soundWindowTimer.unref?.();
  } else if (!value.sounding) clearTimeout(soundWindowTimer);
  if (value.sounding && !globalStopRegistered) {
    try { globalStopRegistered = globalShortcut.register('Command+.', () => menuCommand('stopSound', 'accelerator')); } catch { globalStopRegistered = false; }
  }
  if (!value.sounding && globalStopRegistered) { globalShortcut.unregister('Command+.'); globalStopRegistered = false; }
  floating?.send('desktop:timer-state', timerMenuState);
  island?.send('desktop:timer-state', timerMenuState);
  refreshIsland();
  if (changed && floatingControls) rebuildApplicationMenu();
}
const smokeTest = app.commandLine.hasSwitch('smoke-test');
const smokeFrames = [];
const smokeAttention = [];
let banners;
let attentionLog;
let floating;
let floatingControls;
let island;
let islandAudio = null;
const refreshIsland = () => island?.setWanted(islandWanted(timerMenuState, islandAudio), islandResumable(timerMenuState, islandAudio));
let parking;
let hotkeys;
let native;
let control;
let pixelSync;
let controlSession = null; // The last session the page published; null until the page owns the timer.
/** The guard's own two-second limit still holds, however slow the shortcut is. */
const acknowledgeQuit = id => void Promise.resolve(connectionsClosed).then(() => quitGuard.acknowledge(id));
const quitGuard = createQuitGuard({
  requestFlush: (id) => {
    if (window && !window.isDestroyed()) window.webContents.send('desktop:flush', id);
    else acknowledgeQuit(id);
  },
  finish: () => app.quit(),
});
let attentionDisplay = null;
// A real banner renderer on a simulated extra display lets a one-monitor smoke
// run measure its cost. This switch is ignored outside the throwaway smoke run.
const extraSmokeDisplay = smokeTest && app.commandLine.hasSwitch('smoke-extra-display');
const singleSmokeDisplay = smokeTest && app.commandLine.hasSwitch('smoke-single-display');
const attentionDisplays = () => {
  const displays = screen.getAllDisplays();
  if (singleSmokeDisplay) return [screen.getDisplayNearestPoint(screen.getCursorScreenPoint())];
  return extraSmokeDisplay ? [...displays, { ...displays[0], id: 'smoke-extra' }] : displays;
};
const trustedSender = (event) => window && !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame && isAppURL(event.senderFrame?.url);

function changeAttention(type, kind) {
  const now = performance.now();
  const next = decideAttention(attention, { type, kind, now });
  if (smokeTest) {
    smokeAttention.push({ type, kind, now, wall: Date.now(), before: attention, after: next });
    if (smokeAttention.length > 40) smokeAttention.shift();
  }
  if (next === attention) {
    // Native alarm and renderer both ask at each boundary; the second is expected to be ignored.
    if (type === 'attention') attentionLog?.record({ type, kind, outcome: attention.releaseAt !== null ? 'ignored-active' : 'ignored-rate-limit' });
    if (type === 'timeout' && attention.releaseAt !== null) scheduleRelease(now);
    return;
  }
  attentionLog?.record({ type, kind, outcome: next.releaseAt !== null ? 'shown' : 'released',
    displays: next.releaseAt !== null ? attentionDisplays().length : undefined, windowVisible: window && !window.isDestroyed() ? window.isVisible() : false });
  attention = next;
  attentionSegment = null;
  attentionKind = attention.releaseAt !== null ? kind : null;
  showWorkspaces.cancel();
  banners?.stop();
  clearTimeout(releaseTimer);
  if (bounceId !== null) { app.dock?.cancelBounce(bounceId); bounceId = null; }
  if (window && !window.isDestroyed()) {
    const active = attention.releaseAt !== null;
    if (active) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      attentionDisplay = display;
      const requestedWindow = window;
      const requestedAttention = attention;
      // Panels must not wait for the ordinary dashboard to leave its own Space.
      banners?.start(kind, display.id, { allDisplays: true });
      // Someone working in Kitestring already has the reminder in front of them, full screen or not: move nothing.
      moveMainToDisplay(window, display, () => {
        if (window !== requestedWindow || attention !== requestedAttention || window.isDestroyed()) return;
        if (window.isFullScreen()) return;
        floatedForAttention = true;
        window.setAlwaysOnTop(true, 'floating');
        window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
        // Bring the reminder in front without taking the keyboard: typing keeps going to the app in use.
        if (window.isMinimized()) window.restore();
        if (!window.isVisible()) window.showInactive();
        window.moveTop();
        bounceId = app.dock?.bounce('critical') ?? null;
      }, { stay: window.isFocused() || (!window.isFullScreen() && onDisplay(window, display)) });
    } else if (floatedForAttention) {
      floatedForAttention = false;
      window.setAlwaysOnTop(false);
      window.setVisibleOnAllWorkspaces(false, { skipTransformProcessType: true });
    }
  }
  if (attention.releaseAt !== null) scheduleRelease(now);
}
function scheduleRelease(now) {
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => changeAttention('timeout'), Math.max(1, Math.ceil(attention.releaseAt - now)));
  releaseTimer.unref?.();
}
const onDisplay = (target, display) => screen.getDisplayMatching(target.getBounds())?.id === display.id;
/** The app on disk was replaced while this copy ran. Start the new one, but never in the middle of a block or a song. */
function restartIntoUpdate() {
  if (quitting || smokeTest || timerMenuState.running || timerMenuState.hasProgress || timerMenuState.ringing || islandAudio?.playing || !updateWatch?.replaced()) return false;
  app.relaunch({ args: process.argv.slice(1).filter(arg => arg !== '--background') });
  app.quit();
  return true;
}
function showWindow() {
  if (restartIntoUpdate()) return;
  if (!window || window.isDestroyed()) { if (floatingControls && !quitting) createWindow(); return; }
  fullscreen?.cancelHide();
  showWorkspaces.join(window);
  if (window.isMinimized()) window.restore();
  window.show();
  window.moveTop();
  window.focus();
  // This is an explicit user request. Automatic attention never activates the app.
  app.focus({ steal: true });
}

/** `reveal`: how the window appears once ready. 'front' takes the keyboard, 'behind' shows without it, 'hidden' waits. */
function createWindow(reveal = 'front') {
  if (quitting || (window && !window.isDestroyed())) return;
  window = new BrowserWindow({
    title: 'Kitestring', ...windowState.bounds(), ...MIN_SIZE,
    show: false, backgroundColor: '#14121c',
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
      additionalArguments: smokeTest ? ['--smoke-test'] : [],
    },
  });
  const createdWindow = window;
  fullscreen = attachFullscreen(createdWindow);
  windowState.track(createdWindow);
  window.on('close', (event) => {
    if (smokeTest) console.log('Smoke window close event; quitting:', quitting);
    windowState.save();
    if (!quitting) { event.preventDefault(); fullscreen.hideSafely(() => { if (!createdWindow.isDestroyed()) createdWindow.hide(); }); }
  });
  window.on('hide', () => changeAttention('hide'));
  // The top-of-screen pill steps aside while this window is the one in front: it already shows the same pill.
  window.on('focus', () => island?.setCovered(true));
  // Working in the window settles it, even when it already had the focus and so sends no focus event.
  window.webContents.on('before-mouse-event', (_event, mouse) => { if (mouse?.type === 'mouseDown') island?.setCovered(true, { sure: true }); });
  for (const name of ['blur', 'hide', 'minimize', 'closed']) window.on(name, () => island?.setCovered(false));
  window.on('closed', () => { if (window !== createdWindow) return; if (smokeTest) console.log('Smoke window closed'); changeAttention('release'); window = null; });
  if (smokeTest) window.webContents.on('destroyed', () => console.log('Smoke web contents destroyed'));
  window.webContents.on('render-process-gone', () => {
    if (window !== createdWindow) return;
    native?.releasePower();
    hotkeys?.dispose();
    setControlSession(null);
    floating?.close(); parking?.close();
    changeAttention('release');
    // Come back the way it was: a crash behind other work must not throw a window in front of it.
    const next = !createdWindow.isVisible() ? 'hidden' : createdWindow.isFocused() ? 'front' : 'behind';
    windowState.save();
    createdWindow.destroy();
    if (quitting) return;
    if (crashGuard.retry()) createWindow(next); else askAfterCrashes();
  });
  window.webContents.on('did-start-navigation', (event, url, inPlace, isMainFrame) => {
    // A navigation away from the app is cancelled below and the page stays, so its session stays too.
    if (isMainFrame) { native?.releasePower(); if (!inPlace) { hotkeys?.dispose(); if (isAppURL(event.url ?? url)) setControlSession(null); } }
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppURL(event.url ?? url)) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (event.isMainFrame && !isAppURL(event.url ?? url)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalURL(url)) void shell.openExternal(url).catch(() => console.error('Unable to open external link'));
    return { action: 'deny' };
  });
  window.once('ready-to-show', () => {
    if (window !== createdWindow) return;
    if (!smokeTest && !startHidden) {
      if (reveal === 'front') showWindow();
      else if (reveal === 'behind') createdWindow.showInactive();
    }
    startHidden = false;
  });
  void window.loadURL(`${APP_ORIGIN}/`).catch(() => {
    if (window !== createdWindow || createdWindow.isDestroyed()) return;
    console.error('Unable to load the packaged web app');
    if (!smokeTest) dialog.showErrorBox('Kitestring could not open', 'Some of its files are missing or damaged. Install Kitestring again. Your tasks and history are kept.');
    app.quit();
  });
}
function askAfterCrashes() {
  dialog.showMessageBox({ type: 'error', message: 'Kitestring keeps closing', buttons: ['Try Again', 'Quit'], defaultId: 0, cancelId: 0,
    detail: 'Its window stopped working several times in a row. Your tasks and history are saved on this Mac.' }).then(({ response }) => {
    crashGuard.reset();
    if (response === 1) app.quit(); else createWindow();
  }).catch(() => createWindow());
}
function createTray() {
  const image = nativeImage.createFromPath(path.join(__dirname, 'build', 'trayTemplate.png'));
  image.setTemplateImage(true);
  tray = new Tray(image);
  floatingControls.setStatus(currentStatus);
  // An attached macOS context menu can open before click handlers refresh it.
  // Build it ourselves immediately before each popup instead.
  const createdTray = tray;
  const openMenu = () => createdTray.popUpContextMenu(rebuildTrayMenu());
  tray.on('click', openMenu);
  tray.on('right-click', openMenu);
  tray.on('double-click', showWindow);
}
const timerCommands = createTimerCommands({ send: payload => {
  if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) return false;
  window.webContents.send('desktop:timer-request', payload);
  return true;
} });
/** Outside commands (control socket, loopback timer API, Quillperch sync) run in the page, behind the buttons' own rules. */
const controlCommands = createTimerCommands({ valid: validControlCommand, validResult: value => validControlResult(value) || validCliResult(value), send: payload => {
  if (quitting || !controlSession || !window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) return false;
  window.webContents.send('desktop:control-request', payload);
  return true;
} });
function setControlSession(value) {
  controlSession = value;
  control?.changed();
  pixelSync?.session(value);
}
async function controlRequest(command) {
  const result = await controlCommands.request(command);
  // A refusal made here, not by the page, has no session of its own.
  return result.session || !controlSession ? result : { ok: false, reason: 'unavailable', message: 'Kitestring is not ready yet. Try again.', session: controlSession };
}
function menuCommand(command, origin) {
  if ((!validMenuCommand(command) && !validTimerCommand(command)) || quitting) return Promise.resolve({ ok: false, reason: 'invalid-command' });
  // Settings is recording a shortcut: the keys pressed are being captured, not commands. Cmd+. still silences sound.
  if (origin === 'accelerator' && command !== 'stopSound' && hotkeys?.recording()) return Promise.resolve({ ok: false, reason: 'unavailable' });
  if (command === 'stopSound') {
    native?.disarm();
    updateTimerState({ ...timerMenuState, ringing: false, sounding: false });
  }
  if (validTimerCommand(command)) return timerCommands.request(command, origin);
  if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) return Promise.resolve({ ok: false, reason: 'unavailable' });
  if (!['toggle', 'skip', 'reset', 'undo', 'stop', 'stopSound', 'stopAndPause'].includes(command)) showWindow();
  window.webContents.send('desktop:menu-command', command);
  return Promise.resolve({ ok: true });
}
let connections;
let connectionsClosed; // Set at Quit: resolves once Do Not Disturb and Slack are off again.
let connectionHub; // Webhook, Focus shortcuts and calendar.
/** kitestring:// links. macOS can deliver one before the app is ready, so this exists from the start. */
const links = createLinks({
  enabled: () => connections?.get().links === true, session: () => quitting ? null : controlSession, request: controlRequest,
  open: view => { showWindow(); if (view) void menuCommand(view); },
  tell: text => { if (!quitting) native?.nudge(text); },
});
function rebuildApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu({
    command: menuCommand, showWindow, closeWindow: focused => {
      // Cmd+W belongs to the window in use. The floating timer has no close menu of its own.
      if (focused && floating?.owns(focused)) floatingControls.change({ floatingTimer: false });
      else if (window && !window.isDestroyed()) window.close();
    },
    toggleTimer: origin => menuCommand('toggle', origin), timerState: timerMenuState, globalStopRegistered, floatingControls, park: () => parking?.open(),
    openGitHub: () => { void shell.openExternal('https://github.com/kitestring-app/kitestring').catch(() => console.error('Unable to open GitHub')); },
  })));
}

function setMenuBarVisible(visible) {
  const version = ++trayVisibilityVersion;
  if (visible) {
    if (!tray) createTray();
  } else {
    // Dock.show() is asynchronous. Retain the tray until a recovery surface exists.
    const destroyTray = () => {
      if (version !== trayVisibilityVersion || quitting) return;
      tray?.destroy();
      tray = null;
    };
    try {
      const shown = app.dock?.show();
      if (shown?.then) void shown.then(destroyTray).catch(() => showWindow());
      else destroyTray();
    } catch { showWindow(); }
  }
  rebuildApplicationMenu();
}
function rebuildTrayMenu() {
  const login = app.getLoginItemSettings();
  const enabled = login.status === undefined ? login.openAtLogin : login.status === 'enabled';
  return Menu.buildFromTemplate([
    ...timerMenuItems(timerMenuState, menuCommand),
    ...floatingControls.audioMenu(),
    { label: 'Show Kitestring', click: showWindow },
    ...floatingControls.menu(),
    { type: 'separator' },
    { label: 'Open at login', type: 'checkbox', checked: enabled,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
    ...(login.status === 'requires-approval' ? [
      { label: 'Approve in System Settings → General → Login Items', enabled: false },
      { label: 'Open Login Items Settings', click: () => {
        if (isExternalURL(LOGIN_ITEMS_URL)) void shell.openExternal(LOGIN_ITEMS_URL).catch(() => console.error('Unable to open Login Items settings'));
      } },
    ] : []),
    { type: 'separator' },
    { label: 'Quit', accelerator: 'Command+Q', click: () => app.quit() },
  ]);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // `kitestring open` starts the app with --background; asked twice, it still should not bring a window forward.
  app.on('second-instance', (_event, argv) => {
    if (argv?.includes('--background')) return;
    // Opened again while a quiet start is still loading: the person wants to see it after all.
    startHidden = false;
    showWindow();
  });
  app.on('before-quit', (event) => {
    quitting = true; changeAttention('release'); windowState?.save();
    floating?.close(); island?.dispose(); parking?.dispose(); native?.releasePower();
    connectionsClosed ??= connectionHub?.stop();
    pixelSync?.stop(); // First, so banking the time at Quit does not pause the desk.
    quitGuard.beforeQuit(event);
  });
  app.on('will-quit', () => { clearTimeout(soundWindowTimer); if (globalStopRegistered) globalShortcut.unregister('Command+.'); parking?.dispose(); hotkeys?.dispose(); native?.dispose(); void control?.close(); });
  app.on('activate', () => { if (startHidden) return; if (window && !window.isDestroyed()) window.webContents.send('desktop:lifecycle', 'activate'); if (parking?.snapshot().capture) return; showWindow(); });
  app.on('open-url', (event, url) => { event.preventDefault(); void links.receive(url); });
  app.on('window-all-closed', () => { /* The tray or Dock keeps the app reachable. */ });
  app.whenReady().then(async () => {
    app.setName('Kitestring');
    // Started by macOS at login: be there in the menu bar and Dock without a window in the way.
    if (app.getLoginItemSettings().wasOpenedAtLogin === true) startHidden = true;
    windowState = createWindowState({ file: path.join(app.getPath('userData'), 'window.json'), screen, isTransitioning: () => fullscreen?.isTransitioning() === true });
    if (app.isPackaged) updateWatch = createUpdateWatch({ file: path.join(process.resourcesPath, 'app.asar'), fs: require('original-fs') });
    const dns = createDns({ app, userData: app.getPath('userData') });
    await dns.apply();
    registerDns(ipcMain, trustedSender, dns);
    const ses = session.defaultSession;
    ses.protocol.handle('app', await createAppHandler(app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', 'dist')));
    ses.webRequest.onBeforeRequest((details, callback) => {
      const foreignMainFrame = details.resourceType === 'mainFrame' && !isAppURL(details.url);
      const cancel = foreignMainFrame || shouldBlockYouTube(details.url, details.resourceType);
      if (smokeTest && details.resourceType === 'subFrame') {
        smokeFrames.push({ url: details.url, blocked: cancel });
        if (smokeFrames.length > 20) smokeFrames.shift();
      }
      callback({ cancel });
    });
    ses.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube.com/embed/*', 'https://youtube.com/embed/*'] }, (details, callback) => {
      callback({ requestHeaders: youtubeEmbedHeaders(details) });
    });
    ses.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(contents === window?.webContents && mayGrant(permission, details?.requestingUrl));
    });
    ses.setPermissionCheckHandler((contents, permission, origin, details) => {
      return (!contents || contents === window?.webContents) && mayGrant(permission, details?.requestingUrl || origin);
    });
    ses.setDevicePermissionHandler(() => false);
    attentionLog = createAttentionLog({ file: path.join(app.getPath('userData'), 'attention-log.jsonl'), fs });
    banners = createBanners({ BrowserWindow, screen, getDisplays: attentionDisplays, onOpen: (display) => {
      attentionDisplay = display;
      const requestedWindow = window;
      const requestedAttention = attention;
      moveMainToDisplay(window, display, () => {
        if (window !== requestedWindow || attention !== requestedAttention || window.isDestroyed()) return;
        showWindow();
        app.focus({ steal: true });
        window.moveTop();
      }, { stay: onDisplay(window, display) });
    }, onAction: async action => {
      if (attention.releaseAt === null) return true; // A preview never controls the timer.
      if (!attentionSegment) return false; // Native alarms may beat renderer settlement.
      const requestedAttention = attention;
      const command = { action: 'answerAttention', segId: attentionSegment, choice: action };
      const result = await menuCommand(command, 'pointer');
      if (!result.ok) return false;
      if (attention === requestedAttention) changeAttention('release');
      return true;
    } });
    const customAlert = createCustomAlert({ file: path.join(app.getPath('userData'), 'custom-alert.wav') });
    native = createNativeServices({ Notification, powerSaveBlocker, execFile,
      stateFile: path.join(app.getPath('userData'), 'pending-alarm.json'),
      alertsDir: app.isPackaged ? path.join(process.resourcesPath, 'web', 'alerts') : path.join(__dirname, '..', 'public', 'alerts'),
      attention: (kind) => changeAttention('attention', kind), showWindow, customAlert: customAlert.file,
      onRing: (alarm) => {
        if ((alarm.alertSound !== 'none' && alarm.volume > 0) || alarm.speak) updateTimerState({ ...timerMenuState, ringing: true, sounding: true });
      },
      onStopSound: () => menuCommand('stopSound') });
    floating = createFloating({ BrowserWindow, screen, smokeTest, nativeTheme, stateFile: path.join(app.getPath('userData'), 'floating-positions.json'),
      onChange: (open) => {
        if (quitting) return;
        if (!open && timerMenuState.hardLocked) void timerCommands.request("cancelEndHold");
        floatingControls?.opened(open);
        if (window && !window.isDestroyed()) window.webContents.send('desktop:floating-state', open);
      } });
    island = createIsland({ BrowserWindow, screen, smokeTest, isHidden: () => app.isHidden?.() === true, stateFile: path.join(app.getPath('userData'), 'island.json') });
    island.setCovered(!!window && !window.isDestroyed() && window.isFocused());
    // Belt and braces for the pill: whatever window events were missed, leaving the app always uncovers it.
    app.on('did-resign-active', () => island?.setCovered(false));
    app.on('did-become-active', () => island?.setCovered(!!window && !window.isDestroyed() && window.isVisible() && window.isFocused()));
    // The floating timer and the top-of-screen island are both remotes: same bridge, same trust, same state feed.
    const remotes = { trusted: event => floating.trusted(event) || island.trusted(event), send: (channel, value) => { floating.send(channel, value); island.send(channel, value); } };
    const sendMain = (channel, value) => { if (window && !window.isDestroyed()) window.webContents.send(channel, value); };
    floatingControls = createFloatingControls({ floating, tray: () => tray, notify: value => sendMain('desktop:floating-preferences', value),
      stateFile: path.join(app.getPath('userData'), 'menu-bar.json'), setMenuBarVisible, sendAudio: value => sendMain('desktop:audio-action', value) });
    registerMenuCommands(ipcMain, trustedSender, menuCommand);
    registerFloatingControls(ipcMain, { trustedMain: trustedSender, floating: remotes, controls: floatingControls, sendMain });
    ipcMain.on('desktop:audio-state', (event, value) => { if (trustedSender(event) && value && typeof value === 'object') { islandAudio = { available: value.available === true, playing: value.playing === true }; refreshIsland(); } });
    ipcMain.on('desktop:island-enabled', (event, value) => { if (trustedSender(event)) island.setEnabled(value); });
    ipcMain.on('desktop:island-size', (event, value) => { if (island.trusted(event)) island.resize(value); });
    ipcMain.on('desktop:island-drag', (event, value) => { if (island.trusted(event)) island.drag(value); });
    registerWindowEvents(ipcMain, { trustedMain: trustedSender, events: createWindowEvents({
      mainWindow: () => window, floatingControls: () => floatingControls, fullscreen: () => fullscreen, showWorkspaces }) });
    parking = createParking({ BrowserWindow, screen, globalShortcut, deliver: text => {
      if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()) return false;
      window.webContents.send('desktop:parked', text);
      return true;
    } });
    parking.register();
    ipcMain.handle('desktop:parking-status', event => trustedSender(event) ? parking.status() : null);
    // Opt-in global shortcuts; timer actions take the same guarded path as menu accelerators.
    hotkeys = createGlobalHotkeys({ globalShortcut, run: action => {
      if (quitting) return;
      if (action === 'showApp') showWindow();
      else void menuCommand(action, 'accelerator');
    } });
    registerGlobalHotkeys(ipcMain, { trustedMain: trustedSender, hotkeys });
    control = createControl({ file: path.join(app.getPath('userData'), 'control.sock'), request: controlRequest, quit: () => app.quit(), session: () => controlSession });
    const chosenDesk = app.commandLine.hasSwitch('pixel-companion-socket');
    const deskSocket = chosenDesk ? app.commandLine.getSwitchValue('pixel-companion-socket') : path.join(app.getPath('appData'), 'Pixel Companion Pilot', 'control.sock');
    pixelSync = createPixelSync({
      // A throwaway profile can point this at a stand-in desk.
      file: deskSocket,
      memory: path.join(app.getPath('userData'), 'pixel-sync.json'),
      request: controlRequest, onStatus: status => sendMain('desktop:pixel-sync-status', status) });
    ipcMain.on('desktop:control-session', (event, value) => { if (!quitting && trustedSender(event) && validSession(value)) setControlSession(value); });
    ipcMain.on('desktop:control-result', (event, id, result) => { if (trustedSender(event)) controlCommands.reply(id, result); });
    ipcMain.handle('desktop:pixel-sync', (event, on) => {
      if (!trustedSender(event) || !(typeof on === 'boolean' || on === null) || quitting) return null;
      pixelSync.enable(on ?? chosenDesk);
      return pixelSync.status();
    });
    void control.start();
    // The page's own Fullscreen API is refused by the permission handler; use the native macOS full-screen Space instead.
    ipcMain.handle('desktop:get-fullscreen', event => trustedSender(event) ? window.isFullScreen() : null);
    ipcMain.handle('desktop:toggle-fullscreen', event => {
      if (!trustedSender(event)) return null;
      return fullscreen.toggle();
    });
    ipcMain.handle('desktop:park-save', (event, text) => parking.submit(event, text));
    ipcMain.on('desktop:park-close', event => { if (parking.trusted(event)) parking.close(); });
    let suspended = false, suspensionPending = false, suspendedAt = null;
    // A synchronous read sees sleep even if the overdue renderer tick beats resume IPC.
    // Keep the latch through pre-sleep reads, then consume it once after wake.
    ipcMain.on('desktop:consume-suspension', event => {
      event.returnValue = false;
      if (!trustedSender(event)) return;
      event.returnValue = suspensionPending;
      if (!suspended) suspensionPending = false;
    });
    ipcMain.on('desktop:consume-suspension-at', event => {
      event.returnValue = null;
      if (!trustedSender(event)) return;
      event.returnValue = suspendedAt === null ? null : { at: suspendedAt, suspended };
      if (!suspended) { suspendedAt = null; suspensionPending = false; }
    });
    powerMonitor.on('suspend', () => { suspended = true; suspensionPending = true; suspendedAt = Date.now(); native.suspend(); if (window && !window.isDestroyed()) window.webContents.send('desktop:lifecycle', 'suspend'); });
    powerMonitor.on('resume', () => { suspended = false; native.resume(); if (window && !window.isDestroyed()) window.webContents.send('desktop:lifecycle', 'resume'); });
    const cloud = createCloud({ origin: CLOUD_ORIGIN, fallbackOrigin: LEGACY_CLOUD_ORIGIN, userData: app.getPath('userData'), safeStorage });
    registerCloud(ipcMain, trustedSender, cloud, () => shell.openExternal(CLOUD_ORIGIN + '/account/reset/').then(() => true).catch(() => false));
    ipcMain.handle('desktop:arm-alarm', (event, alarm) => trustedSender(event) ? native.arm(alarm) : false);
    ipcMain.handle('desktop:custom-alert', (event, wav) => trustedSender(event) ? customAlert.set(wav) : false);
    ipcMain.on('desktop:disarm-alarm', (event) => { if (trustedSender(event)) { native.disarm(); updateTimerState({ ...timerMenuState, sounding: false }); } });
    ipcMain.on('desktop:cancel-speech', (event) => { if (trustedSender(event)) native.cancelSpeech(); });
    ipcMain.handle('desktop:speak', (event, input) => trustedSender(event) ? native.speak(input) : false);
    ipcMain.handle('desktop:notification-status', (event) => trustedSender(event) ? native.notificationStatus() : null);
    ipcMain.handle('desktop:nudge', (event, text) => trustedSender(event) ? native.nudge(text) : false);
    ipcMain.on('desktop:prevent-sleep', (event, enabled) => { if (trustedSender(event) && typeof enabled === 'boolean') native.preventSleep(enabled); });
    ipcMain.handle('desktop:float-timer', (event, enabled) => {
      if (typeof enabled !== 'boolean' || !(trustedSender(event) || (enabled === false && floating.trusted(event)))) return false;
      return floatingControls.change({ floatingTimer: enabled });
    });
    ipcMain.on('desktop:show-main', (event) => { if (remotes.trusted(event)) { showWindow(); app.focus({ steal: true }); window.moveTop(); island.setCovered(true, { sure: true }); } });
    ipcMain.handle('desktop:timer-control', (event, action) => {
      if (!remotes.trusted(event) || !(validTimerCommand(action) || action === 'endSession')) return { ok: false, reason: 'invalid-command' };
      return menuCommand(action);
    });
    if (process.versions.electron) {
      const timerServer = require('./timer-http.cjs').desktopServer(controlCommands, app.commandLine.hasSwitch('timer-port') ? Number(app.commandLine.getSwitchValue('timer-port')) : undefined);
      app.once('will-quit', () => timerServer.close());
    }
    ipcMain.on('desktop:timer-result', (event, id, result) => { if (trustedSender(event)) timerCommands.reply(id, result); });
    ipcMain.on('desktop:timer-state', (event, value) => {
      if (trustedSender(event) && validTimerState(value)) updateTimerState(value);
    });
    ipcMain.on('desktop:timer-state-request', event => {
      if (remotes.trusted(event)) remotes.send('desktop:timer-state', timerMenuState);
    });
    ipcMain.on('desktop:flushed', (event, id) => { if (trustedSender(event)) acknowledgeQuit(id); });
    ipcMain.on('desktop:banner-open', (event, action) => { void banners.open(event, action); });
    ipcMain.on('desktop:status', (event, text) => {
      if (!trustedSender(event)) return;
      const status = statusText(text);
      if (status !== null) { currentStatus = status; floatingControls.setStatus(status); }
    });
    ipcMain.on('desktop:attention', (event, kind, segId) => {
      if (!trustedSender(event)) return;
      changeAttention('attention', kind);
      if (attention.releaseAt !== null && attentionKind === kind && typeof segId === 'string' && segId.length > 0 && segId.length <= 128 &&
          (attentionSegment === null || attentionSegment === segId)) attentionSegment = segId;
    });
    ipcMain.on('desktop:release', (event) => {
      if (trustedSender(event)) changeAttention('release');
    });
    // Settings > Alerts: fire the real notification and panels, then let go after 6 s.
    let testRelease = null;
    ipcMain.handle('desktop:test-reminder', (event, text, notice) => {
      if (!trustedSender(event)) return null;
      // Its own path: no alarm, no attention state, no rate limit, so it can never swallow or release a real reminder.
      const status = native.notificationStatus();
      native.testReminder('focus-done', text, notice); // native-services validates the custom text and the mode's notice
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      if (attention.releaseAt === null) {
        banners?.start('focus-done', display.id, { allDisplays: true });
        clearTimeout(testRelease);
        testRelease = setTimeout(() => { if (attention.releaseAt === null) banners?.stop(); }, 6000);
      }
      return { ...status, displays: screen.getAllDisplays().length };
    });
    if (smokeTest) ipcMain.handle('desktop:smoke-diagnostics', event => {
      if (!trustedSender(event)) return null;
      const now = performance.now();
      return { now, attention, cooldownRemainingMs: attention.lastAcceptedAt === null ? 0 :
        Math.max(0, RATE_LIMIT_MS - (now - attention.lastAcceptedAt)), events: [...smokeAttention] };
    });
    if (smokeTest) ipcMain.on('desktop:smoke-focus', event => { if (trustedSender(event)) showWindow(); });
    if (smokeTest) ipcMain.on('desktop:smoke-park', event => { if (trustedSender(event)) parking.open(); });
    if (smokeTest) ipcMain.on('desktop:smoke-quit', (event) => {
      if (trustedSender(event)) app.quit();
    });
    if (smokeTest) ipcMain.on('desktop:smoke-close', (event) => {
      if (trustedSender(event)) window.close();
    });
    if (smokeTest) ipcMain.on('desktop:smoke-state', (event) => {
      if (!trustedSender(event)) { event.returnValue = null; return; }
      event.returnValue = { visible: window.isVisible(), alwaysOnTop: window.isAlwaysOnTop(),
        allWorkspaces: window.isVisibleOnAllWorkspaces(), attentionActive: attention.releaseAt !== null,
        bounceActive: bounceId !== null, displayCount: attentionDisplays().length,
        simulatedDisplay: extraSmokeDisplay, simulatedSingleDisplay: singleSmokeDisplay, bounds: window.getBounds(),
        attentionWorkArea: attentionDisplay?.workArea ?? null,
        focused: window.isFocused(), parking: parking.snapshot(), floating: floating.snapshot(), native: native.snapshot(), fullscreen: window.isFullScreen(), status: currentStatus, banners: banners.snapshot(), frames: [...smokeFrames] };
    });
    floatingControls.restoreMenuBar();
    connections = createConnections({ file: path.join(app.getPath('userData'), 'connections.json') });
    const blocks = createBlocks();
    connectionHub = createHub({ connections, blocks, markerFile: path.join(app.getPath('userData'), 'focus-shortcut-on'),
      secrets: createSecrets({ file: path.join(app.getPath('userData'), 'connection-secrets.enc'), safeStorage }),
      publish: status => { if (window && !window.isDestroyed()) window.webContents.send('desktop:connections-status', status); } });
    registerConnections(ipcMain, { trusted: trustedSender, connections, hub: connectionHub, blocks });
    createWindow();
    native.restore();
    void links.ready();
  }).catch((error) => { console.error(error); app.quit(); });
}
