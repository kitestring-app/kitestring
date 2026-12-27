// @ts-expect-error Shared JavaScript harness has no declaration file.
import { Chrome } from "../../scripts/golden.mjs";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe.skipIf(process.env.NOTEPAD_BROWSER !== "1")("look back card in disposable Chrome", () => {
  const chrome = new Chrome();
  let server: ViteDevServer;
  beforeAll(async () => {
    server = await createServer({ configLoader: "runner", server: { host: "127.0.0.1", port: 0, hmr: false }, logLevel: "error" });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    chrome.origin = `http://127.0.0.1:${address.port}`;
    await chrome.start();
    await chrome.send("Page.navigate", { url: chrome.origin });
    await chrome.waitFor("import('/src/state/timer.ts').then(async t => { await t.timerHydrationReady; return import('/src/lib/store.ts').then(s => s.canWriteClockStore('timer')); })");
  }, 30000);
  afterAll(async () => { await chrome.close(); await server?.close(); });
  const click = (text: string) => chrome.evaluate(`[...document.querySelectorAll('.reflection-card button')].find(b => b.textContent === '${text}').click()`);
  const fill = (selector: string, value: string) => chrome.evaluate(`(() => {
    const el = document.querySelector('.reflection-card ${selector}');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  it.each([[1280, 820], [320, 568]])("goes from a line in Notes to the pinned next step at %sx%s, with nothing cut off", async (width, height) => {
    await chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await chrome.evaluate(`(async () => {
      const s = await import('/src/state/settings.ts'), t = await import('/src/state/timer.ts'), n = await import('/src/state/notes.ts'), i = await import('/src/state/intent.ts');
      s.settings.set({...s.DEFAULT_SETTINGS, dash: 'focus', timer: {...s.DEFAULT_SETTINGS.timer, reflect: 'session', notify: false, speak: false, interruptionPrompt: false, takeover: false, focusDoneSound: 'none', breakOverSound: 'none'}});
      n.notes.set(''); i.updateIntent({ action: 'Old step' });
      t.timerActions.start(); t.timer.set(x => ({ ...x, startedAt: Date.now() - 5 * 60000 })); t.timerActions.stop();
    })()`);
    await chrome.waitFor("document.querySelector('.reflection-card textarea')");
    const cut = () => chrome.evaluate(`(() => {
      const box = document.querySelector('.reflection-card .focus-card-body').getBoundingClientRect(), slot = document.querySelector('.focus-card-slot').getBoundingClientRect();
      const inside = (el, r) => { const b = el.getBoundingClientRect(); return b.top >= r.top - 1 && b.bottom <= r.bottom + 1; };
      return [...document.querySelectorAll('.reflection-card .input')].every(el => inside(el, box)) && [...document.querySelectorAll('.reflection-card button')].every(el => inside(el, slot));
    })()`);
    await chrome.waitFor("document.querySelector('.reflection-card').getAnimations().length === 0");
    expect(await cut()).toBe(true);
    await fill("textarea", "Got the outline done.");
    await click("Save");
    await chrome.waitFor("document.querySelector('.reflection-card input')");
    expect(await cut()).toBe(true);
    expect(await chrome.evaluate("import('/src/state/notes.ts').then(n => n.notes.get())")).toMatch(/^## Looking back, .*\nGot the outline done\.$/);
    await fill("input", "Write section two");
    await click("Pin it");
    await chrome.waitFor("!document.querySelector('.reflection-card')");
    expect(await chrome.evaluate("import('/src/state/intent.ts').then(i => i.intent.get().action)")).toBe("Write section two");
    chrome.assertHealthy();
  }, 30000);
});
