// Two copies of the real app code syncing through the real Worker and its SQL, with uploads held so they overlap.
import { IDBFactory } from 'fake-indexeddb';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker, { type D1Result, type D1Stmt, type Env } from './index';
import { hashPassword } from './password.mjs';

const email = 'test@example.invalid';
let db: DatabaseSync, env: Env, secret: string, cookie: string;
/** While set, each upload waits here before it reaches the Worker. */
let held: (() => void)[] | undefined;

function statement(sql: string, args: unknown[] = []): D1Stmt {
  return {
    bind: (...next) => statement(sql, next),
    all: async <T>() => ({ results: db.prepare(sql).all(...args as never[]) as T[] }),
    run: async () => db.prepare(sql).run(...args as never[]),
  };
}
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  for (const file of readdirSync('deploy/migrations').filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync('deploy/migrations/' + file, 'utf8'));
  env = { ALLOWED_EMAILS: email, TEAM_DOMAIN: '', POLICY_AUD: '', ASSETS: { fetch: async () => new Response('') },
    DB: { prepare: statement, batch: async stmts => {
      db.exec('BEGIN');
      const rows: D1Result<unknown>[] = [];
      for (const stmt of stmts) rows.push(await stmt.all());
      db.exec('COMMIT');
      return rows;
    } } };
  secret = crypto.randomUUID();
  const hash = await hashPassword(secret);
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run(email, hash.pw_hash, hash.salt, hash.iterations, Date.now());
  held = undefined; cookie = '';
  vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout'] });
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('location', { protocol: 'https:', hostname: 'kitestring.custom-pomodoro.workers.dev' });
  vi.stubGlobal('document', { addEventListener: () => undefined, visibilityState: 'visible' });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method === 'PUT' && held) await new Promise<void>(go => held!.push(go));
    const response = await worker.fetch(new Request('https://example.invalid' + path, {
      method: init.method, body: init.body, headers: { ...init.headers as Record<string, string>, Cookie: cookie } }), env);
    cookie = response.headers.get('Set-Cookie')?.split(';')[0] ?? cookie;
    return response;
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); db.close(); });

/** One device: its own modules, storage and sync state. */
async function device() {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  const local = await import('../src/lib/db');
  await local.dbSet('settings', {});
  const sync = await import('../src/lib/sync'), store = await import('../src/lib/store');
  await (await import('../src/state/settings')).calmFoundationReady;
  const tasks = store.createStore<{ id: string }[]>('tasks', []), notes = store.createStore('notes', '');
  await Promise.all([tasks.ready, notes.ready]);
  await sync.startSync();
  await sync.signIn(email, secret);
  if (sync.syncStatus.get().state === 'choice') await sync.chooseInitialData('replace');
  return {
    sync, tasks, notes,
    ids: () => tasks.get().map(t => t.id).sort(),
    add: async (id: string) => { tasks.set([...tasks.get(), { id, title: id, done: false, createdAt: 1 } as { id: string }]); await store.flushAll(); },
    remove: async (id: string) => { tasks.set(tasks.get().filter(t => t.id !== id)); await store.flushAll(); },
    write: async (text: string) => { notes.set(text); await store.flushAll(); },
  };
}
type Device = Awaited<ReturnType<typeof device>>;
const later = () => { const from = Date.now(); while (Date.now() < from + 3); };
/** Both read the same account copy. The first uploads and reads back before the second upload arrives. */
async function together(first: Device, second: Device) {
  held = [];
  const a = first.sync.syncNow();
  await vi.waitFor(() => expect(held).toHaveLength(1));
  const b = second.sync.syncNow();
  await vi.waitFor(() => expect(held).toHaveLength(2));
  const [releaseFirst, releaseSecond] = held;
  held = undefined;
  releaseFirst(); await a;
  releaseSecond(); await b;
}
const stored = (key: string) => JSON.parse(String(db.prepare('SELECT value FROM kv WHERE key = ?').get(key)?.value));

for (const start of ['an empty account', 'a shared list']) it(`keeps tasks and notes added on two devices that upload at the same moment to ${start}`, async () => {
  const phone = await device(), laptop = await device();
  const shared = start === 'a shared list' ? ['shared'] : [];
  if (shared.length) { await phone.add('shared'); await phone.write('shared'); await phone.sync.syncNow(); await laptop.sync.syncNow(); expect(laptop.ids()).toEqual(shared); }
  await phone.add('phone'); await phone.write([...shared, 'phone'].join('\n')); later();
  await laptop.add('laptop'); await laptop.write([...shared, 'laptop'].join('\n'));
  await together(phone, laptop);
  // Neither device has to wait for its next sync before the account holds everything.
  const all = ['laptop', 'phone', ...shared];
  expect(stored('tasks').map((t: { id: string }) => t.id).sort()).toEqual(all);
  await phone.sync.syncNow(); await laptop.sync.syncNow();
  for (const each of [phone, laptop]) {
    expect(each.ids()).toEqual(all);
    expect(each.notes.get().split('\n').sort()).toEqual(all);
    expect(each.sync.syncStatus.get()).toMatchObject({ state: 'ok' });
  }
});

it('keeps a deletion when the other device adds a task at the same moment', async () => {
  const phone = await device(), laptop = await device();
  await phone.add('old'); await phone.sync.syncNow(); await laptop.sync.syncNow();
  await phone.remove('old'); later(); await laptop.add('new');
  await together(phone, laptop);
  await phone.sync.syncNow(); await laptop.sync.syncNow();
  expect([phone.ids(), laptop.ids(), stored('tasks').map((t: { id: string }) => t.id)]).toEqual([['new'], ['new'], ['new']]);
});
