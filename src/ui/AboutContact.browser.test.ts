// Own muted headless Chrome and disposable profile only.
// @ts-expect-error Shared JS harness has no declaration file.
import { Chrome } from "../../scripts/golden.mjs";
import { createServer, type ViteDevServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe.skipIf(process.env.ABOUT_BROWSER !== "1")("About and contact page", () => {
  const chrome = new Chrome();
  let server: ViteDevServer, cacheDir: string;
  const page = (body: string) => chrome.evaluate(`(async()=>{const s=await import('/src/state/settings.ts'),t=await import('/src/state/timer.ts'),a=await import('/src/audio/boundaryAlert.ts'),n=await import('/src/ui/timer/TransitionStore.tsx');${body}})()`);
  const press = async (key: string, code: string, windowsVirtualKeyCode: number, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await chrome.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
  };
  const tab = (modifiers = 0) => press("Tab", "Tab", 9, modifiers);
  const escape = () => press("Escape", "Escape", 27);
  const mouse = (type: string, x: number, y: number) => chrome.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  const block = () => page("const v=t.timer.get();return {segId:v.segId,segment:v.segment,running:v.startedAt!==null};");
  const start = async () => {
    await page("t.timerActions.start();");
    await chrome.waitFor("document.querySelector('[aria-label=\"Pause · Space\"]')");
  };
  /** The typing guard swallows keys for 1.5 s after an alarm or reminder appears. */
  const quiet = () => new Promise(done => setTimeout(done, 1600));
  const ring = async () => {
    await page("a.boundaryAlert.begin('one','two');");
    await chrome.waitFor("document.querySelector('dialog[open] .alarm-toast')");
    await quiet();
  };
  const ringing = () => page("return a.boundaryAlert.get().ringing;");
  const openFromFooter = async () => {
    await chrome.evaluate("document.querySelector('.credits-made').focus();document.querySelector('.credits-made').click()");
    await chrome.waitFor("document.querySelector('.about-contact[open]')");
  };

  beforeAll(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "about-vite-"));
    server = await createServer({ configLoader: "runner", cacheDir, server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, logLevel: "error" });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("No server");
    chrome.origin = `http://127.0.0.1:${address.port}`;
    await chrome.start();
    await chrome.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  }, 30000);
  afterAll(async () => { await chrome.close(); await server?.close(); await rm(cacheDir, { recursive: true, force: true }); });

  beforeEach(async () => {
    await chrome.send("Page.navigate", { url: "about:blank" });
    await chrome.waitFor("location.href==='about:blank'");
    await chrome.send("Storage.clearDataForOrigin", { origin: chrome.origin, storageTypes: "all" });
    await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
    await chrome.send("Page.navigate", { url: chrome.origin });
    await chrome.waitFor("import('/src/state/timer.ts').then(async t=>{await t.timerHydrationReady;return import('/src/lib/store.ts').then(b=>b.canWriteClockStore('timer'))})");
    await page("await s.calmFoundationReady;s.settingsUpdate('dash','focus');s.settingsUpdate('timer',{...s.CALM_PATCH,startChime:false,takeover:false,hardMode:false});s.settingsUpdate('extras',{reduceMotion:true});");
    await chrome.waitFor("document.querySelector('.credits-made')");
  }, 30000);

  it("opens from the footer and Settings, closes with Escape and returns focus", async () => {
    await openFromFooter();
    expect(await chrome.evaluate("[...document.querySelectorAll('.about-contact a')].every(a => a.protocol === 'https:' && a.target === '_blank')")).toBe(true);
    await escape();
    await chrome.waitFor("!document.querySelector('.about-contact')");
    expect(await chrome.evaluate("document.activeElement.className")).toBe("credits-made");
    await chrome.evaluate("document.querySelector('[aria-label=\"Settings (S)\"]').click()");
    await chrome.waitFor("document.querySelector('.drawer')");
    await chrome.evaluate("[...document.querySelectorAll('.drawer nav button')].find(b=>b.textContent.trim()==='About').click()");
    await chrome.waitFor("document.querySelector('.drawer main [aria-haspopup=dialog]')");
    await chrome.evaluate("document.querySelector('.drawer main [aria-haspopup=dialog]').click()");
    await chrome.waitFor("document.querySelector('.about-contact[open]')");
    await escape();
    await chrome.waitFor("!document.querySelector('.about-contact')");
    expect(await chrome.evaluate("!!document.querySelector('.drawer') && document.activeElement.textContent")).toBe("About and contact");
    chrome.assertHealthy();
  }, 30000);

  it("wraps Tab and never lets a key reach the running block behind it", async () => {
    await start();
    const before = await block();
    await openFromFooter();
    const count = await chrome.evaluate("document.querySelectorAll('.about-contact :is(a, button)').length");
    for (let i = 0; i < count; i++) {
      expect(await chrome.evaluate(`document.activeElement === document.querySelectorAll('.about-contact :is(a, button)')[${i}]`)).toBe(true);
      await tab();
    }
    expect(await chrome.evaluate("document.activeElement.textContent")).toBe("Close");
    await tab(8);
    expect(await chrome.evaluate("document.activeElement.textContent")).toBe("UPI");
    // Focus can still fall back to the page, for example after a click on plain text.
    await chrome.evaluate("document.activeElement.blur()");
    expect(await chrome.evaluate("document.activeElement === document.body")).toBe(true);
    await press(" ", "Space", 32); await press("n", "KeyN", 78); await press("r", "KeyR", 82); await press("s", "KeyS", 83);
    expect(await block()).toEqual(before);
    expect(await chrome.evaluate("!!document.querySelector('.drawer')")).toBe(false);
    await tab();
    expect(await chrome.evaluate("document.activeElement.textContent")).toBe("Close");
    chrome.assertHealthy();
  }, 30000);

  it.each([
    ["About and contact", ".credits-made", ".about-contact"],
    ["the evidence reader", ".credits a[href=\"./research.html\"]", ".evidence-reader"],
  ])("lets a ringing alarm be stopped from %s, by pointer and by ⌘.", async (_name, opener, dialog) => {
    await chrome.evaluate(`document.querySelector(${JSON.stringify(opener)}).click()`);
    await chrome.waitFor(`document.querySelector(${JSON.stringify(`${dialog}[open]`)})`);
    await ring();
    const at = await chrome.evaluate(`(()=>{const b=[...document.querySelectorAll('dialog[open] .alarm-toast button')].find(b=>b.textContent==='Stop sound'),r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,hit:document.elementFromPoint(x,y)===b};})()`);
    expect(at.hit).toBe(true);
    await mouse("mousePressed", at.x, at.y); await mouse("mouseReleased", at.x, at.y);
    await chrome.waitFor("!document.querySelector('.alarm-toast')");
    expect(await ringing()).toBe(false);
    await ring();
    await press(".", "Period", 190, 4);
    await chrome.waitFor("!document.querySelector('.alarm-toast')");
    expect(await ringing()).toBe(false);
    if (dialog === ".evidence-reader") {
      await ring();
      await chrome.waitFor("document.querySelector('.evidence-reader iframe')?.contentDocument?.querySelector('h1')");
      await chrome.evaluate("document.querySelector('.evidence-reader iframe').contentDocument.querySelector('a').focus()");
      await press(".", "Period", 190, 4);
      await chrome.waitFor("!document.querySelector('.alarm-toast')");
      expect(await ringing()).toBe(false);
    }
    expect(await chrome.evaluate(`!!document.querySelector(${JSON.stringify(`${dialog}[open]`)})`)).toBe(true);
    chrome.assertHealthy();
  }, 30000);

  it("leaves keys to the end-of-block reminder when it opens on top", async () => {
    await openFromFooter();
    await page("n.transitionStore.show({segId:'over-about',nextSegId:'next',ended:'focus',at:Date.now(),breakSegment:'short',breakRound:0,snoozes:0});");
    await chrome.waitFor("document.querySelector('.transition-screen[open]')");
    await quiet();
    await escape();
    await chrome.waitFor("!document.querySelector('.transition-screen')");
    expect(await chrome.evaluate("!!document.querySelector('.about-contact[open]')")).toBe(true);
    await escape();
    await chrome.waitFor("!document.querySelector('.about-contact')");
    chrome.assertHealthy();
  }, 30000);

  it("returns focus to the credit when Clear mode has hidden the controls", async () => {
    await start();
    await page("s.settingsUpdate('extras',{clearMode:true});");
    await openFromFooter();
    await chrome.waitFor("document.querySelector('.credits').closest('[inert]')");
    await escape();
    await chrome.waitFor("!document.querySelector('.about-contact') && document.activeElement.className === 'credits-made'");
    expect(await chrome.evaluate("!!document.activeElement.closest('[inert]')")).toBe(false);
    chrome.assertHealthy();
  }, 30000);

  it("closes on a backdrop click, but not when a press that began in the text ends there", async () => {
    await openFromFooter();
    const text = await chrome.evaluate("(()=>{const r=document.querySelector('.about-contact p').getBoundingClientRect();return {x:r.x+4,y:r.y+r.height/2}})()");
    await mouse("mousePressed", text.x, text.y); await chrome.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 40, y: 400, button: "left" }); await mouse("mouseReleased", 40, 400);
    expect(await chrome.evaluate("!!document.querySelector('.about-contact[open]')")).toBe(true);
    await mouse("mousePressed", 40, 400); await mouse("mouseReleased", 40, 400);
    await chrome.waitFor("!document.querySelector('.about-contact')");
    chrome.assertHealthy();
  }, 30000);
});
