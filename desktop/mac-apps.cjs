// Apple's own Shortcuts and Calendar apps, through the tools macOS ships with. No native code of ours.
// Names and times always travel as arguments, never inside a script.
const { execFile } = require('node:child_process');
const SHORTCUTS = '/usr/bin/shortcuts', OSASCRIPT = '/usr/bin/osascript';

function runTool(file, args, { timeout = 30_000, exec = execFile } = {}) {
  return new Promise((resolve, reject) => {
    exec(file, args, { timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error('tool failed'), { detail: String(stderr || error.message), missing: error.code === 'ENOENT', timedOut: error.killed === true }));
      else resolve(stdout);
    });
  });
}
/** One plain sentence for the person. */
function explain(error, app) {
  if (error.missing) return `${app} is not available on this computer.`;
  if (/-1743|not authori[sz]ed/i.test(error.detail)) return `macOS is not letting Kitestring use ${app}. Allow it in System Settings, under Privacy & Security, Automation.`;
  if (error.timedOut) return `${app} did not answer in time.`;
  return `${app} could not do that.`;
}

const cleanName = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\p{Cc}]/u.test(value) && !value.startsWith('-');
const unique = names => [...new Set(names)].sort((a, b) => a.localeCompare(b));

async function listShortcuts(run = runTool) {
  return { items: unique((await run(SHORTCUTS, ['list'])).split('\n').map(name => name.trim()).filter(cleanName)) };
}

/**
 * Runs one shortcut when focus starts and another when it stops, and never leaves the first one hanging:
 * `marker` survives a crash, so the next launch can still run the second.
 */
function createFocusMode({ settings, marker, status, run = runTool, now = Date.now }) {
  let on = marker.get(), wanted = on, running = false, busy = Promise.resolve();
  async function settle() {
    running = true; // Goes false in the same step as the last look at `wanted`, so no change slips in between.
    while (wanted !== on) {
      const next = wanted, name = next ? settings().focusOn : settings().focusOff;
      if (next) marker.set(true); // Before it runs, in case the app dies in between.
      try {
        if (name) await run(SHORTCUTS, ['run', name], { timeout: 60_000 });
        on = next;
        marker.set(on);
        if (name) status({ ok: true, at: now(), message: `Ran “${name}”.` });
      } catch (error) {
        status({ ok: false, at: now(), message: `“${name}” did not run. ${explain(error, 'Shortcuts')}` });
        // It may have got as far as turning the Focus on, so the second shortcut still has to run.
        if (next && !error.missing) on = true;
        if (next) marker.set(on);
        if (wanted === next) wanted = on; // One try per change of the timer.
      }
    }
    running = false;
  }
  function want(value) {
    wanted = value;
    if (!running) busy = settle();
    return busy;
  }
  return {
    report(report) { return want(settings().focus && !!settings().focusOn && report.segment === 'focus' && report.state === 'running'); },
    /** True once nothing of ours is on. */
    stop: () => want(false).then(() => !on),
  };
}
/** Whether the first shortcut has run without the second yet. */
function createMarker({ file, fs = require('node:fs') }) {
  return {
    get: () => fs.existsSync(file),
    set(value) { try { if (value) fs.writeFileSync(file, '', { mode: 0o600 }); else fs.rmSync(file, { force: true }); } catch { /* Only a crash would need it. */ } },
  };
}

const LIST_CALENDARS = `function run() {
  return JSON.stringify(Application('Calendar').calendars().filter(c => c.writable()).map(c => c.name()));
}`;
const ADD_EVENTS = `function run(argv) {
  const input = JSON.parse(argv[0]), app = Application('Calendar');
  const found = app.calendars().filter(c => c.name() === input.calendar && c.writable()), calendar = found[0];
  if (found.length !== 1) return found.length ? 'ambiguous' : 'no-calendar';
  for (const e of input.events) calendar.events.push(app.Event({ summary: e.title, startDate: new Date(e.start), endDate: new Date(e.end) }));
  return 'ok';
}`;
/** Two with the same name cannot be told apart, so neither is offered: a wrong guess could land in a shared one. */
function distinct(names, what) {
  const all = names.filter(cleanName), twins = unique(all.filter((name, i) => all.indexOf(name) !== i));
  return { items: unique(all.filter(name => !twins.includes(name))), ...(twins.length ? { message: `More than one ${what} is called “${twins[0]}”. Rename one to use it here.` } : {}) };
}
const script = (source, input) => ['-l', 'JavaScript', '-e', source, ...(input === undefined ? [] : [JSON.stringify(input)])];
const ASKING = 120_000; // macOS may be asking the person for permission.

async function listCalendars(run = runTool) {
  return distinct(JSON.parse(await run(OSASCRIPT, script(LIST_CALENDARS), { timeout: ASKING })), 'calendar');
}
function createCalendar({ settings, status, run = runTool, now = Date.now }) {
  let queue = Promise.resolve();
  const added = new Map(); // Block id to the end of its last event. A stopwatch finished, undone and finished again adds only the rest.
  async function add(id, title, stretches) {
    if (!settings().calendar) return; // Switched off while this waited its turn.
    const calendar = settings().calendarName;
    if (!calendar) return status({ ok: false, message: 'Choose a calendar first.', at: now() });
    const from = added.get(id) ?? 0;
    const events = stretches.map(s => ({ title, start: Math.max(s.start, from), end: s.end })).filter(s => s.end - s.start >= 60_000);
    if (!events.length) return;
    let result;
    try {
      const answer = (await run(OSASCRIPT, script(ADD_EVENTS, { calendar, events }), { timeout: ASKING })).trim();
      result = answer === 'ok' ? { ok: true, message: `Added to “${calendar}”.` } : answer === 'ambiguous' ? { ok: false, message: `More than one calendar is called “${calendar}”. Rename one, or choose another.` } : { ok: false, message: `There is no calendar called “${calendar}” any more. Choose another.` };
    } catch (error) { result = { ok: false, message: explain(error, 'Calendar') }; }
    if (result.ok) {
      added.set(id, events.at(-1).end);
      if (added.size > 50) added.delete(added.keys().next().value);
    }
    status({ ...result, at: now() });
  }
  return {
    events(events) {
      if (!settings().calendar) return;
      for (const event of events) {
        if (event.type !== 'finished' || event.segment !== 'focus') continue;
        const title = settings().calendarNames && event.tasks.length ? `Focus: ${event.tasks.join(', ')}` : 'Focus';
        queue = queue.then(() => add(event.segId, title, event.stretches));
      }
    },
  };
}
module.exports = { runTool, explain, cleanName, distinct, listShortcuts, listCalendars, createFocusMode, createMarker, createCalendar, LIST_CALENDARS, ADD_EVENTS };
