#!/usr/bin/env node
// Command line for the Kitestring timer: a thin client of the Mac app's control socket
// (desktop/control.cjs). Node built-ins only. Never prompts, never reads stdin.
// Exit codes: 0 ok, 1 Kitestring refused, 2 usage error, 3 Kitestring is not reachable.
//
// `COMMANDS` has the shape a larger command line can take over whole: name -> { options, run, help },
// where run(ctx) resolves { json, text } and errors carry { code, exit, message, extra }.
import { createConnection } from 'node:net';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const LIMIT = 65_536; // Largest answer accepted, in bytes.
// The app keeps using a profile folder from before it was renamed (desktop/identity.cjs).
const PROFILES = ['Custom Pomodoro', 'custom-pomodoro-desktop', 'Kitestring'];

const ROOT_HELP = `Usage: kitestring-timer [--json] <command> [options]

Controls the timer in the running Kitestring Mac app. Every command follows the
app's own rules, so a Hard mode block cannot be paused or stopped from here.

Commands:
  status      Show the current block
  watch       Print the block now and after every change, until interrupted
  start       Press Start, or start one block of a given length
  pause       Pause the running block
  resume      Continue a paused block
  stop        End the block and return to an idle focus block
  skip        Go to the next block
  reset       Restart the current block; time already worked still counts
  task add    Add a task
  task done   Complete the current task, or the one you name

Options:
  --json      Print one JSON object per result on stdout, for errors as well
  -h, --help  Show help; works after any command

Environment:
  KITESTRING_CONTROL_SOCKET  Socket path (default: control.sock in the app's
                             folder in ~/Library/Application Support)

Exit codes:
  0  success
  1  Kitestring refused the command
  2  usage error
  3  Kitestring is not reachable
`;
const COMMON = `  --json            Print JSON on stdout
  -h, --help        Show this help`;

class CliError extends Error {
  constructor(code, exit, message, extra = {}) { super(message); this.code = code; this.exit = exit; this.extra = extra; }
}
const usage = (message, hint = 'kitestring-timer --help') => new CliError('usage', 2, message, { hint });
const unreachable = message => new CliError('unreachable', 3, message);

export function socketPath(env = process.env, home = homedir()) {
  if (env.KITESTRING_CONTROL_SOCKET) return env.KITESTRING_CONTROL_SOCKET;
  const files = PROFILES.map(name => join(home, 'Library/Application Support', name, 'control.sock'));
  return files.find(file => existsSync(file)) ?? files.at(-1);
}

/** Sends one request. `onEvent` keeps the connection open and receives each later event. */
export function call(ctx, request, onEvent) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(ctx.socket);
    let buffered = '', answered = false;
    const timer = setTimeout(() => fail(unreachable('Kitestring did not answer in time')), ctx.timeoutMs);
    const fail = error => { clearTimeout(timer); socket.destroy(); reject(error); };
    socket.setEncoding('utf8');
    socket.on('error', error => fail(['ENOENT', 'ECONNREFUSED'].includes(error.code)
      ? unreachable('the Kitestring Mac app is not running') : unreachable(`cannot reach Kitestring (${error.code ?? error.message})`)));
    socket.on('close', () => fail(unreachable(answered ? 'Kitestring closed the connection' : 'Kitestring closed the connection without an answer')));
    socket.on('connect', () => socket.write(`${JSON.stringify({ id: 1, ...request })}\n`));
    socket.on('data', chunk => {
      buffered += chunk;
      if (buffered.length > LIMIT) return fail(unreachable('the answer is too large to be from Kitestring'));
      for (let end = buffered.indexOf('\n'); end !== -1; end = buffered.indexOf('\n')) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let message;
        try { message = JSON.parse(line); } catch { return fail(unreachable('the answer is not from Kitestring')); }
        if (message?.event === 'session') { if (answered) onEvent?.(message.session); continue; }
        if (typeof message?.ok !== 'boolean') return fail(unreachable('the answer is not from Kitestring'));
        clearTimeout(timer);
        if (!message.ok) return fail(message.reason === 'unavailable' ? unreachable(message.message) : new CliError(message.reason, 1, message.message));
        answered = true;
        if (onEvent) onEvent(message.session);
        else { socket.removeAllListeners('close'); socket.end(); return resolve(message); }
      }
    });
  });
}

function clock(ms) {
  const seconds = Math.ceil(ms / 1000), two = value => String(value).padStart(2, '0');
  const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60), s = seconds % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
export function describe(session) {
  if (!session) return 'starting: Kitestring is not ready yet';
  const label = { focus: 'focus', short: 'short break', long: 'long break' }[session.segment];
  const time = session.remainingMs === null ? `${clock(session.elapsedMs)} so far` : `${clock(session.remainingMs)} left`;
  const planned = session.totalMs === null ? '' : ` of ${clock(session.totalMs)}`;
  return `${session.state}: ${label}, ${time}${planned}${session.hardLocked ? ', Hard mode' : ''}${session.task ? `, task: ${session.task.title}` : ''}`;
}

const simple = (command, summary) => ({ options: [], help: `Usage: kitestring-timer ${command} [--json]\n\n${summary}\n\nOptions:\n${COMMON}\n`,
  run: async ctx => { const { session } = await call(ctx, { command }); return { json: { session }, text: describe(session) }; } });

/** "25m", "1h30m" or a plain number of minutes. */
function minutesOf(value, hint) {
  const parts = /^(?:(\d+)h)?(?:(\d+)m?)?$/.exec(value);
  const minutes = parts && value ? Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0) : NaN;
  if (!(minutes >= 1 && minutes <= 600)) throw usage('--for takes whole minutes from 1m to 10h, such as 25m or 1h30m', hint);
  return minutes;
}

export const COMMANDS = {
  status: simple('status', 'Shows the current block: focus or break, time left, planned length and task.'),
  watch: { options: [], help: `Usage: kitestring-timer watch [--json]\n\nPrints the block now and after every change, one line each, until interrupted\nor until Kitestring quits.\n\nOptions:\n${COMMON}\n`,
    run: ctx => call(ctx, { command: 'watch' }, session => ctx.emit({ json: { session }, text: describe(session) })) },
  start: { options: ['for', 'break', 'replace'], help: `Usage: kitestring-timer start [--for <length> [--break] [--replace]] [--json]

Without --for this is the Start button: it starts the next block or continues a
paused one. With --for it runs one block of that length; saved lengths stay put.

Options:
  --for <length>    Whole minutes, such as 25m or 1h30m
  --break           Start a break instead of focus
  --replace         Reset a block in progress first; its time still counts
${COMMON}
`,
    run: async ctx => {
      const { for: length, break: rest, replace } = ctx.values, hint = 'kitestring-timer start --help';
      if (length === undefined && (rest || replace)) throw usage('--break and --replace need --for', hint);
      const { session } = await call(ctx, { command: 'start', ...(length === undefined ? {} : { kind: rest ? 'break' : 'focus', minutes: minutesOf(length, hint), ...(replace ? { replace } : {}) }) });
      return { json: { session }, text: describe(session) };
    } },
  pause: simple('pause', 'Pauses the running block. Refused in Hard mode.'),
  resume: simple('resume', 'Continues a paused block.'),
  stop: simple('stop', 'Ends the block and returns to an idle focus block. Refused in Hard mode; end a\nHard mode block in the app, where it asks you to hold and give a reason.'),
  skip: simple('skip', 'Goes to the next block without starting it. Refused in Hard mode.'),
  reset: simple('reset', 'Restarts the current block. Time already worked still counts. Refused in Hard mode.'),
  'task add': { options: ['title'], help: `Usage: kitestring-timer task add --title <text> [--json]\n\nAdds a task at the end of the list.\n\nOptions:\n  --title <text>    At most 200 characters\n${COMMON}\n`,
    run: async ctx => {
      const title = ctx.values.title?.trim();
      if (!title || title.length > 200) throw usage('--title needs 1 to 200 characters', 'kitestring-timer task add --help');
      const { taskId, session } = await call(ctx, { command: 'add-task', title });
      return { json: { taskId, session }, text: `added: ${title}` };
    } },
  'task done': { options: ['task'], help: `Usage: kitestring-timer task done [--task <title or id>] [--json]\n\nCompletes the current task, or the open task with that exact title or id.\n\nOptions:\n  --task <text>     Title or id\n${COMMON}\n`,
    run: async ctx => {
      const task = ctx.values.task;
      if (task === '') throw usage('--task needs a title or id', 'kitestring-timer task done --help');
      const { taskId, session } = await call(ctx, { command: 'complete-task', ...(task === undefined ? {} : { task }) });
      return { json: { taskId, session }, text: 'task completed' };
    } },
};

const OPTIONS = { help: { type: 'boolean', short: 'h' }, json: { type: 'boolean' }, for: { type: 'string' }, break: { type: 'boolean' },
  replace: { type: 'boolean' }, title: { type: 'string' }, task: { type: 'string' } };

function route(argv) {
  let parsed;
  try { parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true }); }
  catch (error) { throw usage(String(error.message).split('. ')[0].replace(/\.$/, '')); }
  const { values, positionals } = parsed;
  if (!positionals.length) { if (values.help) return { help: ROOT_HELP }; throw usage('missing command'); }
  const name = positionals[0] === 'task' ? positionals.slice(0, 2).join(' ') : positionals[0];
  if (!Object.hasOwn(COMMANDS, name)) {
    if (name === 'task' && values.help) return { help: ROOT_HELP };
    throw usage(name === 'task' ? 'missing task command: add or done' : `unknown command '${name}'`);
  }
  const command = COMMANDS[name], hint = `kitestring-timer ${name} --help`;
  if (values.help) return { help: command.help };
  const extra = positionals.slice(name.split(' ').length);
  if (extra.length) throw usage(`unexpected argument '${extra[0]}'`, hint);
  const stray = Object.keys(values).find(key => key !== 'json' && !command.options.includes(key));
  if (stray) throw usage(`'kitestring-timer ${name}' does not take --${stray}`, hint);
  return { command, values };
}

/** Runs one command and returns the exit code. Everything outside is injectable for tests. */
export async function main(argv, deps = {}) {
  const stdout = deps.stdout ?? (text => process.stdout.write(text));
  const stderr = deps.stderr ?? (text => process.stderr.write(text));
  const asJson = argv.includes('--json');
  const emit = ({ json, text }) => stdout(asJson ? `${JSON.stringify({ ok: true, ...json })}\n` : `${text}\n`);
  try {
    const { help, command, values } = route(argv);
    if (help) { stdout(help); return 0; }
    emit(await command.run({ values, emit, socket: socketPath(deps.env ?? process.env), timeoutMs: deps.timeoutMs ?? 6000 }));
    return 0;
  } catch (error) {
    const known = error instanceof CliError;
    const { hint, ...extra } = known ? error.extra : {};
    const message = known ? error.message : `internal error: ${error?.message ?? error}`;
    if (asJson) stdout(`${JSON.stringify({ ok: false, error: { code: known ? error.code : 'internal', message, ...extra } })}\n`);
    else stderr(`kitestring-timer: ${message}\n${hint ? `Run '${hint}' for usage.\n` : ''}`);
    return known ? error.exit : 1;
  }
}

let direct = false;
try { direct = !!process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { /* not a script run */ }
if (direct) process.exitCode = await main(process.argv.slice(2));
