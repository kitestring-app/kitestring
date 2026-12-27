// @ts-expect-error Shared JavaScript harness has no declaration file.
import { Chrome } from "../../scripts/golden.mjs";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const QUIET = "document.documentElement.dataset.focusQuiet === 'true'";
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(process.env.FIT_BROWSER !== "1")("the running screen steps back, but never takes a control out of use", () => {
  const chrome = new Chrome();
  let server: ViteDevServer;
  const size = (width: number, height: number, mobile = false) => chrome.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const centre = (selector: string) => chrome.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const running = () => chrome.evaluate("import('/src/state/timer.ts').then(t => t.timer.get().startedAt !== null)");
  const tap = async (selector: string) => {
    const point = await centre(selector);
    await chrome.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await chrome.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await pause(400);
  };
  const press = async (key: string, code = key, keyCode = 0) => {
    await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode });
    await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode });
  };

  beforeAll(async () => {
    server = await createServer({ configLoader: "runner", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, logLevel: "error",
      plugins: [{ name: "quiet-signed-out", configureServer(s) {
        s.middlewares.use("/api/me", (_req, res) => { res.statusCode = 401; res.setHeader("Content-Type", "application/json"); res.end("{}"); });
      } }],
    });
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === "string") throw new Error("No test server");
    chrome.origin = `http://127.0.0.1:${address.port}`;
    await chrome.start();
    // The first load compiles the app, which can outlast one wait on a busy machine.
    await chrome.send("Page.navigate", { url: chrome.origin });
    for (let n = 0; n < 5; n++) if (await chrome.waitFor("document.querySelector('.next-action')").then(() => true, () => false)) break;
  }, 60000);
  afterAll(async () => { await chrome.close(); await server?.close(); });

  beforeEach(async () => {
    await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await chrome.send("Emulation.setEmulatedMedia", { features: [] });
    await size(1280, 820);
    // Every test starts as a new install: a block stopped in the test before would leave its return card behind.
    await chrome.send("Page.navigate", { url: "about:blank" });
    await chrome.send("Storage.clearDataForOrigin", { origin: chrome.origin, storageTypes: "all" });
    await chrome.send("Page.navigate", { url: chrome.origin });
    await chrome.waitFor("document.querySelector('.next-action')");
    await chrome.evaluate(`Promise.all([import('/src/state/settings.ts'), import('/src/state/timer.ts')]).then(async ([s, t]) => {
      await s.calmFoundationReady; await t.timer.ready; t.timerActions.stop();
      const next = structuredClone(s.DEFAULT_SETTINGS); next.dash = 'focus';
      next.extras = { ...next.extras, reduceMotion: true, clearMode: false, preventSleep: false };
      next.timer = { ...next.timer, takeover: false, notify: false, speak: false, bringToFront: false, interruptionPrompt: false, autoRun: 'off', ticking: 'off' };
      s.settings.set(next);
    })`);
    await chrome.waitFor("document.querySelector('.focus-center')");
    // Applying settings can still reset an idle timer a moment later, so start until the block has held for a while.
    for (let n = 0; n < 5; n++) {
      await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.start())");
      await pause(300);
      if (await chrome.evaluate(`!!document.querySelector('.focus-center.is-running .controls-side [aria-label="Stop session"]')`)) break;
    }
    expect(await running()).toBe(true);
    // The block left by the test before can be saved again as its page closes. It then opens with a return card,
    // and that card ignores keys for 1.5 seconds, which would swallow the first key a test presses.
    await chrome.waitFor("import('/src/lib/alertTypingGuard.ts').then(g => !g.alertTypingGuard.pending())");
  }, 30000);

  it("a tap on a faded button only brings the screen back, and the next tap presses it", async () => {
    await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await size(390, 844, true);
    await chrome.waitFor(QUIET);
    await tap('[aria-label="Stop session"]');
    expect(await chrome.evaluate(QUIET)).toBe(false);
    expect(await running(), "the waking tap must not end the block").toBe(true);
    await tap('[aria-label="Stop session"]');
    expect(await running()).toBe(false);
  }, 30000);

  it("Pause stays in view, so one tap on it works from the quiet screen", async () => {
    await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await size(390, 844, true);
    await chrome.waitFor(QUIET);
    await tap(".focus-center .controls .iconbtn.primary");
    expect(await running()).toBe(false);
  }, 30000);

  it("stays while the keyboard is on a control, a menu is open, or the next action is being written", async () => {
    const stays = async (why: string) => { await pause(5200); expect(await chrome.evaluate(QUIET), why).toBe(false); };
    await press("Tab", "Tab", 9);
    await chrome.evaluate("document.querySelector('.topbar button').focus({ focusVisible: true })");
    await stays("keyboard focus in the top bar");
    await chrome.evaluate("document.activeElement.blur()");
    await chrome.evaluate("document.querySelector('.controls-more-toggle').click()");
    await stays("the More menu is open");
    await press("Escape", "Escape", 27);
    await chrome.evaluate("document.activeElement.blur()");
    await chrome.waitFor("!document.querySelector('.controls-more')");
    await chrome.evaluate("document.querySelector('.next-action-buttons button').click()");
    await chrome.waitFor("document.querySelector('.next-action input')");
    await stays("the next-action form is open");
  }, 40000);

  it("keeps the clock and Pause in view when a panel covers the timer on a narrow window", async () => {
    await size(900, 820);
    await chrome.evaluate("document.querySelector('[data-panel=tasks]').click()");
    await chrome.waitFor("document.querySelector('.tasks-panel')");
    await pause(5200);
    expect(await chrome.evaluate(QUIET)).toBe(false);
    expect(await chrome.evaluate("getComputedStyle(document.querySelector('.topbar')).opacity")).toBe("1");
    await chrome.evaluate("document.querySelector('.tasks-close').click()");
    // The scripted click hands focus back with a visible ring, which rightly keeps the screen up. A mouse click does not.
    await chrome.evaluate("document.activeElement.blur()");
    await chrome.waitFor(QUIET);
  }, 30000);

  it("gives every Glass pane a solid sheet when transparency is reduced, by the system setting or the root class", async () => {
    const solid = (selector: string) => chrome.evaluate(`(() => { const s = getComputedStyle(document.querySelector(${JSON.stringify(selector)})); return { selector: ${JSON.stringify(selector)}, color: s.backgroundColor, image: s.backgroundImage, blur: s.backdropFilter }; })()`);
    for (const by of ["system", "class"]) for (const scheme of ["dark", "light"]) {
      await chrome.send("Emulation.setEmulatedMedia", { features: by === "system" ? [{ name: "prefers-reduced-transparency", value: "reduce" }] : [] });
      await chrome.evaluate(`import('/src/state/settings.ts').then(s => { s.settingsUpdate('appearance', { look: 'glass', scheme: '${scheme}' }); document.documentElement.classList.toggle('reduce-transparency', ${by === "class"}); })`);
      await chrome.waitFor(`document.documentElement.dataset.look === 'glass' && document.documentElement.classList.contains('theme-light') === ${scheme === "light"}`);
      const seen = [];
      for (const [open, panes] of [["[data-panel=tasks]", [".tasks-panel", ".topbar > .row", ".topbar .seg", ".dock"]], ["[data-panel=sounds]", [".sounds-panel"]], ["[aria-label='Settings (S)']", [".drawer .settings-header", ".drawer nav", ".drawer main", ".drawer .card"]]] as const) {
        await chrome.evaluate(`document.querySelector(${JSON.stringify(open)}).click()`);
        await chrome.waitFor(`document.querySelector(${JSON.stringify(panes[0])})`);
        for (const pane of panes) seen.push(await solid(pane));
      }
      await chrome.evaluate("document.querySelector('.settings-close').click()");
      await chrome.waitFor("!document.querySelector('.drawer')");
      for (const pane of seen) {
        expect(pane.color, JSON.stringify({ by, scheme, pane })).toMatch(/^rgb\(/);
        expect(pane.image, JSON.stringify({ by, scheme, pane })).toBe("none");
        expect(pane.blur, JSON.stringify({ by, scheme, pane })).toBe("none");
      }
    }
  }, 60000);

  it("shows the whole keyboard ring on sound tiles, the short-start chip and the Sweet Tape tab", async () => {
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.stop())");
    await chrome.evaluate("import('/src/state/settings.ts').then(s => s.settingsUpdate('appearance', { look: 'sweet-tape' }))");
    await chrome.waitFor("document.documentElement.dataset.look === 'sweet-tape' && document.querySelector('.tiny-menu-toggle')");
    await chrome.evaluate("document.querySelector('[data-panel=sounds]').click()");
    await chrome.waitFor("document.querySelector('.sound-toggle')");
    await press("Tab", "Tab", 9);
    for (const selector of [".sound-toggle", ".tiny-menu-toggle", ".focus-center .tabs button[aria-pressed=true]"]) {
      const cut = await chrome.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)}); el.focus({ focusVisible: true });
        const s = getComputedStyle(el), reach = parseFloat(s.outlineWidth) + parseFloat(s.outlineOffset);
        if (s.outlineStyle === 'none' || !parseFloat(s.outlineWidth)) return 'no ring';
        if (s.clipPath !== 'none') return 'clipped by its own shape';
        const box = el.getBoundingClientRect();
        for (let p = el.parentElement; p && !p.matches('.panel, .center'); p = p.parentElement) {
          if (getComputedStyle(p).overflowX === 'visible') continue;
          const r = p.getBoundingClientRect();
          if (box.left - reach < r.left - .5 || box.right + reach > r.right + .5 || box.top - reach < r.top - .5 || box.bottom + reach > r.bottom + .5) return 'clipped by ' + p.className;
        }
        return '';
      })()`);
      expect(cut, selector).toBe("");
    }
  }, 30000);

  it("does not move the time when a task is chosen, or the time and the button when a block starts, in any look", async () => {
    const tops = () => chrome.evaluate("['.time-display', '.focus-center .controls .primary'].map(s => document.querySelector(s).getBoundingClientRect().y).concat(document.querySelector('.headline').offsetHeight)");
    // A new window size settles over a few frames, so read until two readings in a row agree.
    const settled = async () => {
      let last = await tops();
      for (let n = 0; n < 20; n++) {
        await pause(200);
        const now = await tops();
        if (now.every((y: number, i: number) => y === last[i])) return now;
        last = now;
      }
      throw new Error("The layout never settled");
    };
    for (const [width, height] of [[1440, 900], [1000, 700], [390, 844], [390, 664]]) for (const look of ["classic", "glass", "sketch", "companion", "sunrise", "chessboard", "sweet-tape"]) {
      await size(width, height);
      await chrome.evaluate(`Promise.all([import('/src/state/settings.ts'), import('/src/state/timer.ts'), import('/src/state/tasks.ts')]).then(([s, t, k]) => { k.tasks.set([]); t.timer.set({ ...t.timer.get(), startedAt: null, elapsedBefore: 0, frozen: false, reentry: undefined, boundary: undefined }); s.settingsUpdate('appearance', { look: '${look}' }); })`);
      await chrome.waitFor(`document.documentElement.dataset.look === '${look}' && document.querySelector('.controls.idle')`);
      const start = async (task: boolean) => {
        const before = await settled();
        await chrome.evaluate("document.querySelector('.focus-center .controls .primary').click()");
        await chrome.waitFor("document.querySelector('.focus-center.is-running')");
        const after = await settled();
        for (const i of [0, 1]) expect(Math.abs(after[i] - before[i]), JSON.stringify({ look, width, height, task, before, after })).toBeLessThanOrEqual(2);
        return before;
      };
      const plain = await start(false);
      await chrome.evaluate("Promise.all([import('/src/state/timer.ts'), import('/src/state/tasks.ts')]).then(([t, k]) => { t.timer.set({ ...t.timer.get(), startedAt: null, elapsedBefore: 0, frozen: false, reentry: undefined, boundary: undefined }); k.addTask({ title: 'Draft the launch email' }); })");
      await chrome.waitFor("document.querySelector('.headline.task') && document.querySelector('.controls.idle')");
      const chosen = await start(true);
      // Half of any difference in the heading itself is fair: in a wide font the question can need a second line.
      const heading = Math.abs(chosen[2] - plain[2]) / 2;
      expect(Math.abs(chosen[0] - plain[0]), JSON.stringify({ look, width, height, plain, chosen })).toBeLessThanOrEqual(2 + heading);
    }
  }, 180000);

  it("does not move the time when a block starts in hard mode, as a stopwatch, or with Quick picks on", async () => {
    const top = () => chrome.evaluate("document.querySelector('.time-display').getBoundingClientRect().y");
    const settled = async () => {
      let last = await top();
      for (let n = 0; n < 20; n++) { await pause(150); const now = await top(); if (now === last) return now; last = now; }
      throw new Error("The layout never settled");
    };
    const picks = "quickPicks: { enabled: true, focus: [15, 25, 45], breaks: [5, 10] }";
    for (const touch of [false, true]) {
      await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: touch });
      for (const [width, height] of touch ? [[390, 844]] : [[1440, 900], [1280, 720]]) for (const patch of ["hardMode: true", picks, `hardMode: true, ${picks}`, "mode: 'stopwatch'", "mode: 'stopwatch', hardMode: true"]) {
        await size(width, height, touch);
        await chrome.evaluate(`Promise.all([import('/src/state/settings.ts'), import('/src/state/timer.ts')]).then(([s, t]) => {
          t.timer.set({ ...t.timer.get(), startedAt: null, elapsedBefore: 0, frozen: false, hardLocked: false, reentry: undefined, boundary: undefined });
          s.settingsUpdate('timer', { mode: 'pomodoro', hardMode: false, quickPicks: { enabled: false, focus: [15], breaks: [5] }, ...{ ${patch} } });
        })`);
        await chrome.waitFor(`document.querySelector('.controls.idle') && !!document.querySelector('.quick-start') === ${patch.includes("quickPicks")}`);
        const before = await settled();
        await chrome.evaluate("document.querySelector('.focus-center .controls .primary').click()");
        await chrome.waitFor("document.querySelector('.focus-center.is-running')");
        expect(Math.abs(await settled() - before), JSON.stringify({ patch, width, height })).toBeLessThanOrEqual(2);
      }
    }
  }, 60000);

  it("does not move the time when a block is paused and its return card opens, in any look", async () => {
    const place = () => chrome.evaluate("(() => { const top = s => Math.round(document.querySelector(s).getBoundingClientRect().top); return [top('.focus-center .time-display'), top('.focus-center .controls .iconbtn.primary')]; })()");
    const toggle = () => chrome.evaluate("document.querySelector('.focus-center .controls .iconbtn.primary').click()");
    for (const look of ["glass", "classic", "sketch", "companion", "sunrise", "chessboard", "sweet-tape"]) {
      await chrome.evaluate(`import('/src/state/settings.ts').then(s => s.settings.set({ ...s.settings.get(), appearance: { ...s.settings.get().appearance, look: '${look}' } }))`);
      for (const [width, height, mobile] of [[1280, 820, false], [1440, 900, false], [390, 844, true]] as const) {
        await size(width, height, mobile);
        await pause(300);
        const ran = await place();
        await toggle();
        await chrome.waitFor("document.querySelector('.recovery-card[aria-label=\"Session context\"]')");
        await pause(200);
        const paused = await place();
        const at = JSON.stringify({ look, width, ran, paused });
        expect(Math.max(...paused.map((v: number, i: number) => Math.abs(v - ran[i]))), at).toBeLessThanOrEqual(1);
        expect(await chrome.evaluate("(() => { const c = document.querySelector('.recovery-card').getBoundingClientRect(), b = document.querySelector('.bottombar').getBoundingClientRect(); return c.bottom <= b.top; })()"), at).toBe(true);
        await toggle();
        await chrome.waitFor("document.querySelector('.focus-center.is-running') && !document.querySelector('.recovery-card')");
      }
    }
  }, 60000);

  it("does not move the time when a block starts again after a reset, with the offer to recall the last one", async () => {
    const top = () => chrome.evaluate("document.querySelector('.focus-center .time-display').getBoundingClientRect().top");
    for (const [width, height, mobile] of [[1440, 900, false], [1280, 720, false], [390, 844, true]] as const) {
      await size(width, height, mobile);
      await pause(300);
      const ran = await top();
      await chrome.evaluate("import('/src/state/timer.ts').then(t => { t.timer.set({ ...t.timer.get(), startedAt: t.timer.get().startedAt - 60000 }); t.timerActions.reset(); })");
      await chrome.waitFor("document.querySelector('.controls.idle ~ .recall-offer')");
      await pause(300);
      const idle = await top();
      await chrome.evaluate("document.querySelector('.focus-center .controls .primary').click()");
      await chrome.waitFor("document.querySelector('.focus-center.is-running') && !document.querySelector('.recall-offer')");
      await pause(300);
      const again = await top();
      expect(Math.max(Math.abs(idle - ran), Math.abs(again - idle)), JSON.stringify({ width, height, ran, idle, again })).toBeLessThanOrEqual(1);
    }
  }, 30000);

  it("steps down the headings of every Settings section one level at a time", async () => {
    await press("s", "KeyS", 83);
    await chrome.waitFor("document.querySelector('.drawer main h1')");
    const skipped = await chrome.evaluate(`(async () => {
      const out = [], tabs = document.querySelectorAll('.drawer nav button');
      for (const tab of tabs) {
        tab.click(); await new Promise(r => setTimeout(r, 150));
        let last = 0;
        for (const h of document.querySelectorAll('.drawer main :is(h1, h2, h3, h4)')) { const level = +h.tagName[1]; if (level > last + 1) out.push(tab.textContent.trim() + ': ' + h.textContent); last = level; }
      }
      return { out, count: tabs.length };
    })()`);
    expect(skipped.count).toBeGreaterThanOrEqual(8);
    expect(skipped.out).toEqual([]);
  }, 30000);

  it("offers a five-second Undo after an accidental Skip or Reset, by button and by keyboard", async () => {
    await size(1280, 820);
    const block = () => chrome.evaluate("import('/src/state/timer.ts').then(t => t.timer.get().segId)");
    const segId = await block();
    await press("n", "KeyN", 78);
    await chrome.waitFor("document.querySelector('.delete-undo-toast')?.textContent.includes('Focus skipped.')");
    expect(await running()).toBe(false);
    await chrome.evaluate("document.querySelector('.delete-undo-toast button').click()");
    await chrome.waitFor("!document.querySelector('.delete-undo-toast')");
    expect(await block()).toBe(segId);
    expect(await running()).toBe(true);
    await press("r", "KeyR", 82);
    await chrome.waitFor("document.querySelector('.delete-undo-toast')?.textContent.includes('Focus reset.')");
    await chrome.send("Input.dispatchKeyEvent", { type: "keyDown", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 2 });
    await chrome.waitFor("!document.querySelector('.delete-undo-toast')");
    expect(await block()).toBe(segId);
    // Starting the next block answers the question, so the offer goes at once.
    await press("n", "KeyN", 78);
    await chrome.waitFor("document.querySelector('.delete-undo-toast')");
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.start())");
    await chrome.waitFor("!document.querySelector('.delete-undo-toast')");
    expect(await running()).toBe(true);
  }, 30000);

  it("opens a panel with the keyboard inside it, undoes a deleted task, and closes Settings with one Escape", async () => {
    await size(1280, 820);
    await chrome.evaluate("import('/src/state/tasks.ts').then(k => { k.tasks.set([]); k.addTask({ title: 'Keep me' }); })");
    await press("t", "KeyT", 84);
    await chrome.waitFor("document.activeElement?.matches('.tasks-panel')");
    await chrome.evaluate("document.querySelector('[aria-label=\"Actions for Keep me\"]').click()");
    await chrome.waitFor("document.querySelector('.tasks-menu-item.task-delete')");
    await chrome.evaluate("document.querySelector('.tasks-menu-item.task-delete').click()");
    await chrome.waitFor("!document.querySelector('.task-row') && document.querySelector('.delete-undo-toast button')");
    await chrome.evaluate("document.querySelector('.delete-undo-toast button').click()");
    await chrome.waitFor("document.querySelector('.task-title')?.value === 'Keep me'");
    await chrome.evaluate("document.querySelector('.tasks-close').click()");
    await chrome.waitFor("!document.querySelector('.tasks-panel')");
    await press("s", "KeyS", 83);
    await chrome.waitFor("document.activeElement?.matches('.settings-close')");
    await press("Escape", "Escape", 27);
    await chrome.waitFor("!document.querySelector('.drawer')");
  }, 30000);

  it("lets a length be cleared and typed again in Focus Timer settings", async () => {
    const lengths = () => chrome.evaluate("import('/src/state/settings.ts').then(s => s.settings.get().timer.lengths.pomodoro)");
    const type = (text: string) => chrome.evaluate(`(() => { const e = document.getElementById('len-pomodoro'); e.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, '${text}'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await chrome.evaluate("import('/src/state/settings.ts').then(s => s.settingsUpdate('lastTab', 'timer'))");
    await press("s", "KeyS", 83);
    await chrome.waitFor("document.getElementById('len-pomodoro')");
    await chrome.evaluate("[...document.querySelectorAll('.drawer button')].find(b => b.textContent === 'Custom').click()");
    const saved = await lengths();
    await type("");
    expect(await lengths()).toBe(saved);
    expect(await chrome.evaluate("document.getElementById('len-pomodoro').value")).toBe("");
    await type("35");
    expect(await lengths()).toBe(35);
    await type("");
    await chrome.evaluate("document.activeElement.blur()");
    await chrome.waitFor("document.getElementById('len-pomodoro').value === '35'");
  }, 30000);

  it("keeps every running control clear of the others in stopwatch, hard mode and the default timer", async () => {
    for (const patch of ["{}", "{ mode: 'stopwatch' }", "{ hardMode: true }"]) for (const [width, height] of [[1280, 820], [760, 820], [1280, 680], [760, 600]]) {
      await size(width, height);
      await chrome.evaluate(`Promise.all([import('/src/state/settings.ts'), import('/src/state/timer.ts')]).then(([s, t]) => {
        t.timer.set({ ...t.timer.get(), startedAt: null, elapsedBefore: 0, frozen: false, hardLocked: false, reentry: undefined, boundary: undefined });
        s.settingsUpdate('timer', { mode: 'pomodoro', hardMode: false, ...${patch} });
      })`);
      for (let n = 0; n < 5 && !(await running()); n++) { await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.start())"); await pause(300); }
      const covered = await chrome.evaluate(`[...document.querySelectorAll('.focus-center .controls button, .next-action-leave')].filter(b => {
        const r = b.getBoundingClientRect(); if (!r.width) return false;
        return !b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(b => b.getAttribute('aria-label'))`);
      expect(await chrome.evaluate("!!document.querySelector('.next-action-leave')")).toBe(true);
      expect(covered, JSON.stringify({ patch, width, height })).toEqual([]);
    }
  }, 40000);

  it("keeps the running time and Pause within reach when a panel covers Ambient", async () => {
    await chrome.evaluate("import('/src/state/settings.ts').then(s => s.settings.set({ ...s.settings.get(), dash: 'ambient' }))");
    await chrome.waitFor("document.querySelector('.ambient-timer')");
    await size(900, 820);
    await chrome.evaluate("document.querySelector('[data-panel=tasks]').click()");
    await chrome.waitFor("document.querySelector('.tasks-panel')");
    await pause(400);
    expect(await chrome.evaluate(`['.app > .center', '.island .island-timer'].map(s => { const e = document.querySelector(s); return !!e && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 0; })`)).toEqual([false, true]);
  }, 30000);

  it("keeps the running time and Pause above every sheet on a phone", async () => {
    await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await chrome.evaluate("import('/src/state/tasks.ts').then(k => { k.tasks.set([]); k.addTask({ title: 'Draft the launch email to every early customer' }); })");
    for (const [width, height] of [[390, 844], [390, 664], [320, 568]]) for (const dash of ["focus", "ambient"]) for (const panel of ["tasks", "sounds", "notes"]) {
      await size(width, height, true);
      await chrome.evaluate(`import('/src/state/settings.ts').then(s => s.settings.set({ ...s.settings.get(), dash: '${dash}' }))`);
      await chrome.waitFor(dash === "focus" ? "document.querySelector('.focus-center')" : "document.querySelector('.ambient-timer')");
      await chrome.evaluate(`document.querySelector('[data-panel=${panel}]').click()`);
      await chrome.waitFor("document.querySelector('#root > .panel:not([hidden])')");
      await pause(500);
      // On top means a tap at its middle reaches it, and it fits inside the screen.
      const seen = await chrome.evaluate(`['.island-time', '.island-timer .island-btn.primary'].map(s => {
        const e = document.querySelector(s), r = e.getBoundingClientRect();
        return r.width > 0 && r.left >= 0 && r.right <= innerWidth && e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })`);
      expect(seen, JSON.stringify({ width, height, dash, panel })).toEqual([true, true]);
      const sheet = await chrome.evaluate("({ top: document.querySelector('#root > .panel:not([hidden])').getBoundingClientRect().top, header: document.querySelector('.topbar').getBoundingClientRect().bottom })");
      expect(sheet.top, JSON.stringify({ width, height, dash, panel, sheet })).toBeGreaterThanOrEqual(sheet.header - .5);
      await chrome.evaluate(`document.querySelector('[data-panel=${panel}]').click()`);
      await chrome.waitFor("!document.querySelector('#root > .panel:not([hidden])')");
    }
    await chrome.evaluate("import('/src/state/settings.ts').then(s => s.settings.set({ ...s.settings.get(), dash: 'focus' }))");
    await chrome.waitFor("document.querySelector('.focus-center')");
    expect(await chrome.evaluate("getComputedStyle(document.querySelector('.island')).display"), "no second clock once the sheet closes").toBe("none");
  }, 60000);

  it("keeps room for a pinned reason that has no action", async () => {
    await chrome.evaluate("import('/src/state/intent.ts').then(i => i.updateIntent({ action: '', why: 'So the first draft is easy to review' }))");
    await chrome.waitFor("document.querySelector('.next-action-copy > *')");
    await pause(400);
    const gap = await chrome.evaluate("document.querySelector('.focus-center .controls').getBoundingClientRect().top - document.querySelector('.next-action-copy').getBoundingClientRect().bottom");
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(await chrome.evaluate("document.querySelector('.next-action-copy').getBoundingClientRect().height"), "the reason is on screen").toBeGreaterThan(10);
  }, 30000);

  it("still draws a timer in every look with Show numbers off", async () => {
    for (const width of [1280, 900]) for (const look of ["classic", "glass", "sketch", "companion", "sunrise", "chessboard", "sweet-tape"]) {
      await size(width, 820);
      await chrome.evaluate(`import('/src/state/settings.ts').then(s => { s.settingsUpdate('appearance', { look: '${look}' }); s.settingsUpdate('timer', { showNumbers: false }); })`);
      await chrome.waitFor(`document.documentElement.dataset.look === '${look}'`);
      await pause(300);
      // The face, digits or drawing, has a place of its own between the tabs and the controls.
      const face = await chrome.evaluate(`(() => {
        const box = e => e.getBoundingClientRect(), art = [...document.querySelectorAll('.time-display :is(svg, .timer)')].filter(e => e.checkVisibility()).map(box);
        return { height: Math.max(0, ...art.map(r => r.height)), above: Math.min(...art.map(r => r.top)) - box(document.querySelector('.focus-center .tabs')).bottom, below: box(document.querySelector('.focus-center .controls')).top - Math.max(...art.map(r => r.bottom)) };
      })()`);
      const why = JSON.stringify({ look, width, face });
      expect(face.height, why).toBeGreaterThan(30);
      expect(Math.min(face.above, face.below), why).toBeGreaterThanOrEqual(-4);
    }
  }, 40000);

  it("opens a footer link with the first tap on a tablet, where the footer never fades", async () => {
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timer.set({ ...t.timer.get(), startedAt: null, elapsedBefore: 0, frozen: false }))");
    await chrome.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }] });
    await chrome.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await size(1024, 768, true);
    await chrome.waitFor("document.documentElement.dataset.startQuiet === 'true'");
    await tap('.credits a[href="./research.html"]');
    await chrome.waitFor("document.querySelector('dialog.evidence-reader[open]')");
  }, 30000);

  it("tucks Reset and Skip under More while a block runs, and puts them back when it is paused", async () => {
    const beside = () => chrome.evaluate("[...document.querySelectorAll('.controls-before button')].map(b => b.getAttribute('aria-label'))");
    expect(await beside()).toEqual(["Park a thought · P"]);
    await chrome.evaluate("document.querySelector('.controls-more-toggle').click()");
    await chrome.waitFor("document.querySelector('.controls-more')");
    expect(await chrome.evaluate("[...document.querySelectorAll('.controls-more button')].map(b => b.getAttribute('aria-label'))")).toEqual(["Floating timer", "Reset this session · R", "Skip to next · N"]);
    await chrome.evaluate("document.querySelector('.controls-more [aria-label^=Skip]').click()");
    await chrome.waitFor("import('/src/state/timer.ts').then(t => t.timer.get().segment === 'short')");
    await chrome.evaluate("import('/src/state/timer.ts').then(t => { t.timerActions.goTo('focus'); t.timerActions.start(); })");
    await chrome.waitFor("document.querySelector('.focus-center.is-running')");
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timerActions.pause())");
    await chrome.waitFor("document.querySelector('.focus-center:not(.is-running) .controls-before .iconbtn')");
    expect(await beside()).toEqual(["Reset this session · R", "Skip to next · N"]);
  }, 30000);

  it("moves the light with the block: --session is the part of the focus block that is done", async () => {
    const session = () => chrome.evaluate("Number(document.documentElement.style.getPropertyValue('--session'))");
    expect(await session()).toBeLessThan(0.02);
    await chrome.evaluate("import('/src/state/timer.ts').then(t => t.timer.set({ ...t.timer.get(), startedAt: Date.now() - 750000 }))");
    await chrome.waitFor("Math.abs(Number(document.documentElement.style.getPropertyValue('--session')) - .5) < .02");
    await chrome.evaluate("import('/src/state/timer.ts').then(t => { t.timerActions.pause(); t.timerActions.goTo('short'); })");
    await chrome.waitFor("Number(document.documentElement.style.getPropertyValue('--session')) === 0");
  }, 30000);

  it("opens Sounds on a short Quick picks view, with every sound one tab away", async () => {
    await chrome.evaluate("document.querySelector('[data-panel=sounds]').click()");
    await chrome.waitFor("document.querySelector('.sounds-panel.is-quick .sound-tile')");
    const count = () => chrome.evaluate("document.querySelectorAll('.sounds-panel .sound-tile').length");
    const quick = await count();
    await chrome.evaluate("[...document.querySelectorAll('.sounds-categories button')].find(b => b.textContent.trim() === 'All').click()");
    await chrome.waitFor("document.querySelector('.sounds-panel.wide')");
    expect(await count()).toBeGreaterThan(quick * 2);
  }, 30000);

  it("searches tasks and shows one list, and a row being renamed stays while it is typed in", async () => {
    const titles = () => chrome.evaluate("[...document.querySelectorAll('.task-title')].map(e => e.value)");
    const type = (selector: string, value: string) => chrome.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await chrome.evaluate(`import('/src/state/tasks.ts').then(t => { const id = t.addTask({ title: 'Report', list: 'Work' }); t.addTask({ title: 'Draft résumé', parentId: id }); t.addTask({ title: 'Numbers', parentId: id }); t.addTask({ title: 'Plumber', list: 'Home' }); })`);
    await chrome.evaluate("document.querySelector('[data-panel=tasks]').click()");
    await chrome.waitFor("document.querySelectorAll('.task-title').length === 4");
    await chrome.evaluate("[...document.querySelectorAll('.tasks-lists-row button')].find(b => b.title === 'Home').click()");
    await chrome.waitFor("document.querySelectorAll('.task-title').length === 1");
    await chrome.evaluate("document.querySelector('.tasks-add').click()");
    await chrome.waitFor("import('/src/state/tasks.ts').then(t => t.tasks.get().at(-1).list === 'Home')");
    await chrome.evaluate("document.querySelector('.tasks-lists-row button').click()");
    await chrome.evaluate("document.querySelector('.tasks-search-toggle').click()");
    await chrome.waitFor("document.activeElement.matches('.tasks-search input')");
    await type(".tasks-search input", "resume");
    await chrome.waitFor("document.querySelectorAll('.task-title').length === 2");
    expect(await titles()).toEqual(["Report", "Draft résumé"]);
    await type('.is-child .task-title', "CV");
    await pause(100);
    expect(await titles()).toEqual(["Report", "CV"]);
    await chrome.evaluate("[...document.querySelectorAll('.tasks-lists-row button')].find(b => b.title === 'Home').click()");
    await chrome.waitFor("document.querySelectorAll('.task-title').length === 0");
    await chrome.evaluate("document.querySelector('.tasks-search input').focus()");
    await press("Escape", "Escape", 27);
    await press("Escape", "Escape", 27);
    await chrome.waitFor("!document.querySelector('.tasks-search')");
    expect(await chrome.evaluate("!!document.querySelector('.tasks-panel') && document.activeElement.matches('.tasks-search-toggle')")).toBe(true);
  }, 30000);
});
