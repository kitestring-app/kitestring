// Runs in Electron on a real Mac (panel-click.yml): npx electron scripts/panel-click/check.cjs <input binary>
// Opens the real floating timer and pill windows around a test page, puts Finder in front, then clicks and types with
// real input events. NATIVE=off runs the same steps without native/panel.node, to see what Electron does by itself.
const { app, BrowserWindow, Menu, nativeTheme, protocol, screen } = require('electron');
const { execFileSync } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { tmpdir, release } = require('node:os');
const path = require('node:path');
const { createFloating, MINI_URL } = require('../../floating.cjs');
const { createIsland } = require('../../island.cjs');
const { stayBehind } = require('../../panel.cjs');

const input = path.resolve(process.argv.at(-1));
const helper = (...args) => execFileSync(input, args.map(String), { encoding: 'utf8' }).trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const FINDER = 'com.apple.finder';
const native = process.env.NATIVE !== 'off';
const keep = window => native ? stayBehind(window) : false;
const PAGE = '<!doctype html><body style="margin:0"><button style="position:fixed;inset:0;width:100%;height:100%" onclick="seen.clicks++">Pause</button><script>seen={clicks:0,keys:[]};addEventListener("keydown",e=>seen.keys.push(e.key))</script>';
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }]);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'kitestring-panel-')));

async function run() {
  await app.whenReady();
  protocol.handle('app', () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }));
  const results = {}, activations = [];
  app.on('did-become-active', () => activations.push('active'));
  const opened = [], events = [], began = Date.now();
  const names = new Map();
  const note = text => events.push(`${Date.now() - began} ${text}`);
  for (const name of ['did-become-active', 'did-resign-active', 'browser-window-focus', 'browser-window-blur']) app.on(name, (_event, window) => note(`${name} ${window ? names.get(window) ?? '' : ''}`));
  // Hand the factories a BrowserWindow that remembers what it made, so the check can find each window.
  const Remembering = new Proxy(BrowserWindow, { construct(Target, args) { const made = new Target(...args); opened.push(made); names.set(made, `panel ${opened.length}`); return made; } });
  const main = new BrowserWindow({ width: 500, height: 400, x: 20, y: 300, show: false });
  names.set(main, 'main'); await main.loadURL(`data:text/html,${encodeURIComponent(PAGE)}`); main.show(); app.focus({ steal: true });
  for (let i = 0; i < 40 && !main.isFocused(); i++) await pause(250);
  await pause(1000);
  let floating, closes = 0;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Kitestring', submenu: [{ role: 'hide', accelerator: 'Command+H' }] },
    { label: 'Window', submenu: [{ label: 'Close', accelerator: 'Command+W', click: (_item, focused) => { note(`Cmd+W on ${names.get(focused) ?? 'nothing'}`); if (focused && floating.owns(focused)) { closes++; floating.close(); } } }] },
  ]));
  const finder = async () => { execFileSync('open', ['-a', 'Finder']); await pause(1200); activations.length = 0; };
  const seen = window => window.webContents.executeJavaScript('seen');
  const press = async window => { window.showInactive(); await pause(500); const b = window.getBounds(), at = [b.x + b.width / 2, b.y + b.height / 2]; note(`click ${names.get(window)}, over ${helper('under', ...at)}`); helper('click', ...at); await pause(2000); };
  const openFloating = async onTop => {
    floating = createFloating({ BrowserWindow: Remembering, screen, nativeTheme, stateFile: path.join(app.getPath('userData'), 'floating.json'), stayBehind: keep });
    floating.setOnTop(onTop); floating.open(true); await pause(1500);
    return opened.at(-1);
  };
  const state = async window => ({ front: helper('front'), activated: activations.length, clicks: (await seen(window)).clicks, focused: window.isFocused(), mainFocused: main.isFocused() });

  results.allowed = helper('allowed'); results.commandHeld = helper('flags') !== '0';
  // The main window still comes forward when it is clicked.
  await finder(); results.before = helper('front');
  await press(main); results.mainClick = await state(main);

  const island = createIsland({ BrowserWindow: Remembering, screen, stayBehind: keep, isHidden: () => app.isHidden() });
  island.setEnabled(true); island.setWanted(true); await pause(1500);
  const pill = opened.at(-1);
  await finder(); await press(pill); results.pillClick = await state(pill);
  // Pressing the time opens Kitestring. The click no longer does that by itself, so the app has to manage it, as main.cjs does.
  main.show(); app.focus({ steal: true }); main.moveTop(); await pause(1500);
  results.openFromPill = await state(main);
  island.dispose(); await pause(500);

  let timer = await openFloating(true);
  await finder(); await press(main); results.mainClickWithPanel = await state(main);
  await finder();
  await press(timer); results.timerClick = await state(timer);
  helper('key', 0, 0); await pause(400); // the A key
  results.typed = { keys: (await seen(timer)).keys, front: helper('front') };
  helper('key', 13, 1); await pause(700); // Cmd+W
  results.closeKey = { closes, timerGone: timer.isDestroyed(), front: helper('front') };

  timer = await openFloating(false);
  await finder(); await press(timer); results.timerNotOnTop = await state(timer);
  main.hide(); await finder(); await press(timer);
  main.show(); app.focus({ steal: true }); main.moveTop(); await pause(1500);
  results.openFromTimer = await state(main);
  floating.setOnTop(true); await finder(); await press(timer);
  helper('key', 4, 1); await pause(1000); // Cmd+H
  results.hideKey = { hidden: app.isHidden(), front: helper('front') };
  app.show(); await pause(800); floating.close();

  results.events = events;
  return results;
}
const problems = r => [
  [!r.commandHeld, 'the Command key was held down, so no click could bring an app forward'],
  [r.before === FINDER, 'Finder was not in front to begin with'],
  ...['timerClick', 'timerNotOnTop', 'pillClick'].flatMap(name => [
    [r[name].clicks >= 1, `${name}: the first click did not press the button`],
    [r[name].front === FINDER && r[name].activated === 0, `${name}: the click brought the app forward`],
  ]),
  [r.typed.keys.includes('a') && r.typed.front === FINDER, 'typing did not reach the floating timer'],
  [r.closeKey.closes === 1 && r.closeKey.timerGone, 'Cmd+W did not close the floating timer'],
  [r.hideKey.hidden, 'Cmd+H did not hide the app'],
  ...['mainClick', 'mainClickWithPanel', 'openFromPill', 'openFromTimer'].map(name => [r[name].focused && r[name].front !== FINDER, `${name}: the main window did not come forward`]),
].filter(([ok]) => !ok).map(([, message]) => message);
setTimeout(() => { console.error('Timed out'); app.exit(1); }, 90_000);
run().then(results => {
  console.log(JSON.stringify({ native, darwin: release(), electron: process.versions.electron, ...results }, null, 1));
  const found = problems(results);
  for (const problem of found) console.log(`${native ? '::error::' : 'without the helper: '}${problem}`);
  app.exit(native && found.length ? 1 : 0);
}, error => { console.error(error); app.exit(1); });
