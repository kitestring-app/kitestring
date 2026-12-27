import "fake-indexeddb/auto";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.hoisted(() => { vi.stubGlobal("navigator", {}); vi.stubGlobal("BroadcastChannel", undefined); });

beforeEach(async () => {
  vi.resetModules(); vi.stubGlobal("BroadcastChannel", undefined);
  const db = await import("./db"); await db.dbSetMany([["settings", {}]], await db.dbKeys());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const metadata = async () => ["sync-meta", {}] as [string, unknown];

it("classifies every production createStore key, including generic calls, and nothing stale", async () => {
  const { STORE_CLASS } = await import("./backup");
  const keys: string[] = [];
  const walk = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = resolve(path, entry.name);
      if (entry.isDirectory()) { walk(file); continue; }
      if (!/\.tsx?$/.test(file) || /\.(?:test|browser-fixture)\./.test(file)) continue;
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "createStore") {
          const key = node.arguments[0];
          // Computed store keys must get an explicit portability decision too.
          expect(key && ts.isStringLiteral(key), file).toBe(true);
          if (key && ts.isStringLiteral(key)) keys.push(key.text);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  };
  walk(resolve("src"));
  expect([...new Set(keys)].sort()).toEqual(Object.keys(STORE_CLASS).sort());
  for (const value of Object.values(STORE_CLASS)) {
    expect(["shared", "device", "content", "internal"]).toContain(value.class);
    expect(value.class === "internal").toBe(value.section === null);
  }
});

// Traverse the defaults, rather than hand-selecting settings to exercise. Strings
// with constrained valid values need explicit alternatives; a new enum fails here
// until a valid alternate is provided. Every other new leaf is exercised directly.
const alternateStrings: Record<string, string> = {
  "timer.startChimeSound": "bell",
  "timer.display": "hidden", "timer.mode": "countdown", "timer.autoRun": "cycle", "timer.flipPalette": "fern",
  "timer.style": "flip", "timer.alertSound": "bell", "timer.focusDoneSound": "chime",
  "timer.breakOverSound": "wood", "timer.reflect": "block", "timer.ticking": "both", "timer.tickStyle": "digital", "timer.tally": "stem",
  "clock.format": "24", "clock.size": "small", "clock.font": "mono",
  "themes.home.kind": "color", "themes.focus.kind": "color", "themes.ambient.kind": "color",
  "themes.home.id": "#123abc", "themes.focus.id": "#345abc", "themes.ambient.id": "#567abc",
  "quotes.category": "focus", "extras.defaultTab": "data", "extras.randomizer": "daily",
  "appearance.look": "companion", "appearance.fx": "grain", "appearance.scheme": "dark", "appearance.reminderGlass": "clear",
  "dash": "home", "lastTab": "about",
};
// Number lists are leaves too: each needs a valid replacement list.
const alternateLists: Record<string, number[]> = {
  "timer.quickPicks.focus": [20, 40, 60, 90, 120], "timer.quickPicks.breaks": [3, 7, 20],
};
function changedLeaves(value: unknown, path = ""): unknown {
  if (Array.isArray(value) && alternateLists[path]) return alternateLists[path];
  if (typeof value === "boolean") return !value;
  if (typeof value === "number") return value <= 1 ? (value === 0 ? 0.1 : value / 2) : value + 1;
  if (typeof value === "string") return alternateStrings[path] ?? "Portable setup";
  if (value && typeof value === "object" && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([key, leaf]) => [key, changedLeaves(leaf, path ? `${path}.${key}` : key)]));
  throw new Error(`Add a valid alternate for ${path}`);
}
function assertEveryLeafChanged(defaults: unknown, candidate: unknown, path = "") {
  if (defaults && typeof defaults === "object") {
    for (const [key, value] of Object.entries(defaults)) assertEveryLeafChanged(value, (candidate as Record<string, unknown>)[key], `${path}.${key}`);
  } else expect(candidate, path).not.toEqual(defaults);
}

it("round-trips every settings leaf through export, parse, restore, disk and reload sanitization", async () => {
  const b = await import("./backup"); const s = await import("../state/settings");
  const { dbGet } = await import("./db"); await s.calmFoundationReady;
  const different = changedLeaves(s.DEFAULT_SETTINGS) as typeof s.DEFAULT_SETTINGS;
  assertEveryLeafChanged(s.DEFAULT_SETTINGS, different);
  expect(s.sanitizeSettings(different)).toEqual(different); // all generated values must be valid
  s.settings.set(different);
  const file = await b.createBackup({ sections: ["settings"], includeName: true });
  const parsed = b.parseBackup(file);
  expect(parsed.data.settings).toEqual(different);
  s.settings.set(s.DEFAULT_SETTINGS);
  await b.restoreBackup(parsed, metadata);
  expect(s.settings.get()).toEqual(different);
  expect(await dbGet("settings")).toEqual(different);
  expect(s.sanitizeSettings(await dbGet("settings"))).toEqual(different);
});

it("anonymizes the name by default, includes it only on request and always includes settings", async () => {
  const b = await import("./backup"); const s = await import("../state/settings"); await s.calmFoundationReady;
  s.settingsUpdate("extras", { displayName: "Sample person" });
  for (const options of [false, true, { sections: [] }]) {
    const file = JSON.parse(await b.createBackup(options));
    expect(file.sections).toContain("settings"); expect(file.data.settings.extras.displayName).toBe(s.DEFAULT_SETTINGS.extras.displayName);
  }
  expect(JSON.parse(await b.createBackup({ includeName: true })).data.settings.extras.displayName).toBe("Sample person");
  expect(s.settings.get().extras.displayName).toBe("Sample person");
});

it("uses sections to export and import device and sound preferences, excluding all internal/account data", async () => {
  const b = await import("./backup"); const s = await import("../state/settings"); await s.calmFoundationReady;
  const { dbSetMany, dbGet } = await import("./db");
  await s.localPreferencesReady;
  const privateKeys = [...Object.entries(b.STORE_CLASS).filter(([, value]) => value.class === "internal").map(([key]) => key), "sync-account", "sync-meta"];
  await dbSetMany([...privateKeys.map(key => [key, { secret: "Must stay local" }] as [string, unknown]), ["mixer", { layers: [], mixes: [], favourites: [] }]]);
  s.localPreferences.set({ ...s.DEFAULT_LOCAL_PREFERENCES, floatingOnTop: false, muted: true, migrated: true });
  s.floatingGlass.set({ opacity: 0.8 });
  const parsed = b.parseBackup(await b.createBackup({ sections: ["sounds", "device"] }));
  expect(parsed.version).toBe(2); expect(parsed.exportedAt).toBeDefined();
  expect(parsed.sections).toEqual(["settings", "sounds", "device"]);
  expect(parsed.data.devicePreferences).toEqual(s.localPreferences.get()); expect(parsed.data.floatingGlass).toEqual({ opacity: 0.8 });
  for (const key of privateKeys) expect(parsed.data).not.toHaveProperty(key);
  expect(parsed.data).not.toHaveProperty("timer");
  s.floatingGlass.set({ opacity: 0.1 });
  await b.restoreBackup(parsed, metadata, ["device"]);
  expect(s.floatingGlass.get()).toEqual({ opacity: 0.8 }); expect(await dbGet("floatingGlass")).toEqual({ opacity: 0.8 });
});

it("applying only settings keeps tasks, stats and intent intact in memory and on disk", async () => {
  const b = await import("./backup"); const s = await import("../state/settings");
  const { tasks } = await import("../state/tasks"); const { stats } = await import("../state/stats"); const { intent, updateIntent } = await import("../state/intent");
  const { flushReadyStores } = await import("./store"); const { dbGet } = await import("./db");
  await s.calmFoundationReady; await Promise.all([tasks.ready, stats.ready, intent.ready]);
  tasks.set([{ id: "current", title: "Keep this task", done: false, createdAt: Date.now() }]);
  stats.set({ chunks: [], tasksDone: [{ taskId: "current", at: Date.now() }] }); updateIntent({ action: "Keep this next action" });
  await flushReadyStores();
  const before = { tasks: structuredClone(tasks.get()), stats: structuredClone(stats.get()), intent: structuredClone(intent.get()) };
  const parsed = b.parseBackup(JSON.stringify({ format: b.BACKUP_FORMAT, version: 2, sections: ["settings", "focus"], data: {
    settings: { ...s.DEFAULT_SETTINGS, sounds: { master: 0.2 } }, tasks: [], stats: { chunks: [], tasksDone: [] },
    intent: { action: "Replace", why: "", rev: 1, updatedAt: 0 }, notes: "Other notes",
  } }));
  const stamp = vi.fn(metadata);
  await b.restoreBackup(parsed, stamp, ["settings"]);
  expect(stamp).toHaveBeenCalledWith(["settings"]);
  expect(s.settings.get().sounds.master).toBe(0.2);
  expect({ tasks: tasks.get(), stats: stats.get(), intent: intent.get() }).toEqual(before);
  for (const [key, value] of Object.entries(before)) expect(await dbGet(key)).toEqual(value);
});

it("v1 device keys remain ignored, while v2 rejects invalid manifests and validates even unselected content", async () => {
  const b = await import("./backup");
  const wrap = (extra: object) => JSON.stringify({ format: b.BACKUP_FORMAT, version: 2, sections: ["settings"], data: { settings: {} }, ...extra });
  for (const sections of [undefined, [], ["focus"], ["settings", "settings"], ["settings", "future"]]) expect(() => b.parseBackup(wrap({ sections }))).toThrow(/sections/);
  expect(() => b.parseBackup(wrap({ data: { settings: {}, tasks: [] } }))).toThrow(/sections/);
  expect(() => b.parseBackup(wrap({ images: [] }))).toThrow(/sections/);
  expect(() => b.parseBackup(wrap({ sections: ["settings", "device"], data: { settings: {}, floatingGlass: { opacity: 5 } } }))).toThrow(/opacity/);
  expect(() => b.parseBackup(wrap({ sections: ["settings", "focus"], data: { settings: {}, tasks: "bad" } }))).toThrow(/tasks/);
  const old = b.parseBackup(wrap({ version: 1, data: { notes: "old", devicePreferences: { muted: true }, tinyStarts: {} } }));
  expect(old.sections).toEqual(["focus"]); expect(old.data).toEqual({ notes: "old" });
});

it("a failed selective import rolls live stores and disk back, and an empty selection writes nothing", async () => {
  const b = await import("./backup"); const s = await import("../state/settings"); const db = await import("./db");
  await s.calmFoundationReady; const { flushReadyStores } = await import("./store"); await flushReadyStores();
  const before = structuredClone(s.settings.get()); const diskBefore = await db.dbGet("settings");
  const parsed = b.parseBackup(await b.createBackup({ sections: ["settings"] }));
  (parsed.data.settings as typeof s.DEFAULT_SETTINGS).sounds.master = 0.123;
  const stamp = vi.fn(metadata);
  await expect(b.restoreBackup(parsed, stamp, [])).rejects.toThrow(/Choose/); expect(stamp).not.toHaveBeenCalled();
  vi.spyOn(db, "dbSetMany").mockRejectedValueOnce(new Error("Storage is full"));
  await expect(b.restoreBackup(parsed, metadata, ["settings"])).rejects.toThrow("Storage is full");
  expect(s.settings.get()).toEqual(before); expect(await db.dbGet("settings")).toEqual(diskBefore);
});

it('round-trips every task leaf and its recorded work with Focus data, including legacy v1', async () => {
  const b = await import('./backup'); const { tasks } = await import('../state/tasks');
  const { stats } = await import('../state/stats'); const db = await import('./db');
  await Promise.all([tasks.ready, stats.ready]);
  await (await import('../state/timer')).timerHydrationReady;
  const at = Date.now();
  const value = [{ id: 'parent', title: 'Write', done: false, createdAt: at, transitionAllowanceMin: null }, { id: 'estimated', title: 'Write project outline', emoji: 'pen-line', color: '#abcdef', etaMin: 20, transitionAllowanceMin: 10,
    done: true, parentId: 'parent', createdAt: at }];
  const recorded = { chunks: [{ id: 'work', taskId: 'estimated', kind: 'focus' as const, segment: 'focus' as const,
    start: at, ms: 900000, completed: false }], tasksDone: [{ taskId: 'estimated', at }] };
  expect(b.STORE_CLASS.tasks).toEqual({ class: 'content', section: 'focus' });
  expect(b.STORE_CLASS.stats).toEqual({ class: 'content', section: 'focus' });
  tasks.set(value); stats.set(recorded);
  for (const version of [1, 2]) {
    const file = JSON.parse(await b.createBackup({ sections: ['focus'] })); file.version = version;
    const parsed = b.parseBackup(JSON.stringify(file));
    tasks.set([]); stats.set({ chunks: [], tasksDone: [] });
    await b.restoreBackup(parsed, metadata, ['focus']);
    expect(tasks.get()).toEqual(value); expect(await db.dbGet('tasks')).toEqual(value);
    expect(stats.get()).toEqual(recorded); expect(await db.dbGet('stats')).toEqual(recorded);
  }
  const legacy = b.parseBackup(JSON.stringify({ format: b.BACKUP_FORMAT, version: 1, data: {
    tasks: [{ id: 'old', title: 'No guess', done: false, createdAt: at }],
  } }));
  expect(legacy.data.tasks).toEqual([{ id: 'old', title: 'No guess', done: false, createdAt: at }]);
});

it.each([1, 2])("preserves every away chunk field in v%s backups, including multi-day gaps", async version => {
  const b = await import("./backup"); const { stats } = await import("../state/stats"); const { dbGet } = await import("./db");
  await stats.ready;
  const chunk = { id: "away", kind: "break", segment: "short", start: Date.now(), ms: 3 * 86_400_000, completed: false, away: true, futureField: { kept: true } };
  const file = { format: b.BACKUP_FORMAT, version, ...(version === 2 ? { sections: ["settings", "focus"] } : {}), data: { settings: {}, stats: { chunks: [chunk], tasksDone: [] } } };
  await b.restoreBackup(b.parseBackup(JSON.stringify(file)), metadata);
  expect((await dbGet<any>("stats")).chunks).toEqual([chunk]);
  expect(b.parseBackup(await b.createBackup({ sections: ["focus"] })).data.stats).toEqual({ chunks: [chunk], tasksDone: [] });
  expect(b.STORE_CLASS).toHaveProperty("clockPresence", { class: "internal", section: null });
  expect(JSON.parse(await b.createBackup({ sections: ["focus", "device"] })).data).not.toHaveProperty("clockPresence");
});

it("N1: every intent leaf round-trips in Focus backups; legacy omission preserves the same action only", async () => {
  const b = await import("./backup"); const { intent } = await import("../state/intent");
  const { dbGet } = await import("./db"); await intent.ready;
  const value = { action: "Draft", why: "Share", cue: "After tea", reward: "Walk", sufficientFinish: "Three paragraphs", portion: "Introduction", rev: 4, updatedAt: 100 };
  intent.set(value);
  const parsed = b.parseBackup(await b.createBackup({ sections: ["focus"] }));
  expect(parsed.data.intent).toEqual(value);
  intent.set({ action: "", why: "", rev: 0, updatedAt: 0 });
  await b.restoreBackup(parsed, metadata, ["focus"]);
  expect(intent.get()).toEqual(value); expect(await dbGet("intent")).toEqual(value);
  for (const [action, finish] of [["Draft", "Three paragraphs"], ["Read", undefined]] as const) {
    const old = { ...parsed, data: { intent: { action, why: "Old edit", rev: 5, updatedAt: 101 } } };
    await b.restoreBackup(old, metadata, ["focus"]);
    expect(intent.get().sufficientFinish).toBe(finish);
    expect(intent.get().portion).toBe(action === "Draft" ? "Introduction" : undefined);
    expect((await dbGet<typeof value>("intent"))?.sufficientFinish).toBe(finish);
  }
});

it('N2: a legacy Focus import preserves a matching leaf allowance; null clears and parents reject it', async () => {
  const b = await import('./backup'); const { tasks } = await import('../state/tasks');
  await (await import('../state/timer')).timerHydrationReady;
  const task = { id: 'a', title: 'Draft', done: false, createdAt: Date.now() };
  tasks.set([{ ...task, transitionAllowanceMin: 10 }]);
  const file = (rows: unknown[]) => JSON.stringify({ format: b.BACKUP_FORMAT, version: 1, data: { tasks: rows } });
  await b.restoreBackup(b.parseBackup(file([task])), metadata);
  expect(tasks.get()[0].transitionAllowanceMin).toBe(10);
  await b.restoreBackup(b.parseBackup(file([{ ...task, transitionAllowanceMin: null }])), metadata);
  expect(tasks.get()[0].transitionAllowanceMin).toBeNull();
  expect(() => b.parseBackup(file([{ ...task, transitionAllowanceMin: 10 }, { ...task, id: 'child', parentId: 'a' }]))).toThrow(/allowance/);
});

it.each([1, 2])('round-trips every local stop-label leaf in Focus v%s without syncing internal attempts', async version => {
  const b = await import('./backup'), o = await import('../state/stopOutcomes'), db = await import('./db');
  const f = await import('./store'); await (await import('../state/timer')).timerHydrationReady;
  const label = { id: 'attempt', at: Date.now(), action: 'Keep the opening', taskId: 'task' };
  o.stopOutcomes.set({ attempt: label });
  const file = JSON.parse(await b.createBackup({ sections: ['focus'] })); file.version = version;
  expect(file.data.stopOutcomes).toEqual({ attempt: label }); expect(file.data).not.toHaveProperty('stopAttempt');
  expect((await import('./sync')).SYNC_KEYS).not.toContain('stopOutcomes'); expect((await import('./sync')).SYNC_KEYS).not.toContain('stopAttempt');
  o.stopOutcomes.set({}); await b.restoreBackup(b.parseBackup(JSON.stringify(file)), metadata, ['focus']);
  expect(o.stopOutcomes.get()).toEqual({ attempt: label }); expect(await db.dbGet('stopOutcomes')).toEqual({ attempt: label });
  await b.restoreBackup(b.parseBackup(JSON.stringify({ format: b.BACKUP_FORMAT, version, ...(version === 2 ? { sections: ['settings'] } : {}), data: { settings: {} } })), metadata);
  expect(o.stopOutcomes.get()).toEqual({ attempt: label }); // old files omit it, never delete it
  const before = await db.dbGet('stopOutcomes'); file.data.stopOutcomes.attempt.at = -1;
  expect(() => b.parseBackup(JSON.stringify(file))).toThrow(); expect(await db.dbGet('stopOutcomes')).toEqual(before);
  file.data.stopOutcomes = {}; await b.restoreBackup(b.parseBackup(JSON.stringify(file)), metadata, ['focus']);
  expect(o.stopOutcomes.get()).toEqual({}); await f.flushReadyStores();
});

it.each([1, 2])("N5: plain recall notes round-trip in Focus v%s with existing classification", async version => {
  const b = await import("./backup"); const { notes } = await import("../state/notes"); const { dbGet } = await import("./db");
  await notes.ready; const text = "Existing notes\n\n## Explain from memory\nMy explanation";
  notes.set(text);
  expect(b.STORE_CLASS.notes).toEqual({ class: "content", section: "focus" });
  const exported = JSON.parse(await b.createBackup({ sections: ["focus"] }));
  exported.version = version;
  const parsed = b.parseBackup(JSON.stringify(exported)); notes.set("Changed");
  await b.restoreBackup(parsed, metadata, ["focus"]);
  expect(notes.get()).toBe(text); expect(await dbGet("notes")).toBe(text);
  expect(JSON.parse(await b.createBackup({ sections: [] })).data).not.toHaveProperty("notes");
});

it("the idle reminder travels only in the device section, validated, and never syncs", async () => {
  const b = await import("./backup"); const s = await import("../state/settings"); const n = await import("../state/idleNudge");
  await s.calmFoundationReady; await n.idleNudge.ready;
  const mine = { ...n.DEFAULT_IDLE_NUDGE, enabled: true, every: 45, from: "08:00", to: "12:00", message: "Open the draft" };
  n.idleNudge.set(mine);
  expect(b.STORE_CLASS.idleNudge).toEqual({ class: "device", section: "device" });
  expect((await import("./sync")).SYNC_KEYS).not.toContain("idleNudge");
  expect(b.parseBackup(await b.createBackup({ sections: ["settings"] })).data).not.toHaveProperty("idleNudge");
  const parsed = b.parseBackup(await b.createBackup({ sections: ["device"] }));
  expect(parsed.data.idleNudge).toEqual(mine);
  n.idleNudge.set(n.DEFAULT_IDLE_NUDGE);
  await b.restoreBackup(parsed, metadata, ["device"]);
  expect(n.idleNudge.get()).toEqual(mine);
  const wrap = (idleNudge: unknown) => JSON.stringify({ format: b.BACKUP_FORMAT, version: 2, sections: ["settings", "device"], data: { settings: {}, idleNudge } });
  expect(() => b.parseBackup(wrap({ ...mine, every: 2 }))).toThrow(/idle reminder/);
  expect(() => b.parseBackup(wrap({ ...mine, from: "9am" }))).toThrow(/idle reminder/);
});

it("carries the menu bar text options in the device section only", async () => {
  const b = await import("./backup"); const s = await import("../state/settings"); await s.calmFoundationReady;
  const { menuBarText, DEFAULT_MENU_BAR_TEXT } = await import("../state/menuBar");
  await menuBarText.ready;
  const chosen = { task: true, maxLength: 16, breakTime: false, seconds: false };
  menuBarText.set(chosen);
  expect(b.parseBackup(await b.createBackup({ sections: ["sounds"] })).data).not.toHaveProperty("menuBarText");
  const parsed = b.parseBackup(await b.createBackup({ sections: ["device"] }));
  expect(parsed.data.menuBarText).toEqual(chosen);
  menuBarText.set(DEFAULT_MENU_BAR_TEXT);
  await b.restoreBackup(parsed, metadata, ["device"]);
  expect(menuBarText.get()).toEqual(chosen);
});
