// Disposable muted Chrome only.
// @ts-expect-error Shared JavaScript harness has no declaration file.
import { Chrome } from '../../scripts/golden.mjs';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe.skipIf(process.env.PHONE_BROWSER !== '1')('an edit made right before the page goes away', () => {
  const chrome = new Chrome();
  let server: ViteDevServer;
  const page = (body: string) => chrome.evaluate(`(async()=>{const s=await import('/src/state/settings.ts'),k=await import('/src/state/tasks.ts'),f=await import('/src/lib/store.ts');${body}})()`);
  const loaded = () => chrome.waitFor("document.readyState==='complete'&&location.href!=='about:blank'&&import('/src/state/settings.ts').then(async s=>{await s.calmFoundationReady;await (await import('/src/state/tasks.ts')).tasks.ready;return true})");
  beforeAll(async () => {
    server = await createServer({ configLoader: 'runner', server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }, logLevel: 'error' });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === 'string') throw new Error('No server');
    chrome.origin = `http://127.0.0.1:${address.port}`;
    await chrome.start();
    await chrome.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  }, 30000);
  afterAll(async () => { await chrome.close(); await server?.close(); });

  it.each(['reload', 'leave and come back'])('is still there after: %s', async how => {
    await chrome.send('Page.navigate', { url: chrome.origin });
    await loaded();
    // Start from a saved state, then edit without waiting for the 150 ms delayed save.
    await page("s.settingsUpdate('dash','home');k.tasks.set([]);await f.flushReadyStores();");
    await page("s.settingsUpdate('dash','focus');k.tasks.set([{id:'last',title:'Last edit',done:false,createdAt:1}]);");
    if (how === 'reload') await chrome.reload('true');
    else { await chrome.send('Page.navigate', { url: 'about:blank' }); await chrome.send('Page.navigate', { url: chrome.origin }); }
    await loaded();
    expect(await page('return [s.settings.get().dash,k.tasks.get().map(t=>t.title)];')).toEqual(['focus', ['Last edit']]);
    chrome.assertHealthy();
  }, 30000);

  it('does not bring back data that another tab has just erased', async () => {
    await chrome.send('Page.navigate', { url: chrome.origin });
    await loaded();
    await page("k.tasks.set([{id:'old',title:'Erased',done:false,createdAt:1}]);await f.flushReadyStores();");
    // The other tab empties storage and announces it while this tab still has an unsaved edit.
    const before = await chrome.evaluate('performance.timeOrigin');
    await page(`const d=await import('/src/lib/db.ts');await d.dbSetMany([],await d.dbKeys());
      k.tasks.set([...k.tasks.get(),{id:'new',title:'Unsaved',done:false,createdAt:2}]);
      new BroadcastChannel('custom-pomodoro').postMessage({type:'profile-reset'});`);
    await chrome.waitFor(`performance.timeOrigin!==${before}`);
    await loaded();
    expect(await page('return k.tasks.get().map(t=>t.title);')).toEqual([]);
    chrome.assertHealthy();
  }, 30000);
});
