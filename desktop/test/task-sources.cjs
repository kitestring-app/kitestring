const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { API, SYNC, LISTS, OPEN_REMINDERS, COMPLETE, createTaskSources } = require('../task-sources.cjs');

const TOKEN = 'a1'.repeat(20);
function fixture({ replies = [], token = TOKEN, choices = {}, tool } = {}) {
  const f = { calls: [], ran: [], choices: { todoistDone: true, remindersDone: true, reminders: true, ...choices } };
  f.it = createTaskSources({ settings: () => f.choices, token: () => token,
    fetch: async (url, init) => { assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`); f.calls.push(`${init.method} ${url}`); if (init.body) f.sent = JSON.parse(init.body.get('commands')); const r = replies.shift(); if (r === 'down') throw new Error('down'); return typeof r === 'number' ? new Response(null, { status: r }) : Response.json(r); },
    run: async (file, args) => { f.ran.push(args.slice(4)); const r = tool?.(args); if (r instanceof Error) throw r; return r ?? 'ok'; } });
  f.act = (name, value = '') => f.it.actions[name](value);
  return f;
}

test('reads every page of open Todoist tasks and keeps only an id and a one-line title', async () => {
  const f = fixture({ replies: [{ results: [{ id: '1', content: 'Essay\nplan', priority: 4 }, { id: '', content: 'x' }, { id: '3', content: ' ' }], next_cursor: 'n&1' }, { results: [{ id: '2', content: 'Call' }], next_cursor: null }] });
  assert.deepEqual(await f.act('todoist-tasks', 'today'), { ok: true, tasks: [{ id: '1', title: 'Essay plan' }, { id: '2', title: 'Call' }] });
  assert.deepEqual(f.calls, [`GET ${API}/filter?query=today+%7C+overdue&limit=200`, `GET ${API}/filter?query=today+%7C+overdue&limit=200&cursor=n%261`]);
  const g = fixture({ replies: [{ results: [], next_cursor: null }, 401, 'down', { nope: 1 }] });
  assert.deepEqual(await g.act('todoist-tasks', 'all'), { ok: true, tasks: [] });
  assert.equal(g.calls[0], `GET ${API}?limit=200`);
  for (const message of [/did not accept/, /Could not reach/, /could not read/]) assert.match((await g.act('todoist-tasks', 'all')).message, message);
});

test('closes a finished task once, and knows when to stop trying', async () => {
  const KEY = '0b8f1c1e-6f0e-4b0a-9d3e-2f6a1c5d7e90', status = result => ({ sync_status: { [KEY]: result } });
  const f = fixture({ replies: [status('ok'), status({ error_tag: 'ITEM_NOT_FOUND', http_code: 404 }), 503, status({ http_code: 500 }), {}] });
  assert.deepEqual(await f.act('todoist-done', `${KEY} 6X7`), { ok: true, state: 'sent' });
  assert.equal(f.calls[0], `POST ${SYNC}`);
  assert.deepEqual(f.sent, [{ type: 'item_close', uuid: KEY, args: { id: '6X7' } }]);
  assert.equal((await f.act('todoist-done', `${KEY} gone`)).state, 'sent');
  for (let i = 0; i < 3; i++) assert.equal((await f.act('todoist-done', `${KEY} later`)).state, undefined);
  assert.equal((await f.act('todoist-done', `${KEY} ../projects/1`)).state, 'sent');
  assert.equal(f.calls.length, 5, 'an odd id never reaches Todoist');
  f.choices.todoistDone = false;
  assert.equal((await f.act('todoist-done', `${KEY} 6X7`)).state, 'off');
  assert.equal((await f.act('reminders-done', 'x-apple-reminder://A-1')).state, 'sent', 'each app has its own switch');
  f.choices.remindersDone = false;
  assert.equal((await f.act('reminders-done', 'x-apple-reminder://A-1')).state, 'off');
  assert.equal((await fixture({ token: null }).act('todoist-done', `${KEY} 6X7`)).state, 'off');
});

test('checks a token before it is kept', async () => {
  assert.equal((await fixture({ replies: [{ results: [] }] }).it.check(TOKEN)).ok, true);
  assert.equal((await fixture({ replies: [401] }).it.check(TOKEN)).ok, false);
  const f = fixture();
  assert.equal((await f.it.check('no spaces allowed here at all')).ok, false);
  assert.deepEqual(f.calls, []);
});

test('Reminders is only opened once it is on, and names go as arguments', async () => {
  const f = fixture({ choices: { reminders: false } });
  for (const [name, value] of [['reminders-lists', ''], ['reminders-tasks', 'Work'], ['reminders-done', 'x-apple-reminder://A-1']]) assert.equal((await f.act(name, value)).ok, false);
  assert.deepEqual(f.ran, []);
  const g = fixture({ tool: args => args[4] === 'Gone' ? 'null' : args[3] === LISTS ? '["Work","Home","Work"]' : '[["x-apple-reminder://A","Milk"]]' });
  const lists = await g.act('reminders-lists');
  assert.deepEqual(lists.items, ['Home']);
  assert.match(lists.message, /More than one list is called “Work”/);
  assert.deepEqual((await g.act('reminders-tasks', 'Work "x"')).tasks, [{ id: 'x-apple-reminder://A', title: 'Milk' }]);
  assert.deepEqual(g.ran.at(-1), ['Work "x"']);
  assert.match((await g.act('reminders-tasks', 'Gone')).message, /no longer exactly one list/);
  assert.equal((await g.act('reminders-done', 'x-apple-reminder://A-1')).state, 'sent');
  assert.equal((await fixture({ tool: () => Object.assign(new Error(), { detail: 'Can’t get object. (-1728)' }) }).act('reminders-done', 'x-apple-reminder://A-1')).state, 'sent');
  const h = fixture({ tool: () => Object.assign(new Error(), { detail: '(-1743)' }) });
  assert.match((await h.act('reminders-lists')).message, /Automation/);
});

test('the Reminders scripts do what they say, against a stand-in for the app', () => {
  const rows = [{ id: 'a', name: 'Milk', completed: false }, { id: 'b', name: 'Old', completed: true }];
  const list = { name: () => 'Home', reminders: { whose: ({ completed }) => { const hit = rows.filter(r => r.completed === completed); return { id: () => hit.map(r => r.id), name: () => hit.map(r => r.name) }; } } };
  const Application = name => { assert.equal(name, 'Reminders'); return { lists: () => [list], reminders: { byId: id => rows.find(r => r.id === id) } }; };
  const run = source => vm.runInNewContext(`(${source})`, { Application });
  assert.equal(run(LISTS)(), '["Home"]');
  assert.equal(run(OPEN_REMINDERS)(['Home']), '[["a","Milk"]]');
  assert.equal(run(OPEN_REMINDERS)(['Nope']), 'null');
  run(COMPLETE)(['a']);
  assert.equal(rows[0].completed, true);
});
