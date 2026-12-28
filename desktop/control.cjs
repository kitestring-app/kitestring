// The timer's outside interface: a Unix socket in the profile folder, for this user only.
// One JSON object per line in both directions. Nothing listens on the network.
// The dashboard page still owns the timer; every command runs there, behind the buttons' own rules.
const net = require('node:net');
const nodeFs = require('node:fs');

const MAX_LINE = 4096; // Largest request, in bytes.
const MAX_CLIENTS = 16;
const MAX_WAITING = 32; // Requests one client may have open.
const MAX_BACKLOG = 65_536; // A watcher that stops reading is dropped past this many bytes.
const IDLE = 30_000; // A client that is not watching is dropped after this long without a word.
const MAX_PATH = 103; // macOS sockaddr_un limit.

const isObj = value => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max;
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const orNull = (value, check) => value === null || check(value);

const minutes = v => Number.isInteger(v) && v >= 1 && v <= 600;
const LENGTHS = { focus: minutes, break: minutes, longBreak: minutes, rounds: v => Number.isInteger(v) && v >= 1 && v <= 12 };
const volume = v => finite(v) && v <= 1 && Math.round(v * 1000) / 1000 === v;
const SETTINGS = {
  autoRun: v => ['off', 'cycle', 'always'].includes(v),
  countdownRepeat: v => typeof v === 'boolean', hardMode: v => typeof v === 'boolean',
  display: v => ['remaining', 'elapsed', 'hidden'].includes(v),
  ticking: v => ['off', 'breaks', 'focus', 'both'].includes(v),
  tickStyle: v => ['soft', 'wood', 'digital'].includes(v),
  tickVolume: volume, alertVolume: volume,
};
const settingName = v => typeof v === 'string' && Object.hasOwn(SETTINGS, v);
const FIELDS = {
  open: {}, quit: {}, lengths: {}, 'set-lengths': LENGTHS, 'stats-today': {},
  settings: { name: settingName, value: (v, cmd) => settingName(cmd.name) && SETTINGS[cmd.name](v) },
  'list-tasks': {}, 'pick-task': { task: v => text(v, 500) && v.trim().length > 0 },
  start: { kind: v => v === 'focus' || v === 'break', minutes, replace: v => typeof v === 'boolean' },
  pause: {}, resume: {}, stop: {}, skip: {}, reset: {},
  'add-task': { title: v => text(v, 200) && v.trim().length > 0 },
  'complete-task': { task: v => text(v, 500) && v.length > 0 },
  'set-action': { action: v => text(v, 500) && !/[\r\n]/.test(v) },
  kindle: { on: v => typeof v === 'boolean' }, // Quillperch sync: switch it, or without `on` just report.
};
// Only the desk sync may line a block up with one that already runs elsewhere.
const INTERNAL = { start: { endsAt: finite }, resume: { endsAt: finite } };

function validCommand(value, internal = true) {
  if (!isObj(value) || typeof value.command !== 'string' || !Object.hasOwn(FIELDS, value.command)) return false;
  const fields = { ...FIELDS[value.command], ...(internal ? INTERNAL[value.command] : {}) };
  if (!Object.keys(value).every(key => key === 'command' || (Object.hasOwn(fields, key) && fields[key](value[key], value)))) return false;
  if (value.command === 'set-lengths') return Object.keys(value).length > 1;
  if (value.command === 'pick-task') return Object.hasOwn(value, 'task');
  if (value.command === 'add-task') return 'title' in value;
  if (value.command === 'set-action') return 'action' in value;
  // A block needs both its kind and its length; neither means the Start button.
  return value.command !== 'start' || (('kind' in value) === ('minutes' in value) && ('kind' in value || Object.keys(value).length === 1));
}

const SESSION = {
  segId: v => text(v, 128) && v.length > 0,
  kind: v => v === 'focus' || v === 'break',
  segment: v => ['focus', 'short', 'long'].includes(v),
  state: v => ['running', 'paused', 'idle'].includes(v),
  totalMs: v => orNull(v, finite), // null: an open-ended stopwatch
  endsAt: v => orNull(v, finite),
  startedAt: v => orNull(v, finite),
  bankedMs: finite,
  finished: v => Array.isArray(v) && v.length <= 16 && v.every(x => text(x, 128)), // The last blocks that ran out; for the desk sync.
  hardLocked: v => typeof v === 'boolean',
  mode: v => text(v, 32),
  task: v => orNull(v, x => isObj(x) && Object.keys(x).length === 2 && text(x.id, 64) && text(x.title, 500)),
};
const validSession = value => isObj(value) && Object.keys(value).length === Object.keys(SESSION).length &&
  Object.keys(SESSION).every(key => Object.hasOwn(value, key) && SESSION[key](value[key]));
const validKindle = v => isObj(v) && Object.keys(v).length === 2 && typeof v.on === 'boolean' && ['off', 'waiting', 'limited', 'connected'].includes(v.status);
const RESULTS = {
  taskId: v => text(v, 64), kindle: validKindle,
  // Saved lengths may hold fractions of a minute (an imported backup or sync), so a reply is checked by range, not as a whole number.
  lengths: v => isObj(v) && Object.keys(v).length === 4 && [v.focus, v.break, v.longBreak].every(n => finite(n) && n >= 1 && n <= 600) && LENGTHS.rounds(v.rounds),
  // A stored volume may carry more decimals than a command may set; the reply reports it as kept.
  settings: v => isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every(k => settingName(k) && (SETTINGS[k] === volume ? finite(v[k]) && v[k] <= 1 : SETTINGS[k](v[k]))),
  tasks: v => Array.isArray(v) && v.every(t => isObj(t) && Object.keys(t).length === 3 && text(t.id, 64) && text(t.title, 500) && typeof t.current === 'boolean'),
  stats: v => isObj(v) && Object.keys(v).length === 2 && [v.minutes, v.blocks].every(n => Number.isSafeInteger(n) && n >= 0),
};
const validControlResult = value => isObj(value) && validSession(value.session) &&
  (value.ok === true ? Object.keys(value).every(k => k === 'ok' || k === 'session' || (Object.hasOwn(RESULTS, k) && RESULTS[k](value[k])))
    : value.ok === false && Object.keys(value).length === 4 && text(value.reason, 40) && text(value.message, 200));

/** The answer to a loopback timer request (timer-http.cjs), which runs through the same page channel. */
const validCliResult = value => isObj(value) && (value.ok === true ? isObj(value.timer) : value.ok === false && text(value.reason, 40));

/** What a client sees: the session plus the times worked out for this moment. */
function describe(session, now = Date.now()) {
  if (!session) return null;
  const elapsedMs = Math.round(session.bankedMs + (session.startedAt === null ? 0 : Math.max(0, now - session.startedAt)));
  const { bankedMs: _banked, finished: _finished, ...rest } = session;
  return { ...rest, elapsedMs, remainingMs: session.totalMs === null ? null : Math.max(0, Math.round(session.totalMs - elapsedMs)) };
}

function createControl({ file, request, session, quit, uid = process.getuid?.(), fs = nodeFs, now = Date.now, log = console.error, idleMs = IDLE }) {
  const clients = new Map(); // socket -> { watching, waiting, ended }
  let server = null;

  function send(socket, value) {
    if (socket.destroyed) return;
    const line = `${JSON.stringify(value)}\n`;
    socket.write(line);
    // One task list can exceed the watcher budget. Never allow multiple large replies to pile up.
    if (socket.writableLength > MAX_BACKLOG + (value.tasks ? Buffer.byteLength(line) : 0)) socket.destroy();
  }
  /** Closes a client that has finished asking, once it has every answer. */
  function finish(socket) {
    const client = clients.get(socket);
    if (client?.ended && client.waiting === 0) socket.end();
  }
  async function handle(socket, line) {
    const client = clients.get(socket);
    let value;
    try { value = JSON.parse(line); } catch { value = null; }
    const id = isObj(value) && (text(value.id, 64) || Number.isSafeInteger(value.id)) ? value.id : null;
    const refuse = (reason, message) => send(socket, { id, ok: false, reason, message, session: describe(session(), now()) });
    if (!isObj(value) || ('id' in value && id === null)) return refuse('invalid-command', 'Send one JSON object per line.');
    const { id: _id, ...command } = value;
    if ((command.command === 'status' || command.command === 'watch') && Object.keys(command).length === 1) {
      if (command.command === 'watch') { client.watching = true; socket.setTimeout(0); }
      return send(socket, { id, ok: true, session: describe(session(), now()) });
    }
    if (!validCommand(command, false) || (command.command === 'quit' && !quit)) return refuse('invalid-command', 'Kitestring does not know that command.');
    if (client.waiting >= MAX_WAITING) return refuse('busy', 'Too many requests at once.');
    client.waiting++;
    let result;
    try { result = await request(command); } catch { result = null; } finally { client.waiting--; }
    if (!validControlResult(result)) return refuse('unavailable', 'Kitestring is not ready yet. Try again.');
    const { session: after, ...reply } = result;
    send(socket, { id, ...reply, session: describe(after, now()) });
    if (command.command === 'quit' && reply.ok) quit(); // Normal before-quit guard, after queuing the answer.
  }
  function accept(socket) {
    if (clients.size >= MAX_CLIENTS) { socket.destroy(); return; }
    const client = { watching: false, waiting: 0, ended: false };
    clients.set(socket, client);
    socket.setTimeout(idleMs, () => socket.destroy());
    let buffered = Buffer.alloc(0);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => clients.delete(socket));
    socket.on('end', () => { client.ended = true; finish(socket); });
    socket.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      for (let end = buffered.indexOf(10); end !== -1 && !socket.destroyed; end = buffered.indexOf(10)) {
        if (end > MAX_LINE) break;
        const line = buffered.subarray(0, end).toString('utf8').trim();
        buffered = buffered.subarray(end + 1);
        if (line) void handle(socket, line).then(() => finish(socket));
      }
      if (buffered.length > MAX_LINE) {
        send(socket, { id: null, ok: false, reason: 'too-large', message: `A request may use at most ${MAX_LINE} bytes.`, session: null });
        socket.destroySoon();
      }
    });
  }
  /** The profile's single-instance lock is already held, so a socket found here is left over from a crash. */
  function clearStale() {
    let info;
    try { info = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return true; throw error; }
    if (!info.isSocket() || (uid !== undefined && info.uid !== uid)) return false;
    fs.unlinkSync(file);
    return true;
  }
  return {
    /** Resolves true once listening. The app works without the socket, so a failure is only logged. */
    start() {
      if (server) return Promise.resolve(true);
      return new Promise(resolve => {
        const fail = why => { server = null; log(`Timer control socket unavailable: ${why}`); resolve(false); };
        if (Buffer.byteLength(file) > MAX_PATH) return fail('the profile path is too long');
        try { if (!clearStale()) return fail('another file is in its place'); } catch (error) { return fail(error.code ?? 'error'); }
        const created = net.createServer({ allowHalfOpen: true }, accept);
        server = created;
        created.on('error', error => fail(error.code ?? 'error'));
        // bind() runs inside listen(), so the socket never exists with wider permissions.
        const previous = process.umask(0o177);
        try { created.listen(file, () => {
          try { fs.chmodSync(file, 0o600); } catch (error) { created.close(); return fail(error.code ?? 'error'); }
          resolve(true);
        }); } finally { process.umask(previous); }
      });
    },
    /** Call after every published change. */
    changed() {
      const event = { event: 'session', session: describe(session(), now()) };
      for (const [socket, client] of clients) if (client.watching) send(socket, event);
    },
    /** Closing the server also removes its socket file. */
    close() {
      for (const socket of clients.keys()) socket.destroy();
      const closing = server;
      server = null;
      return new Promise(resolve => { if (closing) closing.close(() => resolve()); else resolve(); });
    },
  };
}

module.exports = { RESULTS, MAX_LINE, MAX_CLIENTS, validCommand, validSession, validControlResult, validCliResult, describe, createControl };
