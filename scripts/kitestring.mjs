#!/usr/bin/env node
// Kitestring command line: a thin client over what the app already exposes. Node built-ins only.
//   - the companion's local API (scripts/companion.mjs): GET /api/health, POST and DELETE /api/alarm,
//     DELETE /api/speech, POST /api/test
//   - the Mac app's alarm state file (pending-alarm.json in its profile), read only
//   - the Mac app's control socket (desktop/control.cjs) for Mac-only commands
// Timer commands require a live renderer on the companion or desktop loopback API.
// Never prompts and never reads stdin. Exit codes: 0 ok, 1 Kitestring answered with an error,
// 2 usage error, 3 Kitestring is not reachable.
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import control from '../desktop/control.cjs';
import alertFiles from '../desktop/alert-files.cjs';
const { validAlertSound, validAlertText } = alertFiles;

const DEFAULT_URL = 'http://127.0.0.1:4747';
const DEFAULT_STATE_FILE = join(homedir(), 'Library/Application Support/Kitestring/pending-alarm.json');
// The app keeps using a profile folder from before it was renamed (desktop/identity.cjs).
const PROFILES = ['Custom Pomodoro', 'custom-pomodoro-desktop', 'Kitestring'];
const VERSION = 1; // Companion API version this client understands.
const LIMIT = 16384; // Largest answer or state file accepted, in bytes.
const HOUR = 3600_000;
const KINDS = ['focus-done', 'break-over'];
const SOURCES = ['auto', 'desktop', 'companion'];
const DEFAULT_VOLUME = 0.85; // The app's own default alert volume (src/state/settings.ts).

const ROOT_HELP = `Usage: kitestring [--json] <command> [options]

Control the live timer or manage alarms on this Mac. Never reads stdin.

Commands:
  timer         status | start | pause | resume | skip | stop | reset | watch
                (live app)
  open          Start the Mac app in the background and wait for it
  quit          Ask the Mac app to save and quit
  lengths       Show or set saved focus and break lengths and rounds (Mac app)
  settings      list | get | set timer preferences (Mac app)
  stats today   Show recorded focus minutes and completed blocks (Mac app)
  task list     Show open tasks, with * beside the current one (Mac app)
  task pick     Choose an open task by number or name (Mac app)
  task add      Add a task (Mac app)
  task done     Complete the current task, or the one you name (Mac app)
  kindle        status | on | off: sync with Quillperch (Mac app)
  status        Show whether an end-of-session alarm is armed and when it ends
  alarm set     Arm the companion's native alarm (replaces a pending one)
  alarm clear   Cancel the companion's pending alarm and stop its sound
  alarm test    Ring the companion's alert now
  speech stop   Stop the companion's spoken announcement

Options:
  --json        Print one JSON object on stdout, for errors as well
  -h, --help    Show help; works after any command

Environment:
  KITESTRING_URL         Companion address (default ${DEFAULT_URL}).
                         Must be http on localhost or 127.0.0.1 with a port.
  KITESTRING_STATE_FILE  Mac app alarm file (default
                         ~/Library/Application Support/Kitestring/pending-alarm.json)
  KITESTRING_CONTROL_SOCKET
                         Mac app control socket (default: control.sock in the
                         app's folder in ~/Library/Application Support)

Exit codes:
  0  success
  1  Kitestring answered with an error
  2  usage error
  3  Kitestring is not reachable

Run 'kitestring timer --help' for app selection and timer behavior.
`;

const ALARM_OPTIONS = `  --kind <kind>     focus-done or break-over (default focus-done)
  --volume <0..1>   Alert volume; 0 is silent (default ${DEFAULT_VOLUME})
  --sound <name>    signature, bell, chime, digital, wood or none (default signature)`;
const TEXT_OPTION = `  --text <line>     Replace the notification body and spoken line: one line,
                    at most 140 characters, no leading dash`;
const COMMON_OPTIONS = `  --json            Print one JSON object on stdout
  -h, --help        Show this help`;

const TIMER_HELP = `Usage: kitestring timer <status|start|pause|resume|skip|stop> [--source auto|desktop|companion] [--json]
       kitestring timer start --for <length> [--break] [--replace] [--json]
       kitestring timer <reset|watch> [--json]

  status    Read live state, segment, seconds elapsed and remaining, and hard lock
  start     Start the selected segment or continue it if paused
  pause     Pause a running segment
  resume    Continue a paused segment
  skip      Advance to the next segment using the app's Skip control
  stop      End the segment and return to idle focus
  reset     Restart the segment; time already worked still counts
  watch     Print the timer now and after every change, until interrupted

  --for <length>    Start one block of this length, from 1m to 10h, such as 25m or
                    1h30m. Saved lengths stay put
  --break           With --for: a break instead of focus
  --replace         With --for: reset a block in progress first

--for, reset and watch need the Mac app.

Auto targets the running Mac app (127.0.0.1:4748), otherwise the companion
with one open local dashboard. No fallback or retry after a refusal.
Hard mode applies. Stopwatch remaining time is null. For alarms use 'status'.
`;
const GROUPS = {
  timer: TIMER_HELP,
  alarm: `Usage: kitestring alarm <set|clear|test> [options]

The companion's native end-of-session alarm: a notification and a sound that
still fire when the browser is closed. It is separate from the Mac app's alarm.

Commands:
  set     Arm the alarm for a time within 24 hours (replaces a pending one)
  clear   Cancel the pending alarm and stop its sound
  test    Ring the alert now

Run 'kitestring alarm <command> --help' for the options of one command.
`,
  lengths: `Usage: kitestring lengths [--json]
       kitestring lengths set [--focus 25m] [--break 5m] [--long-break 15m] [--rounds 4] [--json]

Give at least one option to set. Durations are 1 to 600 whole minutes (25, 25m, 1h30m).
Rounds are 1 to 12 focus blocks per long break. A started block keeps its length.
`,
  settings: `Usage: kitestring settings list [--json]
       kitestring settings get <name> [--json]
       kitestring settings set <name> <value> [--json]

  autoRun          off | cycle | always (starts both focus blocks and breaks)
  countdownRepeat  on | off
  hardMode         on | off (cannot turn off during a locked block)
  display          remaining | elapsed | hidden
  ticking          off | breaks | focus | both
  tickStyle        soft | wood | digital
  tickVolume       0 to 1
  alertVolume      0 to 1

Hyphenated names such as auto-run and hard-mode also work.
`,
  stats: `Usage: kitestring stats today [--json]

Show recorded focus minutes (including partial blocks) and focus blocks finished today.
`,
  task: `Usage: kitestring task list [--json]
       kitestring task pick <number or name> [--json]
       kitestring task add --title <text> [--json]
       kitestring task done [--task <title or id>] [--json]

Works on the task list in the running Mac app.

Commands:
  list    Show open tasks and subtasks in order, with * beside the current one
  pick    Choose by list number (starting at 1) or exact title, quoted if it has spaces
  add     Add a task at the end of the list, at most 200 characters
  done    Complete the current task, or the open task with that exact title or id
`,
  kindle: `Usage: kitestring kindle <status|on|off> [--json]

Keeps this timer and the Quillperch desk, with its Kindle, in step.
Needs the running Mac app. The same switch is in Settings > Focus Timer.

  status    Show whether sync is on and whether Quillperch is open
  on        Turn sync on
  off       Turn sync off
`,
  speech: `Usage: kitestring speech stop [--json]

Commands:
  stop    Stop the companion's spoken announcement; a pending alarm stays armed
`,
};

const COMMANDS = {
  open: { options: [], help: 'Usage: kitestring open [--json]\nStart the Mac app in the background and wait for the dashboard.\n', run: openApp },
  quit: { options: [], help: 'Usage: kitestring quit [--json]\nAsk the Mac app to save time worked and quit.\n', run: quitApp },
  lengths: { options: [], help: GROUPS.lengths, run: ctx => lengths(ctx, false) },
  'lengths set': { options: ['focus', 'break', 'long-break', 'rounds'], help: GROUPS.lengths, run: ctx => lengths(ctx, true) },
  'settings list': { options: [], help: GROUPS.settings, run: timerSettings },
  'settings get': { options: [], args: 1, help: GROUPS.settings, run: timerSettings },
  'settings set': { options: [], args: 2, help: GROUPS.settings, run: timerSettings },
  'stats today': { options: [], help: GROUPS.stats, run: statsToday },
  'task list': { options: [], help: GROUPS.task, run: taskList },
  'task pick': { options: [], args: 1, help: GROUPS.task, run: taskPick },
  'timer reset': { options: [], help: TIMER_HELP, run: async ctx => timerView((await ask(ctx, { command: 'reset' })).session) },
  'timer watch': { options: [], help: TIMER_HELP, run: ctx => ask(ctx, { command: 'watch' }, session => ctx.emit(timerView(session))) },
  'task add': { options: ['title'], help: GROUPS.task, run: taskAdd },
  'task done': { options: ['task'], help: GROUPS.task, run: taskDone },
  ...Object.fromEntries(['status', 'on', 'off'].map(action => [
    `kindle ${action}`, { options: [], help: GROUPS.kindle, run: ctx => kindle(ctx, action) },
  ])),
  ...Object.fromEntries(['status','start','pause','resume','skip','stop'].map(action => [
    `timer ${action}`, { options: action === 'start' ? ['source', 'for', 'break', 'replace'] : ['source'], help: TIMER_HELP, run: ctx => liveTimer(ctx, action) },
  ])),
  status: {
    options: ['source'], run: status,
    help: `Usage: kitestring status [--source auto|desktop|companion] [--json]

Reports the armed end-of-session alarm. Read only.

  running   An alarm is armed; kind is focus or break, remaining is in seconds
  idle      No alarm is armed. Stopped, paused and quiet (Calm) sessions all
            look like this: neither source tells them apart

Options:
  --source <name>   auto (default): the Mac app when it is running, otherwise
                    the companion. desktop: only the Mac app's state file.
                    companion: only the companion's /api/health
${COMMON_OPTIONS}

Exits 3 when the chosen source is not running or its state cannot be trusted.
`,
  },
  'alarm set': {
    options: ['in', 'at', 'kind', 'volume', 'sound', 'speak', 'text'], run: alarmSet,
    help: `Usage: kitestring alarm set (--in <duration> | --at <time>) [options]

Arms the companion's native alarm. It replaces any pending companion alarm,
including one the web app armed for a running session, and it does not start or
change the Kitestring timer.

Options:
  --in <duration>   Time from now, such as 25m, 90s or 1h30m
  --at <time>       ISO 8601 time (2027-01-15T08:00:00Z; local time when no
                    zone is given) or epoch milliseconds
${ALARM_OPTIONS}
  --speak           Speak the reminder after the sound
${TEXT_OPTION}
${COMMON_OPTIONS}

The time must be in the future and less than 24 hours ahead.
`,
  },
  'alarm clear': {
    options: [], run: alarmClear,
    help: `Usage: kitestring alarm clear [--json]

Cancels the companion's pending alarm and stops its sound and speech. A web
session that armed it will end without the native alert.
`,
  },
  'alarm test': {
    options: ['kind', 'volume', 'sound', 'text'], run: alarmTest,
    help: `Usage: kitestring alarm test [options]

Rings the companion's alert now: a notification and the chosen sound, no speech.
A pending alarm stays armed.

Options:
${ALARM_OPTIONS}
${TEXT_OPTION}
${COMMON_OPTIONS}
`,
  },
  'speech stop': {
    options: [], run: speechStop,
    help: GROUPS.speech,
  },
};

const OPTIONS = {
  help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' },
  source: { type: 'string' }, in: { type: 'string' }, at: { type: 'string' }, kind: { type: 'string' },
  for: { type: 'string' }, break: { type: 'boolean' }, replace: { type: 'boolean' }, title: { type: 'string' }, task: { type: 'string' },
  volume: { type: 'string' }, sound: { type: 'string' }, speak: { type: 'boolean' }, text: { type: 'string' },
};

class CliError extends Error {
  constructor(code, exit, message, extra = {}) { super(message); this.code = code; this.exit = exit; this.extra = extra; }
}
const usage = (message, hint = 'kitestring --help') => new CliError('usage', 2, message, { hint });
const appError = (message, status) => new CliError('app', 1, message, status === undefined ? {} : { status });
const unreachable = message => new CliError('unreachable', 3, message);

// ---------- companion ----------
function companionBase(env) {
  const value = env.KITESTRING_URL || DEFAULT_URL;
  let url = null;
  try { url = new URL(value); } catch { /* reported below */ }
  // The companion listens on loopback only and rejects any other Host, so nothing else can be one.
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !url.port ||
      url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw usage('KITESTRING_URL must look like http://127.0.0.1:4747 (http, localhost or 127.0.0.1, with a port)');
  }
  return url;
}

/** One direct loopback request: no proxy, no redirects, no cookies, bounded time and size. */
function call(ctx, method, pathname, body) {
  const { base, timeoutMs } = ctx;
  const service = pathname === '/api/timer' ? 'timer service' : 'companion';
  const where = `http://${base.host}`;
  const payload = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({
      host: base.hostname, port: base.port, method, path: pathname, agent: false,
      headers: {
        Accept: 'application/json',
        // The companion requires this header on every request that changes something.
        ...(method === 'GET' ? {} : { 'X-Custom-Pomodoro': '1' }),
        ...(payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
      },
    });
    const timer = setTimeout(() => req.destroy(unreachable(`the ${service} at ${where} timed out after ${timeoutMs} ms`)), timeoutMs);
    const fail = error => {
      clearTimeout(timer);
      reject(error instanceof CliError ? error : unreachable(`no ${service} answers at ${where} (${error.code ?? error.message})`));
    };
    req.on('error', fail);
    req.on('response', res => {
      const chunks = [];
      let size = 0;
      res.on('error', fail);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > LIMIT) req.destroy(unreachable(`the answer from ${where} is too large to be the companion`));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(timer);
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* reported below */ }
        if (!/^application\/json\b/.test(res.headers['content-type'] ?? '') || !data || typeof data !== 'object' || typeof data.ok !== 'boolean') {
          return reject(unreachable(`${where} answered, but not as the Kitestring companion`));
        }
        if (res.statusCode < 200 || res.statusCode > 299 || data.ok !== true) {
          if (pathname === '/api/timer') {
            if (res.statusCode === 503) return reject(unreachable('no timer owner available; open one local dashboard or the updated Mac app'));
            const reason = data.reason === 'hard-mode' ? 'hard-mode' : 'request refused';
            return reject(appError(`timer: ${reason} (HTTP ${res.statusCode})`, res.statusCode));
          }
          return reject(appError(`the companion refused the request (HTTP ${res.statusCode})`, res.statusCode));
        }
        resolve(data);
      });
    });
    req.end(payload ?? undefined);
  });
}

// ---------- status ----------
/** Start time (ms) of this user's running Mac app from `ps -o lstart=,comm=` rows, or null. */
export function desktopStart(rows) {
  for (const row of String(rows).split('\n')) {
    // comm has no arguments; the suffix leaves out helper processes and other apps.
    if (!row.trimEnd().endsWith('/Kitestring.app/Contents/MacOS/Kitestring')) continue;
    const started = Date.parse(row.slice(0, 24));
    if (Number.isFinite(started)) return started;
  }
  return null;
}

function desktopStartedAt() {
  if (process.platform !== 'darwin') return null;
  return desktopStart(execFileSync('/bin/ps', ['-ww', '-U', String(process.getuid()), '-o', 'lstart=,comm='],
    { env: { LC_ALL: 'C' }, timeout: 1000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
}

/** Never infers a finished session from an elapsed alarm: anything but null or a future alarm is rejected. */
function reading(alarm, now, hours, bad) {
  if (alarm === null) return { status: 'idle' };
  if (typeof alarm !== 'object' || typeof alarm.at !== 'number' || !KINDS.includes(alarm.kind)) throw bad;
  const left = alarm.at - now;
  if (!(left > 0 && left <= hours * HOUR)) throw bad;
  return { status: 'running', kind: alarm.kind === 'focus-done' ? 'focus' : 'break', remaining: Math.ceil(left / 1000), endsAt: new Date(alarm.at).toISOString() };
}

const untrusted = () => unreachable('the Mac app is running, but its alarm state file cannot be trusted');

function desktopAlarm(file, started) {
  const bad = untrusted();
  let fd = null;
  try {
    fd = openSync(file, 'r');
    const info = fstatSync(fd);
    // The Mac app rewrites the file on launch and never restores an older alarm.
    if (info.mtimeMs < started || info.size > LIMIT) throw bad;
    return JSON.parse(readFileSync(fd, 'utf8'));
  } catch { throw bad; } finally { if (fd !== null) closeSync(fd); }
}

async function status(ctx) {
  const source = ctx.values.source ?? 'auto';
  if (!SOURCES.includes(source)) throw usage(`--source must be one of ${SOURCES.join(', ')}`, 'kitestring status --help');
  let started = null;
  if (source !== 'companion') {
    try { started = ctx.desktopStartedAt(); } catch { throw unreachable('could not check whether the Mac app is running'); }
    if (started === null && source === 'desktop') throw unreachable('the Kitestring Mac app is not running');
  }
  let result;
  if (started !== null) {
    const alarm = desktopAlarm(ctx.env.KITESTRING_STATE_FILE || DEFAULT_STATE_FILE, started);
    result = { ...reading(alarm, ctx.now(), 48, untrusted()), source: 'desktop' };
  } else {
    const health = await call(ctx, 'GET', '/api/health').catch(error => {
      // In auto mode, say that both sides were tried.
      if (source === 'auto' && error.code === 'unreachable') throw unreachable(`the Mac app is not running and ${error.message}`);
      throw error;
    });
    if (health.version !== VERSION || !('alarm' in health)) throw appError(`the companion speaks API version ${JSON.stringify(health.version)}; this client needs ${VERSION}`);
    result = { ...reading(health.alarm, ctx.now(), 24, appError('the companion reported an alarm this client cannot read')), source: 'companion' };
  }
  const text = result.status === 'idle'
    ? `idle: no end-of-session alarm is armed (source: ${result.source})`
    : `running: ${result.kind}, ${clock(result.remaining)} left, ends ${result.endsAt} (source: ${result.source})`;
  return { json: result, text };
}

async function liveTimer(ctx, action) {
  let source = ctx.values.source ?? 'auto';
  if (!SOURCES.includes(source)) throw usage('invalid timer source', 'kitestring timer --help');
  const { for: length, break: rest, replace } = ctx.values;
  if (length !== undefined) {
    if (source === 'companion') throw usage('--for needs the Mac app', 'kitestring timer --help');
    const { session } = await ask(ctx, { command: 'start', kind: rest ? 'break' : 'focus', minutes: minutesOf(length), ...(replace ? { replace } : {}) });
    return timerView(session);
  }
  if (rest || replace) throw usage('--break and --replace need --for', 'kitestring timer --help');
  if (source === 'auto') {
    try { source = ctx.desktopStartedAt() === null ? 'companion' : 'desktop'; }
    catch { throw unreachable('could not determine the active app'); }
  }
  const base = source === 'desktop' ? companionBase({ KITESTRING_URL: ctx.desktopUrl ?? 'http://127.0.0.1:4748' }) : ctx.base;
  const read = action === 'status';
  const { timer } = await call({ ...ctx, base }, read ? 'GET' : 'POST', '/api/timer', read ? undefined : { action });
  const seconds = value => Number.isSafeInteger(value) && value >= 0;
  if (!timer || !['idle', 'running', 'paused'].includes(timer.status) || !['focus', 'short', 'long'].includes(timer.segment)
      || !seconds(timer.elapsed) || !(timer.remaining === null || seconds(timer.remaining)) || typeof timer.hardLocked !== 'boolean') {
    throw appError('invalid timer response');
  }
  return timerText(timer, source);
}

function timerText({ status, segment, elapsed, remaining, hardLocked }, source) {
  const left = remaining === null ? 'stopwatch' : `${clock(remaining)} left`;
  return { json: { source, status, segment, elapsed, remaining, hardLocked },
    text: `${status}: ${segment}, ${clock(elapsed)} elapsed, ${left}${hardLocked ? ', hard mode locked' : ''} (${source})` };
}

function clock(seconds) {
  const two = value => String(value).padStart(2, '0');
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

// ---------- Mac app control socket ----------
export function socketPath(env = process.env, home = homedir()) {
  if (env.KITESTRING_CONTROL_SOCKET) return env.KITESTRING_CONTROL_SOCKET;
  const files = PROFILES.map(name => join(home, 'Library/Application Support', name, 'control.sock'));
  return files.find(file => existsSync(file)) ?? files.at(-1);
}

/** Sends one request. `onEvent` keeps the connection open and receives each later session. */
function ask(ctx, command, onEvent) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath(ctx.env));
    let buffered = '', answered = false;
    const fail = error => { clearTimeout(timer); socket.destroy(); reject(error); };
    const timer = setTimeout(() => fail(unreachable('the Mac app did not answer in time')), ctx.socketTimeoutMs);
    socket.setEncoding('utf8');
    socket.on('error', error => {
      const absent = ['ENOENT', 'ECONNREFUSED'].includes(error.code);
      const failure = unreachable(absent ? 'the Kitestring Mac app is not running, or is too old for this command' : `cannot reach the Mac app (${error.code ?? error.message})`);
      failure.absent = absent;
      fail(failure);
    });
    socket.on('close', () => fail(unreachable(answered ? 'the Mac app closed the connection' : 'the Mac app closed the connection without an answer')));
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, ...command })}\n`));
    socket.on('data', chunk => {
      buffered += chunk;
      if (buffered.length > (command.command === 'list-tasks' ? 4 * 1024 * 1024 : LIMIT)) return fail(unreachable('the answer is too large to be from Kitestring'));
      for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { return fail(unreachable('the answer is not from Kitestring')); }
        if (message?.event === 'session') { if (answered) onEvent?.(message.session); continue; }
        if (typeof message?.ok !== 'boolean') return fail(unreachable('the answer is not from Kitestring'));
        clearTimeout(timer);
        if (!message.ok) return fail(message.reason === 'unavailable' ? unreachable(message.message) : new CliError('app', 1, message.message, { reason: message.reason }));
        answered = true;
        if (onEvent) onEvent(message.session);
        else { socket.removeAllListeners('close'); socket.end(); return resolve(message); }
      }
    });
  });
}

/** A session from the socket, shown the way every other timer command shows it. */
function timerView(session) {
  if (!session) return { json: { source: 'desktop', status: 'unavailable' }, text: 'starting: Kitestring is not ready yet' };
  return timerText({ status: session.state, segment: session.segment, elapsed: Math.floor(session.elapsedMs / 1000),
    remaining: session.remainingMs === null ? null : Math.ceil(session.remainingMs / 1000), hardLocked: session.hardLocked }, 'desktop');
}

/** "25m", "1h30m" or a plain number of minutes. */
function minutesOf(value, flag = 'for') {
  const parts = /^(?:(\d+)h)?(?:(\d+)m?)?$/.exec(value);
  const minutes = parts && value ? Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0) : NaN;
  if (!(minutes >= 1 && minutes <= 600)) throw usage(`--${flag} takes whole minutes from 1m to 10h, such as 25m or 1h30m`, flag === 'for' ? 'kitestring timer --help' : 'kitestring lengths --help');
  return minutes;
}

async function openApp(ctx) {
  const deadline = Date.now() + ctx.openTimeoutMs;
  let launched = false;
  for (;;) {
    try {
      const { session } = await ask({ ...ctx, socketTimeoutMs: Math.max(1, deadline - Date.now()) }, { command: 'open' });
      if (session && ['idle', 'running', 'paused'].includes(session.state)) return { json: { status: 'ready' }, text: 'Kitestring is ready' };
    } catch (error) {
      if (error.code !== 'unreachable') throw error;
      if (error.absent && !launched) {
        // A custom socket never authorizes starting the user's default profile.
        if (!ctx.launchApp) throw error;
        try { await ctx.launchApp(); } catch { throw unreachable('could not start the Kitestring Mac app'); }
        launched = true;
      }
    }
    if (Date.now() >= deadline) throw unreachable('the Kitestring dashboard did not become ready in time');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function quitApp(ctx) {
  await ask(ctx, { command: 'quit' });
  return { json: { status: 'quitting' }, text: 'asked Kitestring to save and quit' };
}

async function lengths(ctx, set) {
  const command = { command: set ? 'set-lengths' : 'lengths' };
  if (set) {
    for (const flag of ['focus', 'break', 'long-break']) {
      if (ctx.values[flag] !== undefined) command[flag === 'long-break' ? 'longBreak' : flag] = minutesOf(ctx.values[flag], flag);
    }
    const { rounds } = ctx.values;
    if (rounds !== undefined) command.rounds = /^\d+$/.test(rounds) ? Number(rounds) : NaN;
    if (Object.keys(command).length === 1) throw usage('give at least one length or --rounds', 'kitestring lengths --help');
    if (!control.validCommand(command, false)) throw usage('--rounds takes a whole number from 1 to 12', 'kitestring lengths --help');
  }
  const { lengths: saved } = await ask(ctx, command);
  if (!control.RESULTS.lengths(saved)) throw appError('invalid lengths response');
  return { json: saved, text: `focus ${saved.focus}m, break ${saved.break}m, long break ${saved.longBreak}m, rounds ${saved.rounds}` };
}

async function timerSettings(ctx) {
  const [rawName, raw] = ctx.args;
  const name = rawName?.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  const command = { command: 'settings' };
  if (name !== undefined) command.name = name;
  if (raw !== undefined) {
    if (name === 'hardMode' || name === 'countdownRepeat') {
      command.value = ['on', 'true'].includes(raw) ? true : ['off', 'false'].includes(raw) ? false : raw;
    } else if (name === 'alertVolume' || name === 'tickVolume') {
      command.value = /^(?:\d+\.?\d*|\.\d+)$/.test(raw) ? Number(raw) : NaN;
    } else command.value = raw;
  }
  if (!control.validCommand(command, false)) throw usage('unknown timer setting or invalid value', 'kitestring settings --help');
  const { settings } = await ask(ctx, command);
  if (!control.RESULTS.settings(settings) || (name && !Object.hasOwn(settings, name))) throw appError('invalid settings response');
  const show = value => typeof value === 'boolean' ? (value ? 'on' : 'off') : value;
  if (name) return { json: { name, value: settings[name] }, text: `${name}: ${show(settings[name])}` };
  return { json: { settings }, text: Object.entries(settings).map(([key, value]) => `${key}: ${show(value)}`).join('\n') };
}

async function statsToday(ctx) {
  const { stats } = await ask(ctx, { command: 'stats-today' });
  if (!control.RESULTS.stats(stats)) throw appError('invalid stats response');
  return { json: stats, text: `today: ${stats.minutes} focus minutes, ${stats.blocks} blocks finished` };
}

async function taskList(ctx) {
  const { tasks } = await ask(ctx, { command: 'list-tasks' });
  if (!control.RESULTS.tasks(tasks)) throw appError('invalid task list');
  const rows = tasks.map((t, i) => ({ number: i + 1, ...t }));
  return { json: { tasks: rows }, text: rows.map(t => `${t.current ? '*' : ' '} ${t.number}. ${t.title.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')}`).join('\n') || 'no open tasks' };
}

async function taskPick(ctx) {
  const task = ctx.args[0].trim();
  if (!task || task.length > 500 || (/^\d+$/.test(task) && Number(task) < 1)) throw usage('pick an open task by number or title', 'kitestring task --help');
  const { taskId } = await ask(ctx, { command: 'pick-task', task });
  if (!control.RESULTS.taskId(taskId)) throw appError('invalid task response');
  return { json: { taskId }, text: 'task selected' };
}

async function taskAdd(ctx) {
  const title = ctx.values.title?.trim();
  if (!title || title.length > 200) throw usage('--title needs 1 to 200 characters', 'kitestring task --help');
  const { taskId } = await ask(ctx, { command: 'add-task', title });
  return { json: { taskId }, text: `added: ${title}` };
}

async function taskDone(ctx) {
  const { task } = ctx.values;
  if (task === '') throw usage('--task needs a title or id', 'kitestring task --help');
  const { taskId } = await ask(ctx, { command: 'complete-task', ...(task === undefined ? {} : { task }) });
  return { json: { taskId }, text: 'task completed' };
}

const KINDLE_TEXT = { off: 'off', waiting: 'on: Quillperch is not open',
  limited: 'on, but KiteString is off in Quillperch: turn it on in its Connections, or run `pixel connect add kitestring`',
  connected: 'on: connected' };
async function kindle(ctx, action) {
  const reply = await ask(ctx, { command: 'kindle', ...(action === 'status' ? {} : { on: action === 'on' }) });
  if (!Object.hasOwn(KINDLE_TEXT, reply.kindle?.status)) throw appError('invalid kindle response');
  return { json: { on: reply.kindle.on, status: reply.kindle.status }, text: KINDLE_TEXT[reply.kindle.status] };
}

// ---------- alarm and speech ----------
/** The alert fields shared by `alarm set` and `alarm test`, checked the way the companion checks them. */
function alertFields(values, hint) {
  const kind = values.kind ?? 'focus-done';
  if (!KINDS.includes(kind)) throw usage(`--kind must be one of ${KINDS.join(', ')}`, hint);
  const volume = values.volume === undefined ? DEFAULT_VOLUME : values.volume.trim() === '' ? NaN : Number(values.volume);
  if (!(volume >= 0 && volume <= 1)) throw usage('--volume must be a number from 0 to 1', hint);
  const alertSound = values.sound ?? 'signature';
  if (!validAlertSound(alertSound)) throw usage('--sound must be one of signature, bell, chime, digital, wood, none', hint);
  if (values.text !== undefined && !validAlertText(values.text)) throw usage('--text must be one line of at most 140 characters with no leading dash', hint);
  return { kind, volume, alertSound, ...(values.text === undefined ? {} : { text: values.text }) };
}

function alarmTime(values, now, hint) {
  if ((values.in === undefined) === (values.at === undefined)) throw usage('give exactly one of --in <duration> or --at <time>', hint);
  let at;
  if (values.in !== undefined) {
    const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(values.in);
    if (!parts || !values.in) throw usage('--in takes a duration such as 25m, 90s or 1h30m', hint);
    at = now + (Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0)) * 1000;
  } else if (/^\d+$/.test(values.at)) at = Number(values.at);
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/.test(values.at)) at = Date.parse(values.at);
  else at = NaN;
  if (!Number.isFinite(at)) throw usage('--at takes an ISO 8601 time such as 2027-01-15T08:00:00Z, or epoch milliseconds', hint);
  if (at <= now) throw usage('the alarm time must be in the future', hint);
  if (at - now >= 24 * HOUR) throw usage('the alarm time must be less than 24 hours ahead', hint);
  return at;
}

async function alarmSet(ctx) {
  const hint = 'kitestring alarm set --help';
  const at = alarmTime(ctx.values, ctx.now(), hint);
  const { kind, volume, alertSound, ...custom } = alertFields(ctx.values, hint);
  const alarm = { at, kind, volume, speak: ctx.values.speak === true, alertSound, ...custom };
  await call(ctx, 'POST', '/api/alarm', alarm);
  const endsAt = new Date(at).toISOString();
  return { json: { alarm: { ...alarm, endsAt } }, text: `alarm set: ${kind} at ${endsAt} (in ${clock(Math.ceil((at - ctx.now()) / 1000))})` };
}

async function alarmClear(ctx) {
  await call(ctx, 'DELETE', '/api/alarm');
  return { json: {}, text: 'alarm cleared' };
}

async function alarmTest(ctx) {
  await call(ctx, 'POST', '/api/test', alertFields(ctx.values, 'kitestring alarm test --help'));
  return { json: {}, text: 'test alert rung' };
}

async function speechStop(ctx) {
  await call(ctx, 'DELETE', '/api/speech');
  return { json: {}, text: 'speech stopped' };
}

// ---------- entry ----------
function route(argv) {
  let parsed;
  // --break is a duration for saved lengths and a flag for one-off starts.
  const options = argv.find(arg => !arg.startsWith('-')) === 'lengths'
    ? { ...OPTIONS, ...Object.fromEntries(COMMANDS['lengths set'].options.map(key => [key, { type: 'string', multiple: true }])) } : OPTIONS;
  try { parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true }); }
  catch (error) { throw usage(String(error.message).split('. ')[0].replace(/\.$/, '')); }
  const { values, positionals } = parsed;
  const [first, second] = positionals;
  if (first === undefined) {
    if (values.help) return { help: ROOT_HELP };
    throw usage('missing command');
  }
  const group = Object.hasOwn(GROUPS, first);
  const name = group ? (second === undefined ? first : `${first} ${second}`) : first;
  if (group && second === undefined && !Object.hasOwn(COMMANDS, first)) {
    if (values.help) return { help: GROUPS[first] };
    throw usage(`missing ${first} command`, `kitestring ${first} --help`);
  }
  if (!Object.hasOwn(COMMANDS, name)) throw usage(`unknown command '${name}'`, group ? `kitestring ${first} --help` : undefined);
  const command = COMMANDS[name];
  if (values.help) return { help: command.help };
  const hint = `kitestring ${name} --help`;
  const extra = positionals.slice(name.split(' ').length);
  const count = command.args ?? 0;
  if (extra.length < count) throw usage(`missing argument for '${name}'`, hint);
  if (extra.length > count) throw usage(`unexpected argument '${extra[count]}'`, hint);
  for (const [key, value] of Object.entries(values)) {
    if (!Array.isArray(value)) continue;
    if (value.length > 1) throw usage(`give --${key} only once`, hint);
    values[key] = value[0];
  }
  const stray = Object.keys(values).find(key => key !== 'json' && !command.options.includes(key));
  if (stray) throw usage(`'kitestring ${name}' does not take --${stray}`, hint);
  return { command, values, args: extra };
}

/** Runs one command and returns the exit code. Everything outside is injectable for tests. */
export async function main(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? (text => process.stdout.write(text));
  const stderr = deps.stderr ?? (text => process.stderr.write(text));
  const asJson = argv.includes('--json');
  try {
    const { help, command, values, args } = route(argv);
    if (help) { stdout(help); return 0; }
    const emit = ({ json, text }) => stdout(asJson ? `${JSON.stringify({ ok: true, ...json })}\n` : `${text}\n`);
    const launchApp = deps.launchApp ?? (env.KITESTRING_CONTROL_SOCKET || process.platform !== 'darwin' ? null :
      () => execFileSync('/usr/bin/open', ['-g', '-j', '-a', 'Kitestring', '--args', '--background'], { timeout: 3000, stdio: 'ignore' }));
    const ctx = { values, args, env, emit, launchApp, openTimeoutMs: deps.timeoutMs ?? 15000, socketTimeoutMs: deps.timeoutMs ?? 6000, desktopUrl: deps.desktopUrl, base: companionBase(env), now: deps.now ?? Date.now,
      desktopStartedAt: deps.desktopStartedAt ?? desktopStartedAt, timeoutMs: deps.timeoutMs ?? 2000 };
    emit(await command.run(ctx));
    return 0;
  } catch (error) {
    const known = error instanceof CliError;
    const { hint, ...extra } = known ? error.extra : {};
    const message = known ? error.message : `internal error: ${error?.message ?? error}`;
    if (asJson) stdout(`${JSON.stringify({ ok: false, error: { code: known ? error.code : 'internal', message, ...extra } })}\n`);
    else stderr(`kitestring: ${message}\n${hint ? `Run '${hint}' for usage.\n` : ''}`);
    return known ? error.exit : 1;
  }
}

// Run only when executed (directly or through a symlink), not when imported by the tests.
let direct = false;
try { direct = !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { /* not a script run */ }
if (direct) process.exitCode = await main(process.argv.slice(2));
