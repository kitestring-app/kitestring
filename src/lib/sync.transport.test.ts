import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => { vi.resetModules(); vi.stubGlobal("BroadcastChannel", undefined); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('uses cookies on web and keeps auth data inside the desktop bridge on Mac', async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true, email: 'test@example.invalid' }));
  vi.stubGlobal('fetch', fetch);
  const { cloudRequest } = await import('./sync');
  await cloudRequest('GET', '/api/me');
  expect(fetch.mock.calls[0]).toMatchObject(['/api/me', { credentials: 'same-origin', redirect: 'error' }]);
  const status = vi.fn(async () => ({ status: 200, data: { ok: true } }));
  const request = vi.fn(async () => ({ status: 200, data: { ok: true, entries: [] } }));
  const signIn = vi.fn(async () => ({ status: 200, data: { ok: true } }));
  vi.stubGlobal('window', { desktop: { cloud: { status, request, signIn } } });
  await cloudRequest('GET', '/api/me');
  await cloudRequest('GET', '/api/sync');
  const password = crypto.randomUUID();
  await cloudRequest('POST', '/api/auth/login', { email: 'test@example.invalid', password });
  expect(status).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith('GET', '/api/sync', undefined);
  expect(signIn).toHaveBeenCalledWith('test@example.invalid', password);
  expect(fetch).toHaveBeenCalledOnce();
});

async function setup() {
  const db = await import('./db');
  for (const key of await db.dbKeys()) await db.dbDel(key);
  await db.dbSet('settings', {});
  const sync = await import('./sync');
  const store = await import('./store');
  await (await import('../state/settings')).calmFoundationReady;
  const notes = store.createStore('notes', '');
  const tasks = store.createStore<unknown[]>('tasks', []);
  await Promise.all([notes.ready, tasks.ready]);
  notes.set('local notes'); tasks.set(['local task']);
  await store.flushAll();
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'custom-pomodoro.custom-pomodoro.workers.dev' });
  vi.stubGlobal('document', { addEventListener: vi.fn(), visibilityState: 'visible' });
  const puts: unknown[] = [];
  type Entry = { key: string; value: unknown; updatedAt: number };
  const account = new Map<string, Entry>([['notes', { key: 'notes', value: 'account notes', updatedAt: Date.now() - 1000 }]]);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/me') return Response.json({ ok: false }, { status: 401 });
    if (url === '/api/auth/login') return Response.json({ ok: true, email: 'test@example.invalid' });
    if (url === '/api/sync' && init.method === 'GET') return Response.json({ entries: [...account.values()] });
    if (url === '/api/sync' && init.method === 'PUT') {
      const body = JSON.parse(init.body as string) as { entries: Entry[] };
      puts.push(body);
      // Like servers from before `basedOn`: an older entry is ignored without an error. worker/simultaneous.test.ts uses the real one.
      for (const entry of body.entries) if (entry.updatedAt > (account.get(entry.key)?.updatedAt ?? 0)) account.set(entry.key, entry);
    }
    return Response.json({ ok: true });
  });
  vi.stubGlobal('fetch', fetch);
  vi.useFakeTimers({ toFake: ["setInterval"] });
  await sync.startSync();
  await sync.signIn('test@example.invalid', crypto.randomUUID());
  return { sync, store, db, notes, tasks, fetch, puts, account };
}
it('waits for an explicit first-device choice and keep uploads the device data', async () => {
  const { sync, notes, fetch, puts, account } = await setup();
  expect(sync.syncStatus.get().state).toBe('choice');
  expect(fetch.mock.calls.filter(c => c[0] === '/api/sync')).toHaveLength(0);
  await sync.syncNow();
  expect(fetch.mock.calls.filter(c => c[0] === '/api/sync')).toHaveLength(0);
  const seen = account.get('notes')!.updatedAt;
  await sync.chooseInitialData('keep');
  expect(notes.get()).toBe('local notes');
  expect(puts).toMatchObject([{ entries: expect.arrayContaining([{ key: 'notes', value: 'local notes', updatedAt: expect.any(Number), basedOn: seen }]) }]);
  expect(sync.syncStatus.get().state).toBe('ok');
  await sync.signOut();
  const count = fetch.mock.calls.length;
  await sync.syncNow();
  expect(fetch.mock.calls).toHaveLength(count);
  expect(notes.get()).toBe('local notes');
});
it('replace takes account data and clears local values absent in the account', async () => {
  const { sync, notes, tasks, puts, db } = await setup();
  await sync.chooseInitialData('replace');
  expect(notes.get()).toBe('account notes');
  expect(tasks.get()).toEqual([]);
  expect(puts).toEqual([]);
  expect(await db.dbGet('sync-account')).toBe('test@example.invalid');
});
it('gives the same readable rate-limit message through either transport', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false }, { status: 429, headers: { 'Retry-After': '120' } })));
  const { cloudRequest } = await import('./sync');
  await expect(cloudRequest('POST', '/api/auth/login', {})).rejects.toThrow('Try again in 2 minutes.');
});

it('C2: all nine dirty keys upload together, including the whole intent document', async () => {
  const { sync, store, puts } = await setup();
  const { intent, updateIntent } = await import('../state/intent');
  for (const key of sync.SYNC_KEYS) {
    if (['notes', 'tasks', 'intent'].includes(key)) continue;
    const state = store.createStore(key, {}); await state.ready; state.set({ changed: true });
  }
  updateIntent({ action: 'Open the document', why: 'Share an outline', cue: 'After lunch, open the draft', reward: 'Tea outside' });
  await store.flushAll();
  await sync.chooseInitialData('keep');
  expect(puts).toHaveLength(1);
  const sent = puts[0] as { entries: { key: string; value: unknown }[] };
  expect(sent.entries.map(e => e.key).sort()).toEqual([...sync.SYNC_KEYS].sort());
  expect(sent.entries.find(e => e.key === 'intent')?.value).toEqual(intent.get());
  await sync.signOut();
});
it.each([401, 413])('C2: %s keeps the local intent and never reports a successful sync', async code => {
  const { sync, store, fetch } = await setup();
  await sync.chooseInitialData('keep');
  const { intent, updateIntent } = await import('../state/intent');
  updateIntent({ action: 'Keep this offline', why: 'Local work matters' }); await store.flushAll();
  const original = structuredClone(intent.get());
  const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'PUT'
    ? Response.json({ error: 'Upload unavailable' }, { status: code }) : fallback(url, init));
  await sync.syncNow();
  expect(intent.get()).toEqual(original);
  expect(sync.syncStatus.get().state).toBe(code === 401 ? 'signedOut' : 'error');
  expect(sync.syncStatus.get().state).not.toBe('ok');
  await sync.signOut();
});
it('C2: invalid remote shape cannot replace the local document', async () => {
  const { sync, store, fetch } = await setup(); await sync.chooseInitialData('keep');
  const { intent, updateIntent } = await import('../state/intent');
  updateIntent({ action: 'Saved action', why: '' }); await store.flushAll();
  const original = structuredClone(intent.get()); const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'GET'
    ? Response.json({ entries: [{ key: 'intent', value: { action: 'incomplete' }, updatedAt: Date.now() + 1000 }, { key: 'notes', value: 'still sync notes', updatedAt: Date.now() + 1000 }] }) : fallback(url, init));
  await sync.syncNow();
  expect(intent.get()).toEqual(original); expect(sync.syncStatus.get().state).toBe('ok');
  expect(sync.syncStatus.get().warnings).toEqual({ intent: expect.stringContaining('local next action is kept') });
  expect(store.storeValue('notes')).toBe('still sync notes');
  await sync.signOut();
});

it('C6: an in-flight pull cannot replace imported intent, including an equal-time import', async () => {
  const { sync, store, fetch, db } = await setup(); await sync.chooseInitialData('keep');
  const { intent, updateIntent } = await import('../state/intent');
  updateIntent({ action: 'Before import', why: '' }); await store.flushAll();
  const originalTime = (await db.dbGet<Record<string, number>>('sync-meta'))!.intent;
  const stamp = await sync.metaAfterImport(['intent'], originalTime); expect(stamp[1].intent).toBeGreaterThan(originalTime);
  const fallback = fetch.getMockImplementation()!;
  let finish!: (response: Response) => void; let started!: () => void;
  const fetching = new Promise<void>(resolve => { started = resolve; });
  fetch.mockImplementation(async (url, init) => {
    if (url === '/api/sync' && init.method === 'GET') { started(); return new Promise<Response>(resolve => { finish = resolve; }); }
    return fallback(url, init);
  });
  const pulling = sync.syncNow(); await fetching;
  const { restoreBackup } = await import('./backup');
  const imported = { action: 'Imported action', why: 'Keep together', rev: 12, updatedAt: Date.now() };
  const restoring = restoreBackup({ data: { intent: imported } }, sync.metaAfterImport);
  finish(Response.json({ entries: [{ key: 'intent', value: { ...imported, action: 'Stale remote' }, updatedAt: Date.now() + 1000 }] }));
  await Promise.all([pulling, restoring]); expect(intent.get()).toEqual(imported);
  expect(await db.dbGet('intent')).toEqual(imported);
  fetch.mockImplementation(fallback); await sync.syncNow(); expect(intent.get()).toEqual(imported);
  await sync.signOut();
});

it('1: fresh sign-in syncs without a choice, pulls remote settings and rederives the preset', async () => {
  const db = await import('./db'); for (const key of await db.dbKeys()) await db.dbDel(key);
  const s = await import('../state/settings'); await s.calmFoundationReady;
  expect(s.presetState.get().provisional).toBe(true);
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'custom-pomodoro.custom-pomodoro.workers.dev' });
  vi.stubGlobal('document', { addEventListener: vi.fn(), visibilityState: 'visible' });
  const puts: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url === '/api/me') return Response.json({}, { status: 401 });
    if (url === '/api/auth/login') return Response.json({ email: 'test@example.invalid' });
    if (init.method === 'GET') return Response.json({ entries: [{ key: 'settings', value: { timer: { ...s.STRONG_PATCH, display: "hidden", lengths: { pomodoro: 47 } } }, updatedAt: 100 }] });
    if (url === '/api/sync' && init.method === 'PUT') puts.push(JSON.parse(init.body as string)); return Response.json({ ok: true });
  }));
  vi.useFakeTimers({ toFake: ['setInterval'] });
  const sync = await import('./sync'); const states: string[] = [];
  const off = sync.syncStatus.subscribe(() => states.push(sync.syncStatus.get().state));
  await sync.startSync(); await sync.signIn('test@example.invalid', crypto.randomUUID());
  expect(states).toContain('syncing'); expect(states).not.toContain('choice');
  expect(s.settings.get().timer).toMatchObject({ ...s.STRONG_PATCH, display: "hidden", lengths: { pomodoro: 47 } });
  expect(s.supportPresetLabel()).toBe('Strong'); expect(s.presetState.get().provisional).toBe(false);
  expect(puts).toEqual([]); off(); await sync.signOut();
});
it('4: client pulls known intent fields from a future document and strips unknown fields', async () => {
  const { sync, store, fetch } = await setup(); await sync.chooseInitialData('keep');
  const known = { action: 'New draft', why: 'Share it', cue: 'After lunch, open the draft', reward: 'Tea outside', rev: 9, updatedAt: 100 };
  const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'GET'
    ? Response.json({ entries: [{ key: 'intent', value: { ...known, future: { enabled: true } }, updatedAt: Date.now() + 1000 }] }) : fallback(url, init));
  await sync.syncNow(); expect(store.storeValue('intent')).toEqual(known);
  expect(sync.syncStatus.get()).toMatchObject({ state: 'ok', warnings: {} }); await sync.signOut();
});

it('review2 P1: timer-only atomic saves never stamp or upload stale stats over a remote session', async () => {
  const { sync, store, fetch, puts, db } = await setup();
  const stats = store.createStore('stats', { chunks: [] as { segId: string; ms: number }[] });
  const timer = store.createStore('timer', { reentry: 'paused' });
  await Promise.all([stats.ready, timer.ready]);
  store.registerPersistenceGroup(['timer', 'stats']);
  await sync.chooseInitialData('keep'); puts.length = 0;
  const oldMeta = (await db.dbGet<Record<string, number>>('sync-meta'))?.stats ?? 0;
  const remote = { chunks: [{ segId: 'other-device-session', ms: 60_000 }] };
  const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'GET'
    ? Response.json({ entries: [{ key: 'stats', value: remote, updatedAt: oldMeta + 1000 }] }) : fallback(url, init));
  const notified: string[][] = []; const off = store.onPersisted(keys => notified.push(keys));
  timer.set({ reentry: '' }); await store.flushReadyStores();
  expect(notified).toContainEqual(['timer']);
  expect((await db.dbGet<Record<string, number>>('sync-meta'))?.stats ?? 0).toBe(oldMeta);
  await sync.syncNow();
  expect(stats.get()).toEqual(remote);
  expect(puts.flatMap(p => (p as { entries: { key: string }[] }).entries).filter(e => e.key === 'stats')).toEqual([]);
  off(); await sync.signOut();
});

it('round-trips Hide stats within the whole settings document through sync upload and pull', async () => {
  const { sync, store, fetch, puts } = await setup();
  const s = await import('../state/settings');
  s.settingsUpdate('extras', { hideStats: true }); await store.flushAll();
  await sync.chooseInitialData('keep');
  const sent = (puts[0] as { entries: { key: string; value: typeof s.DEFAULT_SETTINGS }[] }).entries.find(e => e.key === 'settings')!.value;
  expect(sent.extras.hideStats).toBe(true); expect(sent).toEqual(s.settings.get());
  s.settings.set(s.DEFAULT_SETTINGS); await store.flushAll();
  const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'GET'
    ? Response.json({ entries: [{ key: 'settings', value: sent, updatedAt: Date.now() + 1000 }] }) : fallback(url, init));
  await sync.syncNow();
  expect(s.settings.get()).toEqual(sent); expect((await (await import('./db')).dbGet<typeof sent>('settings'))?.extras.hideStats).toBe(true);
  await sync.signOut();
});

it('round-trips the wallpaper override through settings sync', async () => {
  const { sync, store, fetch, puts } = await setup();
  const s = await import('../state/settings');
  s.settingsUpdate('appearance', { look: 'sketch', lookBackdrop: false }); await store.flushAll();
  await sync.chooseInitialData('keep');
  const sent = (puts[0] as { entries: { key: string; value: typeof s.DEFAULT_SETTINGS }[] }).entries.find(e => e.key === 'settings')!.value;
  expect(sent.appearance.lookBackdrop).toBe(false);
  s.settings.set(s.DEFAULT_SETTINGS); await store.flushAll();
  const fallback = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => url === '/api/sync' && init.method === 'GET'
    ? Response.json({ entries: [{ key: 'settings', value: sent, updatedAt: Date.now() + 1000 }] }) : fallback(url, init));
  await sync.syncNow();
  expect(s.settings.get().appearance).toEqual(sent.appearance);
  expect((await (await import('./db')).dbGet<typeof sent>('settings'))?.appearance.lookBackdrop).toBe(false);
  await sync.signOut();
});

it('mixed-version task estimates survive pull, unrelated edits and push without a new sync key', async () => {
  const { sync, tasks, fetch, store, puts } = await setup();
  const value = [{ id: 'estimated', title: 'Draft', etaMin: 20, done: false, createdAt: Date.now() },
    { id: 'legacy', title: 'Old task', done: false, createdAt: Date.now() }];
  fetch.mockImplementation(async (url, init) => {
    if (url === '/api/sync' && init.method === 'GET') return Response.json({ entries: [{ key: 'tasks', value, updatedAt: 1 }] });
    if (url === '/api/sync' && init.method === 'PUT') puts.push(JSON.parse(init.body as string));
    return Response.json({ ok: true });
  });
  await sync.chooseInitialData('replace'); expect(tasks.get()).toEqual(value);
  tasks.set(value.map(t => ({ ...t, title: t.title + ' edited' })));
  await store.flushAll(); await sync.syncNow();
  expect(puts).toMatchObject([{ entries: expect.arrayContaining([{ key: 'tasks', basedOn: 1, value: value.map(t => ({ ...t, title: t.title + ' edited' })), updatedAt: expect.any(Number) }]) }]);
});

it('away chunks and future fields survive upload and remote application while presence stays local', async () => {
  const { sync, store, puts } = await setup();
  const value = { chunks: [{ id: 'away', kind: 'break', segment: 'short', start: Date.now(), ms: 3 * 86_400_000, completed: false, away: true, futureField: { kept: true } }], tasksDone: [] };
  const stats = store.createStore('stats', { chunks: [] as unknown[], tasksDone: [] }); await stats.ready; stats.set(value);
  const presence = store.createStore('clockPresence', null); await presence.ready;
  await store.flushAll(); await sync.chooseInitialData('keep');
  const entries = (puts[0] as { entries: { key: string; value: unknown }[] }).entries;
  expect(entries.find(e => e.key === 'stats')?.value).toEqual(value);
  expect(entries.some(e => e.key === 'clockPresence')).toBe(false);
  const remote = { ...value, chunks: [{ ...value.chunks[0], id: 'remote' }] };
  await store.applySyncedValue('stats', remote); expect(stats.get()).toEqual(remote);
  expect(await (await import('./db')).dbGet('stats')).toEqual(remote); await sync.signOut();
});

it("N1: sync preserves enough from legacy same-action pulls and accepts explicit clear", async () => {
  const { sync, fetch, store } = await setup();
  const { intent, updateIntent } = await import("../state/intent"); await intent.ready;
  updateIntent({ action: "Draft", sufficientFinish: "Three paragraphs", portion: "Introduction" }); await store.flushAll();
  let value: { action: string; why: string; rev: number; updatedAt: number; sufficientFinish?: string } = { action: "Draft", why: "Old client", rev: 2, updatedAt: 100 };
  let stamp = Date.now() + 1000;
  fetch.mockImplementation(async (url, init) => Response.json(url === '/api/sync' && init.method === 'GET'
    ? { entries: [{ key: 'intent', value, updatedAt: stamp++ }] } : { ok: true }));
  await sync.chooseInitialData("replace");
  expect(intent.get().sufficientFinish).toBe("Three paragraphs");
  expect(intent.get().portion).toBe("Introduction");
  expect((await (await import("./db")).dbGet<any>("intent")).sufficientFinish).toBe("Three paragraphs");
  value = { ...value, sufficientFinish: "" } as typeof value;
  await sync.syncNow(); expect(intent.get().sufficientFinish).toBe("");
  await sync.signOut();
});

it('N2: a legacy task pull preserves the allowance, explicit null clears and invalid values keep local data', async () => {
  const { sync, store, tasks, fetch, db } = await setup();
  const task = { id: 'a', title: 'Draft', etaMin: 20, done: false, createdAt: Date.now() };
  tasks.set([{ ...task, transitionAllowanceMin: 10 }]); await store.flushAll();
  let rows: unknown[] = [task], stamp = Date.now() + 1000;
  fetch.mockImplementation(async (url, init) => Response.json(url === '/api/sync' && init.method === 'GET'
    ? { entries: [{ key: 'tasks', value: rows, updatedAt: stamp++ }] } : { ok: true }));
  await sync.chooseInitialData('replace');
  expect(tasks.get()).toEqual([{ ...task, transitionAllowanceMin: 10 }]);
  expect(await db.dbGet('tasks')).toEqual(tasks.get());
  rows = [{ ...task, transitionAllowanceMin: null }]; await sync.syncNow();
  expect(tasks.get()).toEqual(rows);
  rows = [{ ...task, transitionAllowanceMin: -1 }]; await sync.syncNow();
  expect(sync.syncStatus.get().warnings?.tasks).toMatch(/invalid/);
  expect(tasks.get()).toEqual([{ ...task, transitionAllowanceMin: null }]);
  await sync.signOut();
});
it('N2: upgraded task uploads identify their writer and null remote rows do not abort later keys', async () => {
  const { sync, store, fetch, notes, puts } = await setup();
  const { tasks } = await import('../state/tasks'); await tasks.ready;
  const task = { id: 'a', title: 'Draft', done: false, createdAt: Date.now() };
  tasks.set([{ ...task, transitionAllowanceMin: 10 }]); await store.flushAll();
  await sync.chooseInitialData('keep');
  expect(puts).toMatchObject([{ taskAllowanceVersion: 1 }]);
  let stamp = Date.now() + 1000;
  fetch.mockImplementation(async (url, init) => Response.json(url === '/api/sync' && init.method === 'GET'
    ? { entries: [{ key: 'tasks', value: [null, task], updatedAt: stamp++ }, { key: 'notes', value: 'Later key retained', updatedAt: stamp++ }] } : { ok: true }));
  await sync.syncNow();
  expect(tasks.get()).toEqual([{ ...task, transitionAllowanceMin: 10 }]);
  expect(notes.get()).toBe('Later key retained');
  expect(sync.syncStatus.get().state).toBe('ok'); await sync.signOut();
});

const row = (id: string, extra: object = {}) => ({ id, title: id, done: false, createdAt: 1, ...extra });
/** Another device writes straight to the account. */
const elsewhere = (account: Map<string, { key: string; value: unknown; updatedAt: number }>, key: string, value: unknown, ahead = 5) =>
  account.set(key, { key, value, updatedAt: (account.get(key)?.updatedAt ?? Date.now()) + ahead });

it("remembers an empty account so both devices' first additions survive", async () => {
  const { sync, store, tasks, notes, account } = await setup();
  const parked = store.createStore<unknown[]>("parked", []);
  await parked.ready;
  account.clear();
  await sync.chooseInitialData("replace");
  expect(account.size).toBe(0);
  tasks.set([row("offline")]);
  parked.set([row("offline")]);
  notes.set("offline");
  await store.flushAll();
  for (const key of ["tasks", "parked"]) elsewhere(account, key, [row("online")]);
  elsewhere(account, "notes", "online");
  await sync.syncNow();
  for (const [key, items] of [["tasks", tasks.get()], ["parked", parked.get()]] as const) {
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([row("offline"), row("online")]));
    expect(account.get(key)?.value).toEqual(items);
  }
  expect(notes.get().split("\n").sort()).toEqual(["offline", "online"]);
  expect(account.get("notes")?.value).toBe(notes.get());
  await sync.signOut();
});

it("does not restore tasks deleted before or after this device first saw them", async () => {
  const { sync, store, tasks, account } = await setup();
  account.clear();
  await sync.chooseInitialData("replace");
  // This device stays offline while a task is created and removed elsewhere.
  tasks.set([row("offline")]);
  await store.flushAll();
  elsewhere(account, "tasks", [row("unseen")]);
  elsewhere(account, "tasks", []);
  await sync.syncNow();
  expect(tasks.get()).toEqual([row("offline")]);
  expect(account.get("tasks")?.value).toEqual(tasks.get());
  // Once the first addition is shared, an unrelated new edit must respect a remote deletion.
  tasks.set([row("offline"), row("new")]);
  await store.flushAll();
  elsewhere(account, "tasks", []);
  await sync.syncNow();
  expect(tasks.get()).toEqual([row("new")]);
  expect(account.get("tasks")?.value).toEqual(tasks.get());
  await sync.signOut();
});

it("merges distinct edits even when both devices stamped them in the same millisecond", async () => {
  const { sync, store, tasks, db, account } = await setup();
  const left = row("left"), right = row("right");
  tasks.set([left, right]);
  await store.flushAll();
  await sync.chooseInitialData("keep");
  tasks.set([left, { ...right, title: "Right B" }]);
  await store.flushAll();
  const stamp = (await db.dbGet<{ tasks: number }>("sync-meta"))!.tasks;
  expect(stamp).toBeGreaterThan(account.get("tasks")!.updatedAt);
  account.set("tasks", { key: "tasks", value: [{ ...left, title: "Left A" }, right], updatedAt: stamp });
  await sync.syncNow();
  expect(tasks.get()).toEqual([{ ...left, title: "Left A" }, { ...right, title: "Right B" }]);
  expect(account.get("tasks")!.value).toEqual(tasks.get());
  await sync.signOut();
});

it("combines tasks and sessions added on two devices since the last sync", async () => {
  const { sync, store, tasks, account } = await setup();
  const { stats } = await import("../state/stats"); await stats.ready;
  const chunk = (id: string) => ({ id, kind: "focus" as const, segment: "focus" as const, start: 1, ms: 60_000, completed: true });
  tasks.set([row("shared"), row("finished")]); stats.set({ chunks: [chunk("old")], tasksDone: [] });
  await store.flushAll();
  await sync.chooseInitialData("keep");
  elsewhere(account, "tasks", [row("shared", { etaMin: 25 }), row("finished"), row("phone")]);
  elsewhere(account, "stats", { chunks: [chunk("old"), chunk("phone")], tasksDone: [] });
  tasks.set([row("shared", { done: true }), row("laptop")]); // "finished" deleted here
  stats.set({ chunks: [chunk("old"), chunk("laptop")], tasksDone: [] });
  await store.flushAll();
  await sync.syncNow();
  const byId = (value: unknown) => [...value as { id: string }[]].sort((a, b) => a.id.localeCompare(b.id));
  expect(byId(tasks.get())).toEqual([row("laptop"), row("phone"), row("shared", { done: true, etaMin: 25 })]);
  expect(byId(stats.get().chunks).map(c => c.id)).toEqual(["laptop", "old", "phone"]);
  expect(account.get("tasks")!.value).toEqual(tasks.get());
  expect(account.get("stats")!.value).toEqual(stats.get());
  const settled = account.get("tasks")!.updatedAt;
  await sync.syncNow();
  expect(account.get("tasks")!.updatedAt).toBe(settled);
  expect(sync.syncStatus.get().state).toBe("ok"); await sync.signOut();
});
it("keeps this device's new task when the server silently ignored its upload", async () => {
  const { sync, store, tasks, account, fetch } = await setup();
  tasks.set([row("a")]); await store.flushAll();
  await sync.chooseInitialData("keep");
  const server = fetch.getMockImplementation()!;
  fetch.mockImplementation(async (url, init) => {
    // The phone writes between this device's read and its upload.
    if (url === "/api/sync" && init.method === "PUT") elsewhere(account, "tasks", [row("a"), row("phone")], 60_000);
    return server(url, init);
  });
  tasks.set([row("a"), row("laptop")]); await store.flushAll();
  await sync.syncNow();
  expect((account.get("tasks")!.value as { id: string }[]).map(t => t.id)).toEqual(["a", "phone"]);
  fetch.mockImplementation(server);
  await sync.syncNow();
  expect((tasks.get() as { id: string }[]).map(t => t.id).sort()).toEqual(["a", "laptop", "phone"]);
  expect((account.get("tasks")!.value as { id: string }[]).map(t => t.id).sort()).toEqual(["a", "laptop", "phone"]);
  await sync.signOut();
});
it("stays signed in when the app opens offline, and syncs once the connection is back", async () => {
  const { sync, store, notes, db, account, fetch } = await setup();
  await sync.chooseInitialData("keep");
  await store.flushAll();
  const server = fetch.getMockImplementation()!;
  vi.resetModules();
  const network = new EventTarget();
  vi.stubGlobal("window", network);
  const next = await import("./sync"), nextStore = await import("./store"), nextDb = await import("./db");
  for (const key of await db.dbKeys()) await nextDb.dbSet(key, await db.dbGet(key));
  await (await import("../state/settings")).calmFoundationReady;
  const nextNotes = nextStore.createStore("notes", ""); await nextNotes.ready;
  expect(nextNotes.get()).toBe(notes.get());
  fetch.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
  await next.startSync();
  expect(next.syncStatus.get()).toMatchObject({ state: "error", email: "test@example.invalid", error: expect.stringMatching(/sync when you're back online/) });
  nextNotes.set("written offline"); await nextStore.flushAll();
  fetch.mockImplementation(async (url, init) => url === "/api/me" ? Response.json({ ok: true, email: "test@example.invalid" }) : server(url, init));
  network.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(next.syncStatus.get().state).toBe("ok"));
  expect(account.get("notes")!.value).toBe("written offline");
  await next.signOut();
});
it("explains a sign-in page answering instead of the account, and does not sign out", async () => {
  const { sync, fetch } = await setup();
  await sync.chooseInitialData("keep");
  fetch.mockImplementation(async () => new Response("<html>Hotel Wi-Fi</html>", { headers: { "Content-Type": "text/html" } }));
  await sync.syncNow();
  expect(sync.syncStatus.get()).toMatchObject({ state: "error", email: "test@example.invalid", error: expect.stringMatching(/Can't reach your account/) });
});
it("uploads with the server's time when this device's clock runs ahead", async () => {
  const { sync, store, notes, puts, fetch } = await setup();
  const server = fetch.getMockImplementation()!;
  const actual = Date.now() - 3 * 3_600_000;
  fetch.mockImplementation(async (url, init) => {
    const reply = await server(url, init);
    const body = await reply.json() as { entries?: { updatedAt: number }[] };
    body.entries?.forEach(entry => { entry.updatedAt = Math.min(entry.updatedAt, actual - 1000); });
    return Response.json(body, { status: reply.status, headers: { Date: new Date(actual).toUTCString() } });
  });
  await sync.chooseInitialData("keep");
  notes.set("clock is three hours fast"); await store.flushAll();
  await sync.syncNow();
  const sent = (puts.at(-1) as { entries: { key: string; updatedAt: number }[] }).entries.find(entry => entry.key === "notes")!;
  expect(sent.updatedAt).toBeLessThan(actual + 60_000);
  await sync.signOut();
});
it("names a value that is too large and still syncs the rest", async () => {
  const { sync, store, notes, tasks, account } = await setup();
  await sync.chooseInitialData("keep");
  notes.set("x".repeat(1_900_001)); tasks.set([row("small")]); await store.flushAll();
  await sync.syncNow();
  expect(sync.syncStatus.get()).toMatchObject({ state: "ok", warnings: { notes: expect.stringMatching(/^Notes are too large to sync/) } });
  expect(account.get("tasks")!.value).toEqual([row("small")]);
  expect(account.get("notes")!.value).toBe("local notes");
  await sync.signOut();
});
it("splits uploads only when they don't fit in one request", async () => {
  const { uploadBatches } = await import("./sync");
  expect(uploadBatches(["aa", "bb", "cc"], 100)).toEqual([["aa", "bb", "cc"]]);
  expect(uploadBatches(["a".repeat(60), "b".repeat(60), "c"], 100)).toEqual([["a".repeat(60)], ["b".repeat(60), "c"]]);
});

it("never uploads the empty stand-in for notes this device could not read", async () => {
  const { sync, notes, db, account } = await setup();
  await sync.chooseInitialData("keep");
  await db.dbSet("notes", { from: "the future" });
  const meta = await db.dbGet<Record<string, number>>("sync-meta");
  const stored = new Map(await db.dbGetMany(await db.dbKeys()));
  vi.resetModules();
  const nextDb = await import("./db");
  await nextDb.dbSetMany([...stored, ["sync-meta", { ...meta, notes: Date.now() + 500 }]]);
  const next = await import("./sync"), nextStore = await import("./store");
  await (await import("../state/settings")).calmFoundationReady;
  const { migrateNotes } = await import("../state/notesModel");
  const unread = nextStore.createStore("notes", "", migrateNotes); await unread.ready;
  expect(unread.get()).toBe("");
  await next.signIn("test@example.invalid", crypto.randomUUID());
  expect(account.get("notes")!.value).toBe("local notes");
  expect(unread.get()).toBe(notes.get());
  await next.signOut();
});

type Fetch = (url: string, init: RequestInit) => Promise<unknown>;
/** Loses the read back after an upload, or runs `after` just before it. */
const failConfirm = (fetch: { getMockImplementation(): unknown; mockImplementation(next: Fetch): unknown }, after?: () => void) => {
  const real = fetch.getMockImplementation() as Fetch; let armed = false;
  fetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (url === '/api/sync' && init.method === 'PUT') { const r = await real(url, init); armed = true; return r; }
    if (url === '/api/sync' && init.method === 'GET' && armed) { armed = false; if (after) { after(); return real(url, init); } throw new TypeError('lost'); }
    return real(url, init);
  });
};
for (const how of ["reply lost", "deleted before the read back"]) it(`a first task deleted elsewhere stays deleted (${how})`, async () => {
  const { sync, store, tasks, account, fetch } = await setup();
  account.clear();
  await sync.chooseInitialData("replace");
  tasks.set([row("a")]); await store.flushAll();
  failConfirm(fetch, how === "reply lost" ? undefined : () => elsewhere(account, "tasks", [], 50));
  await sync.syncNow();
  if (how === "reply lost") { expect(account.get("tasks")?.value).toEqual([row("a")]); elsewhere(account, "tasks", [], 50); }
  await new Promise(r => setTimeout(r, 80));
  await sync.syncNow(); await sync.syncNow();
  expect(tasks.get()).toEqual([]);
  expect(account.get("tasks")?.value).toEqual([]);
});

it("gives up after a few refusals without losing the edit or claiming it synced", async () => {
  const { sync, store, tasks, account, fetch } = await setup();
  tasks.set([row("a")]); await store.flushAll();
  await sync.chooseInitialData("keep");
  const server = fetch.getMockImplementation()!;
  let uploads = 0;
  fetch.mockImplementation(async (url, init) => {
    if (url !== "/api/sync" || init.method !== "PUT") return server(url, init);
    elsewhere(account, "tasks", [row("a"), row("phone" + ++uploads)]);
    return Response.json({ ok: true, saved: 0, refused: ["tasks"] });
  });
  tasks.set([row("a"), row("laptop")]); await store.flushAll();
  await sync.syncNow();
  expect(uploads).toBe(5);
  expect(sync.syncStatus.get()).toMatchObject({ state: "error", error: expect.stringContaining("Another device is syncing") });
  expect(tasks.get()).toContainEqual(row("laptop"));
  fetch.mockImplementation(server);
  await sync.syncNow();
  expect(sync.syncStatus.get().state).toBe("ok");
  expect(tasks.get()).toEqual(expect.arrayContaining([row("a"), row("laptop"), row("phone5")]));
  expect(account.get("tasks")!.value).toEqual(tasks.get());
  await sync.signOut();
});
