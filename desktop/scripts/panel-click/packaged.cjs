// The same clicks on the packaged app itself: node scripts/panel-click/packaged.cjs <input binary> <Kitestring.app>
// check.cjs opens the same windows inside a test app. This starts Kitestring as it is installed, with its own profile,
// starts a block, puts Finder in front and presses Pause and Resume on the pill and on the floating timer.
const { execFileSync, spawn } = require('node:child_process');
const { mkdtempSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { connect, waitFor } = require('../cdp.cjs');
const input = path.resolve(process.argv[2]), bundle = path.resolve(process.argv[3]);
const helper = (...args) => execFileSync(input, args.map(String), { encoding: 'utf8' }).trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const freePort = () => new Promise(resolve => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
const FINDER = 'com.apple.finder';

async function run() {
  const port = await freePort(), profile = mkdtempSync(path.join(tmpdir(), 'kitestring-packaged-'));
  const child = spawn(path.join(bundle, 'Contents/MacOS/Kitestring'), [`--user-data-dir=${profile}`, '--use-mock-keychain', '--timer-port=0',
    `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1'], { stdio: ['ignore', 'inherit', 'inherit'] });
  try {
    const page = async match => {
      const target = await waitFor(match, async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(({ url }) => url === `app://custom-pomodoro/${match}`));
      const session = await connect(target.webSocketDebuggerUrl);
      return async expression => (await session.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
    };
    const main = await page('');
    await waitFor('the app', () => main('!!window.desktop && document.readyState === "complete"'));
    await pause(4000);
    await main('window.desktop.floatTimer(true)');
    const timer = await page('?mini=1');
    const START = '[...document.querySelectorAll("button")].find(b => /^(Start|Resume) timer/.test(b.ariaLabel ?? ""))';
    await waitFor('Start on the floating timer', () => timer(`!!${START}`));
    await timer(`${START}.click()`);
    const pill = await page('?mini=1&island=1');
    const results = [];
    for (const mainOpen of [true, false]) {
      if (!mainOpen) { helper('key', 13, 1); await pause(500); } // Kitestring is in front here, so Cmd+W closes its window
      for (const [name, view] of [['pill', pill], ['timer', timer], ['pill', pill], ['timer', timer]]) {
        execFileSync('open', ['-a', 'Finder']); await pause(2500);
        const before = helper('front');
        const target = await waitFor(`a button on the ${name}`, () => view(`(() => {
          const b = [...document.querySelectorAll('button')].find(b => /^(Pause|Resume) timer/.test(b.ariaLabel ?? '')); if (!b) return null;
          const r = b.getBoundingClientRect(); return { label: b.ariaLabel, x: screenX + r.x + r.width / 2, y: screenY + r.y + r.height / 2 }; })()`));
        const under = helper('under', target.x, target.y);
        helper('click', target.x, target.y);
        const fronts = [];
        for (let i = 0; i < 6; i++) { await pause(400); fronts.push(helper('front')); }
        const label = await view(`[...document.querySelectorAll('button')].find(b => /^(Pause|Resume) timer/.test(b.ariaLabel ?? ''))?.ariaLabel`);
        results.push({ name, mainOpen, before, under, pressed: target.label, now: label ?? 'gone', worked: label !== target.label, stayed: fronts.every(front => front === FINDER), fronts });
      }
      execFileSync('open', [bundle]); await pause(2000);
    }
    return results;
  } finally { child.kill('SIGKILL'); }
}
setTimeout(() => { console.error('Timed out'); process.exit(1); }, 180_000);
run().then(results => {
  let failed = false;
  for (const result of results) {
    console.log(JSON.stringify(result));
    if (result.before !== FINDER) { failed = true; console.log('::error::Finder was not in front to begin with'); }
    if (!result.worked) { failed = true; console.log(`::error::${result.name}: the click did not press the button`); }
    if (!result.stayed) { failed = true; console.log(`::error::${result.name}: the click brought Kitestring forward`); }
  }
  process.exit(failed ? 1 : 0);
}, error => { console.error(error); process.exit(1); });
