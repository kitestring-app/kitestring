import { readFile } from "node:fs/promises";
// @ts-expect-error Shared JavaScript harness has no declaration file.
import { Chrome } from "../../scripts/golden.mjs";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe.skipIf(process.env.START_CUES_BROWSER !== "1")("your own alarm sound in disposable muted Chrome", () => {
  const chrome = new Chrome();
  let server: ViteDevServer;
  beforeAll(async () => {
    server = await createServer({ configLoader: "runner", server: { host: "127.0.0.1", port: 0, hmr: false }, logLevel: "error" });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("No test port");
    chrome.origin = `http://127.0.0.1:${address.port}`;
    await chrome.start();
    await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.played = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function(...args) { window.played.push(Math.round(this.buffer.duration * 10) / 10); return start.apply(this, args); };` });
    await chrome.send("Page.navigate", { url: chrome.origin });
    await chrome.waitFor("import('/src/state/timer.ts').then(async t => { await t.timerHydrationReady; return import('/src/lib/store.ts').then(s => s.canWriteClockStore('timer')); })");
  }, 30000);
  afterAll(async () => { await chrome.close(); await server?.close(); });

  it("decodes a real file, survives a reload and arms the running block with it", async () => {
    // Digital is the shortest bundled pack, so its length tells it apart from Signature (6.4 s).
    const bytes = (await readFile("public/alerts/digital-focus-done.wav")).toString("base64");
    await chrome.evaluate(`(async () => {
      const s = await import('/src/state/settings.ts'), a = await import('/src/audio/customAlert.ts');
      s.settings.set({...s.DEFAULT_SETTINGS, timer: {...s.DEFAULT_SETTINGS.timer, notify: false, speak: false, startChime: false, warnBefore: 0, focusDoneSound: 'custom', alertSound: 'custom'}});
      const data = Uint8Array.from(atob('${bytes}'), c => c.charCodeAt(0));
      await a.saveCustomAlert(new File([data], 'Gong.wav', {type: 'audio/wav'}));
      await (await import('/src/lib/store.ts')).flushReadyStores();
    })()`);
    await chrome.reload("document.querySelector('button')");
    await chrome.waitFor("import('/src/audio/customAlert.ts').then(a => a.customAlert.get()?.name === 'Gong')");
    await chrome.waitFor("import('/src/lib/store.ts').then(s => s.canWriteClockStore('timer'))");
    const seconds = await chrome.evaluate("import('/src/audio/customAlert.ts').then(a => Math.round(a.customAlert.get().seconds * 10) / 10)");
    expect(seconds).toBeGreaterThan(0.1);
    expect(seconds).toBeLessThan(2);
    await chrome.evaluate("window.played = []");
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.start())");
    await chrome.waitFor(`window.played.includes(${seconds})`);
    expect(await chrome.evaluate("window.played.includes(6.4)")).toBe(false);
    // Without the file the armed block falls back to Signature instead of going silent.
    await chrome.evaluate("import('/src/audio/customAlert.ts').then(a => a.customAlert.set(null))");
    await chrome.waitFor("window.played.includes(6.4)");
    chrome.assertHealthy();
  }, 30000);
});
