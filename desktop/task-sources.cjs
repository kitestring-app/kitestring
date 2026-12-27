// Tasks from Todoist and Apple Reminders. Reading is all that happens there, except ticking off a task that was
// imported from it and is now done here.
const { runTool, explain: explainTool, cleanName, distinct } = require('./mac-apps.cjs');
const OSASCRIPT = '/usr/bin/osascript';
const API = 'https://api.todoist.com/api/v1/tasks';
const MAX_TASKS = 1000;
const TIMEOUT = 120_000; // macOS may be asking the person for permission, and Reminders is slow with long lists.

const validTodoistToken = value => typeof value === 'string' && /^[\w-]{20,200}$/.test(value);
const oneLine = value => typeof value === 'string' ? value.replace(/\p{Cc}+/gu, ' ').trim().slice(0, 200) : '';
const row = (id, title) => typeof id === 'string' && id.length > 0 && id.length <= 200 && oneLine(title) ? [{ id, title: oneLine(title) }] : [];

async function todoist(send, token, url, method = 'GET') {
  let response;
  try {
    response = await send(url, { method, redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${token}` } });
  } catch { throw new Error('Could not reach Todoist. Try again.'); }
  if (response.ok) return response;
  void response.body?.cancel?.().catch(() => {});
  throw Object.assign(new Error([401, 403].includes(response.status) ? 'Todoist did not accept the token. Copy it again.' :
    response.status === 429 ? 'Todoist asked Kitestring to slow down. Try again in a few minutes.' : `Todoist answered with error ${response.status}.`), { status: response.status });
}
async function todoistTasks(token, due, send = globalThis.fetch) {
  const found = [];
  let cursor = null;
  do {
    const url = new URL(due === 'today' ? `${API}/filter` : API);
    if (due === 'today') url.searchParams.set('query', 'today | overdue');
    url.searchParams.set('limit', '200');
    if (cursor) url.searchParams.set('cursor', cursor);
    let page;
    const response = await todoist(send, token, url.href);
    try { page = await response.json(); } catch { page = null; }
    if (!Array.isArray(page?.results)) throw new Error('Todoist sent something Kitestring could not read.');
    found.push(...page.results.flatMap(task => row(task?.id, task?.content)));
    cursor = typeof page.next_cursor === 'string' && page.next_cursor ? page.next_cursor : null;
  } while (cursor && found.length < MAX_TASKS);
  return found.slice(0, MAX_TASKS);
}

const LISTS = `function run() { return JSON.stringify(Application('Reminders').lists().map(l => l.name())); }`;
const OPEN_REMINDERS = `function run(argv) {
  const found = Application('Reminders').lists().filter(l => l.name() === argv[0]);
  if (found.length !== 1) return 'null';
  const open = found[0].reminders.whose({ completed: false }), ids = open.id(), names = open.name();
  return JSON.stringify(ids.map((id, i) => [id, names[i]]));
}`;
const COMPLETE = `function run(argv) { Application('Reminders').reminders.byId(argv[0]).completed = true; return 'ok'; }`;
const script = (source, ...args) => ['-l', 'JavaScript', '-e', source, ...args];

/** Actions for Settings and for sending a finished task back. Each answers { ok, message?, ... } and never throws. */
function createTaskSources({ settings, token, fetch: send, run = runTool }) {
  const reminders = (source, ...args) => run(OSASCRIPT, script(source, ...args), { timeout: TIMEOUT }).catch(error => {
    throw Object.assign(new Error(explainTool(error, 'Reminders')), { status: /-1728|-1719/.test(error.detail) ? 404 : undefined }); });
  const safely = action => async value => { try { return await action(value); } catch (error) { return { ok: false, message: error.message }; } };
  /** `state`: sent (done, or no longer there), off (not wanted), or absent (worth another try). */
  const done = (on, action) => async id => {
    if (!on()) return { ok: false, state: 'off' };
    try { await action(id); return { ok: true, state: 'sent' }; }
    catch (error) { return error.status === 404 ? { ok: true, state: 'sent' } : { ok: false, message: error.message }; }
  };
  return {
    check: safely(async value => {
      if (!validTodoistToken(value)) return { ok: false, message: 'Paste the API token from Todoist, under Settings, Integrations, Developer.' };
      await todoist(send ?? globalThis.fetch, value, `${API}?limit=1`);
      return { ok: true };
    }),
    actions: {
      'todoist-tasks': safely(async due => token() ? { ok: true, tasks: await todoistTasks(token(), due, send) } : { ok: false, message: 'Connect Todoist first.' }),
      'todoist-done': done(() => settings().todoistDone && !!token(), async id => {
        if (!/^[\w-]{1,64}$/.test(id)) throw Object.assign(new Error('unknown task'), { status: 404 });
        await todoist(send ?? globalThis.fetch, token(), `${API}/${id}/close`, 'POST');
      }),
      'reminders-lists': safely(async () => settings().reminders ? { ok: true, ...distinct(JSON.parse(await reminders(LISTS)), 'list') } : { ok: false, message: 'Turn on Reminders first.' }),
      'reminders-tasks': safely(async list => {
        if (!settings().reminders || !cleanName(list)) return { ok: false, message: 'Choose a list first.' };
        const rows = JSON.parse(await reminders(OPEN_REMINDERS, list));
        return rows ? { ok: true, tasks: rows.flatMap(([id, title]) => row(id, title)).slice(0, MAX_TASKS) } : { ok: false, message: `There is no longer exactly one list called “${list}”.` };
      }),
      'reminders-done': done(() => settings().remindersDone && settings().reminders, async id => {
        if (!/^x-apple-reminder:\/\/[\w-]{1,100}$/.test(id)) throw Object.assign(new Error('unknown reminder'), { status: 404 });
        await reminders(COMPLETE, id);
      }),
    },
  };
}
module.exports = { API, LISTS, OPEN_REMINDERS, COMPLETE, createTaskSources, todoistTasks };
