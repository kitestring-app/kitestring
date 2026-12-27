// kitestring:// links, so Shortcuts, Raycast, Alfred or a plain link can run the timer. Off until turned on in
// Settings > Connections. Any web page can offer such a link, so the list is short: no quitting, no settings,
// no erasing, and Hard mode still refuses. Commands take the same guarded path as the control socket.
const MAX_URL = 4096;
const MAX_QUEUE = 10;
const VIEWS = ['home', 'focus', 'ambient', 'tasks', 'sounds', 'notes', 'settings'];
const FIELDS = {
  start: ['minutes', 'kind', 'task', 'action', 'replace'], 'add-task': ['title'], open: ['view'],
  pause: [], resume: [], toggle: [], stop: [], skip: [],
};
const line = (value, max) => {
  const text = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  return text && text.length <= max ? text : null;
};
const flag = value => ['1', 'true', 'yes', ''].includes(value) ? true : ['0', 'false', 'no'].includes(value) ? false : null;

/** One link as { action, ...fields }, or null when any part of it is not understood. */
function parseLink(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'kitestring:' || url.username || url.password || url.port || url.hash) return null;
  // kitestring://start, kitestring:///start and kitestring:start all name the same action.
  const action = `${url.host}${url.pathname}`.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!Object.hasOwn(FIELDS, action)) return null;
  const link = { action };
  for (const [key, raw] of url.searchParams) {
    if (!FIELDS[action].includes(key) || Object.hasOwn(link, key === 'action' ? 'pin' : key)) return null;
    let read;
    if (key === 'minutes') read = /^\d{1,3}$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 600 ? Number(raw) : null;
    else if (key === 'kind') read = raw === 'focus' || raw === 'break' ? raw : null;
    else if (key === 'replace') read = flag(raw);
    else if (key === 'view') read = VIEWS.includes(raw) ? raw : null;
    else read = line(raw, key === 'action' ? 500 : 200);
    if (read === null) return null;
    link[key === 'action' ? 'pin' : key] = read;
  }
  return action === 'add-task' && !link.title ? null : link;
}

function createLinks({ enabled, request, session, open, tell, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), readyMs = 30_000 }) {
  const queue = [];
  let working = null;
  let ready = false;

  async function run(link) {
    // Show the window at once, but a page still loading cannot take a view yet.
    if (link.action === 'open') { open(); if (!link.view) return null; }
    for (let waited = 0; !session() && waited < readyMs; waited += 100) await wait(100);
    const now = session();
    if (!now) return 'Kitestring is not ready yet. Try the link again.';
    if (link.action === 'open') { open(link.view); return null; }
    const send = async command => {
      const result = await request(command);
      if (!result?.ok) throw new Error(result?.message || 'Kitestring could not do that right now.');
      return result;
    };
    if (link.action === 'add-task') { await send({ command: 'add-task', title: link.title }); return null; }
    if (link.action === 'toggle') { await send({ command: now.state === 'running' ? 'pause' : 'start' }); return null; }
    if (link.action !== 'start') { await send({ command: link.action }); return null; }

    const sized = link.minutes !== undefined || link.kind !== undefined || link.replace === true;
    // Refuse before touching the task or the pinned action of a block that is staying.
    if (now.hardLocked) return 'Hard mode: this block runs to the end.';
    if (now.state === 'running' && !link.replace) return 'A block is already running. Add replace=1 to the link to start over.';
    if (now.state === 'paused' && sized && !link.replace) return 'A block is paused. Add replace=1 to the link to start over.';
    const kind = link.kind ?? 'focus';
    let minutes = link.minutes;
    if (sized && minutes === undefined) {
      const { lengths } = await send({ command: 'lengths' });
      minutes = Math.min(600, Math.max(1, Math.round(kind === 'break' ? lengths.break : lengths.focus)));
    }
    if (link.task) {
      const at = async () => (await send({ command: 'list-tasks' })).tasks.findIndex(task => task.title.trim() === link.task);
      let index = await at();
      if (index < 0) { await send({ command: 'add-task', title: link.task }); index = await at(); }
      if (index >= 0) await send({ command: 'pick-task', task: String(index + 1) });
    }
    if (link.pin) await send({ command: 'set-action', action: link.pin });
    await send(sized ? { command: 'start', kind, minutes, replace: link.replace === true } : { command: 'start' });
    return null;
  }
  async function drain() {
    while (queue.length) {
      const value = queue.shift();
      if (!enabled()) { tell('Links are off. Turn them on in Settings, under Connections.'); continue; }
      const link = parseLink(value);
      if (!link) { tell('That Kitestring link has something in it the app does not understand.'); continue; }
      let problem;
      try { problem = await run(link); } catch (error) { problem = error.message; }
      if (problem) tell(problem);
    }
  }
  function start() {
    if (ready && !working && queue.length) {
      const current = working = drain().then(() => { if (working === current) working = null; return start(); });
    }
    return working ?? Promise.resolve();
  }
  return {
    /** A link can arrive before the app is up; it waits for ready(). */
    receive(value) { if (queue.length < MAX_QUEUE) queue.push(value); return start(); },
    ready() { ready = true; return start(); },
  };
}
module.exports = { VIEWS, parseLink, createLinks };
