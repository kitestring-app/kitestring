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
  return unique((await run(SHORTCUTS, ['list'])).split('\n').map(name => name.trim()).filter(cleanName));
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
        if (next) marker.set(on);
        if (wanted === next) wanted = on; // The next change of the timer tries again.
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
    stop: () => want(false),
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
  const calendar = app.calendars().find(c => c.name() === input.calendar && c.writable());
  if (!calendar) return 'no-calendar';
  for (const e of input.events) calendar.events.push(app.Event({ summary: e.title, startDate: new Date(e.start), endDate: new Date(e.end) }));
  return 'ok';
}`;
const script = (source, input) => ['-l', 'JavaScript', '-e', source, ...(input === undefined ? [] : [JSON.stringify(input)])];
const ASKING = 120_000; // macOS may be asking the person for permission.

async function listCalendars(run = runTool) {
  return unique(JSON.parse(await run(OSASCRIPT, script(LIST_CALENDARS), { timeout: ASKING })).filter(cleanName));
}
function createCalendar({ settings, status, run = runTool, now = Date.now }) {
  let queue = Promise.resolve();
  async function add(events) {
    const calendar = settings().calendarName;
    if (!calendar) return { ok: false, message: 'Choose a calendar first.' };
    let result;
    try {
      const answer = (await run(OSASCRIPT, script(ADD_EVENTS, { calendar, events }), { timeout: ASKING })).trim();
      result = answer === 'ok' ? { ok: true, message: `Added to “${calendar}”.` } : { ok: false, message: `There is no calendar called “${calendar}” any more. Choose another.` };
    } catch (error) { result = { ok: false, message: explain(error, 'Calendar') }; }
    status({ ...result, at: now() });
    return result;
  }
  const inTurn = events => queue = queue.then(() => add(events));
  return {
    events(events) {
      if (!settings().calendar) return;
      for (const event of events) {
        if (event.type !== 'finished' || event.segment !== 'focus') continue;
        const title = settings().calendarNames && event.tasks.length ? `Focus: ${event.tasks.join(', ')}` : 'Focus';
        const rows = event.stretches.filter(s => s.end - s.start >= 60_000).map(s => ({ title, ...s }));
        if (rows.length) void inTurn(rows);
      }
    },
  };
}
module.exports = { runTool, explain, cleanName, listShortcuts, listCalendars, createFocusMode, createMarker, createCalendar, LIST_CALENDARS, ADD_EVENTS };
