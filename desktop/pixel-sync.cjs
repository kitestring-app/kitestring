// Keeps this timer and the Pixel Companion desk in step (Settings > Extras, off by default).
// It talks to the desk app's own Unix socket on this Mac: GET /state, GET /changes, POST /ops.
//
// The desk knows three lengths (focus 25 and 50, break 5) and can only start one of them from its
// full length. So one rule covers every block: the desk joins when the time left here equals one of
// its lengths. A 25-minute block joins at once, a 52-minute block joins with 50 minutes left, a
// 15-minute break with 5 left, and a 15-minute focus or a stopwatch never does. The desk is never
// shown a wrong end time.
//
// `link` is the block both sides agreed on (`finished` once it ran out here), and `seen` is the last desk state that was dealt with.
// Each pass compares both sides with them, like a three-way merge: a side that did not change never
// causes an edit, so our own edits cannot echo. If both changed, Kitestring wins, because it holds
// Hard mode and the history.
// Each app counts its own finished minutes once; no minutes are ever sent across.
const http = require('node:http');
const nodeFs = require('node:fs');

const MIN = 60_000;
const LENGTHS = { focus: [50, 25], break: [5] };
const SAME_END = 5000; // Two blocks of one kind ending this close together are the same block.
const LATE_JOIN = 55_000; // The desk accepts a start up to 60 s old.
const DRIFT = 4000; // Most the desk's end may move when its clock sample forbids the exact start.
const PAGE_FINISH = 2500; // Time the desk page gets to finish a block itself.
const MAX_STATE = 5 * 1024 * 1024;

// ---------- what each side says ----------
/** The timer fields of a desk. Nothing else in the desk (notes, plans, cards) is read or kept. */
function readDesk(state) {
  const whole = v => Number.isSafeInteger(v) && v >= 0;
  if (!state || typeof state !== 'object' || ![5, 25, 50].includes(state.duration) || !whole(state.left) || state.left > state.duration * 60) return null;
  const end = state.end ?? 0, trusted = state.lastTrustedMs ?? 0;
  if (!whole(end) || !whole(trusted)) return null;
  const full = state.duration * 60;
  return { phase: end ? 'running' : state.left === 0 ? 'done' : state.left === full ? 'idle' : 'paused',
    kind: state.duration === 5 ? 'break' : 'focus', minutes: state.duration, left: state.left, end, trusted };
}
/** The published session, reduced to what the desk can follow. */
function readSession(s) {
  return { seg: s.segId, finished: s.finished, phase: s.state, kind: s.kind, end: s.state === 'running' ? s.endsAt : null,
    left: s.totalMs === null ? null : Math.max(0, s.totalMs - s.bankedMs) };
}
const deskKey = d => `${d.phase}:${d.minutes}:${d.left}:${d.end}`;

// ---------- the decision ----------
const day = ms => { const d = new Date(ms), two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const timerEdit = (kind, minutes, left, end, onDay = '') => ({ kind, day: onDay, end, left, duration: minutes, rest: minutes === 5, localSelected: kind !== 'Finish' });
const idle = minutes => ({ phase: 'idle', kind: minutes === 5 ? 'break' : 'focus', minutes, left: minutes * 60, end: 0 });
// The desk server takes one timer edit per request, so a plan lists requests, each a list of edits.
const resetPlan = (minutes, link) => ({ to: 'desk', requests: [[timerEdit('Reset', minutes, minutes * 60, 0)]], desk: idle(minutes), link });

/** Starts the desk so that it ends with the session, or null when it cannot show that end. `ours`: a paused desk block was linked. */
function startPlan(k, desk, now, ours) {
  if (desk.phase === 'paused' && !ours) return null; // Someone's own paused block there: leave it.

  const fit = (minutes, left) => {
    const ideal = Math.floor(k.end) - left * 1000;
    const start = Math.max(ideal, desk.trusted);
    if (ideal > now || now - ideal > LATE_JOIN || start > now || start - ideal > DRIFT) return null;
    const requests = desk.minutes === minutes && desk.left === left ? [] : [[timerEdit('Reset', minutes, left, 0)]];
    const end = start + left * 1000;
    requests.push([{ kind: 'SampleClock', value: start }, timerEdit('Start', minutes, left, end)]);
    return { to: 'desk', requests, desk: { phase: 'running', kind: k.kind, minutes, left, end, trusted: start },
      link: { seg: k.seg, phase: 'running', minutes, end } };
  };
  // Carry on from the desk's own pause when both sides stopped at the same point.
  const resumed = desk.phase === 'paused' && desk.kind === k.kind ? fit(desk.minutes, desk.left) : null;
  if (resumed) return resumed;
  for (const minutes of LENGTHS[k.kind]) { const plan = fit(minutes, minutes * 60); if (plan) return plan; }
  return null;
}
/** Milliseconds until the time left equals one of the desk's lengths. */
function nextJoin(k, now) {
  const waits = LENGTHS[k.kind].map(minutes => k.end - now - minutes * MIN).filter(ms => ms > 0);
  return waits.length ? Math.min(...waits) : null;
}
const quiet = (link, wait = null) => ({ to: null, link, wait });

/**
 * One step towards agreement. `seen` is the key of the last desk state dealt with.
 * Returns { to: null, link, wait } when there is nothing to do, or one plan for the desk or the session.
 */
function decide({ link, seen }, k, desk, now) {
  const dChanged = deskKey(desk) !== seen;
  let ours = null; // The link of a paused desk block that may be carried on or replaced.
  const startHere = () => ({ to: 'session', link: null, joins: true,
    command: { command: 'start', kind: desk.kind, minutes: desk.minutes, endsAt: desk.end, replace: true } });

  if (link && (k.seg !== link.seg || k.phase === 'idle')) {
    if (link.finished || k.finished === link.seg) {
      // The block ran out here. The desk page finishes its own copy; do it only if no page is awake.
      if (desk.phase === 'running' && desk.end === link.end) {
        const due = link.end + PAGE_FINISH;
        if (now < due) return { ...quiet(link, due - now), hold: true };
        return { to: 'desk', link: null, desk: { ...desk, phase: 'done', left: 0, end: 0, trusted: now }, requests: [[{ kind: 'SampleClock', value: now },
          timerEdit('Finish', desk.minutes, 0, 0, desk.kind === 'focus' ? day(desk.end) : '')]] };
      }
    } else if (desk.phase === 'running' || desk.phase === 'paused') return resetPlan(desk.minutes, null); // Reset, stopped or skipped here.
    link = null;
  }

  if (link) {
    if (k.phase !== link.phase) { // Changed here. This side wins even if the desk changed too.
      if (k.phase === 'paused') {
        if (desk.phase === 'running') {
          // The desk refuses less time than its own clock shows, or more than it started with.
          const left = Math.min(desk.left, Math.max(1, Math.ceil(k.left / 1000), Math.ceil((desk.end - now) / 1000)));
          return { to: 'desk', requests: [[timerEdit('Pause', desk.minutes, left, 0)]], link: { ...link, phase: 'paused' },
            desk: { ...desk, phase: left === desk.minutes * 60 ? 'idle' : 'paused', left, end: 0 } };
        }
        return quiet(desk.phase === 'done' ? null : { ...link, phase: 'paused' });
      }
      if (desk.phase === 'running' && Math.abs(desk.end - k.end) <= SAME_END) return quiet({ ...link, phase: 'running', end: desk.end });
      if (desk.phase === 'paused') ours = { ...link, phase: 'paused' };
      link = null; // Resumed here: the start rules below bring the desk back.
    } else if (dChanged) {
      if (desk.phase === 'running') {
        if (link.phase === 'paused' && desk.minutes === link.minutes && Math.abs(desk.end - now - k.left) <= SAME_END) {
          return { to: 'session', command: { command: 'resume', endsAt: desk.end }, link: { ...link, phase: 'running', end: desk.end } };
        }
        if (link.phase === 'running' && Math.abs(desk.end - link.end) <= SAME_END) return quiet({ ...link, end: desk.end });
        return startHere(); // Reset and started again there, or paused at another point.
      }
      if (desk.phase === 'paused') return link.phase === 'paused' ? quiet(link)
        : { to: 'session', command: { command: 'pause' }, link: { ...link, phase: 'paused' } };
      if (desk.phase === 'idle') return { to: 'session', command: { command: 'reset' }, link: null };
      return quiet(link); // Finished there; this side reaches its own end by itself.
    } else return quiet(link);
  }

  if (k.phase === 'running') {
    if (k.end === null) return quiet(null); // Stopwatch: no end to show.
    if (desk.phase === 'running') {
      return quiet(k.kind === desk.kind && Math.abs(k.end - desk.end) <= SAME_END
        ? { seg: k.seg, phase: 'running', minutes: desk.minutes, end: desk.end } : null); // Two different blocks: leave both alone.
    }
    return startPlan(k, desk, now, !!ours) ?? quiet(ours, nextJoin(k, now));
  }
  // Both paused at the same point, such as after a relaunch: the same block.
  if (k.phase === 'paused' && desk.phase === 'paused' && k.kind === desk.kind && k.left !== null && Math.abs(k.left - desk.left * 1000) <= SAME_END) {
    return quiet({ seg: k.seg, phase: 'paused', minutes: desk.minutes, end: 0 });
  }
  // An expired desk block is waiting for its own page; do not start it here.
  if (desk.phase === 'running' && dChanged && desk.end > now + 1000) return startHere();
  return quiet(null);
}

// ---------- the desk's socket ----------
class DeskError extends Error { constructor(message, status) { super(message); this.status = status; } }

/** One bounded request over the desk's socket. */
function deskRequest({ file, method, path, body, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({ socketPath: file, method, path, agent: false, signal, headers: { Host: 'localhost', Accept: 'application/json',
      ...(payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }) } });
    const timer = setTimeout(() => req.destroy(new DeskError('timeout')), timeoutMs);
    timer.unref?.();
    const fail = error => { clearTimeout(timer); reject(error instanceof DeskError ? error : new DeskError(error.code ?? 'unreachable')); };
    req.on('error', fail);
    req.on('response', res => {
      const chunks = [];
      let size = 0;
      res.on('error', fail);
      res.on('data', chunk => { size += chunk.length; if (size > MAX_STATE) req.destroy(new DeskError('too large')); else chunks.push(chunk); });
      res.on('end', () => {
        clearTimeout(timer);
        if (res.statusCode < 200 || res.statusCode > 299) return reject(new DeskError(`HTTP ${res.statusCode}`, res.statusCode));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new DeskError('unreadable answer')); }
      });
    });
    req.end(payload ?? undefined);
  });
}
/** The contract does not say whether a revision is a JSON string or number, so take both. */
function revisionOf(value) {
  const raw = value?.revision;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === 'string' && /^\d{1,20}$/.test(raw)) return BigInt(raw);
  throw new DeskError('no revision');
}

// ---------- the running bridge ----------
/**
 * `request(command)` runs a timer command in the page and resolves { ok, reason?, session }.
 * `onStatus` hears 'off', 'waiting' (the desk app is not reachable) or 'connected'.
 */
function createPixelSync({ file, request, onStatus = () => {}, now = Date.now, uid = process.getuid?.(), fs = nodeFs,
  retryMs = 2000, timeoutMs = 3000, log = console.error }) {
  let run = null; // Everything that belongs to one enabled period.
  let session = null;
  let status = 'off';
  const setStatus = next => { if (next !== status) { status = next; onStatus(next); } };
  const call = (own, method, path, body, limit = timeoutMs) => deskRequest({ file, method, path, body, timeoutMs: limit, signal: AbortSignal.any([own.abort.signal, own.poll.signal]) });

  function trustedSocket() {
    try {
      const info = fs.lstatSync(file);
      return info.isSocket() && (uid === undefined || info.uid === uid) && (info.mode & 0o077) === 0;
    } catch { return false; }
  }
  const sleep = (own, ms) => new Promise(resolve => {
    const done = () => { clearTimeout(timer); own.abort.signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    own.abort.signal.addEventListener('abort', done);
  });

  async function readState(own) {
    const answer = await call(own, 'GET', '/state');
    const revision = revisionOf(answer), desk = readDesk(answer.state);
    if (!desk) throw new DeskError('unreadable timer');
    // An answer older than our own last edit would look like someone undoing it.
    if (revision >= own.revision) { own.revision = revision; own.desk = desk; }
  }
  async function sendDesk(own, plan) {
    let revision;
    for (const edits of plan.requests) revision = revisionOf(await call(own, 'POST', '/ops', edits));
    own.link = plan.link;
    // Remember the exact result, not a fresh read: a tap that lands in between must still count as a change.
    const result = { trusted: own.desk.trusted, ...plan.desk };
    own.seen = deskKey(result);
    if (revision >= own.revision) { own.revision = revision; own.desk = result; }
    own.failures = 0;
  }
  async function sendSession(own, plan) {
    const before = own.desk;
    const result = await request(plan.command);
    if (own !== run || !result) return false;
    if (result.session) session = result.session;
    if (!result.ok && result.reason === 'unavailable') return false; // The page is still loading.
    // The timer moved on by itself in the meantime: look again with its new state.
    if (!result.ok && ['not-running', 'not-paused', 'already-running', 'stale-segment'].includes(result.reason)) return true;
    // Accepted or refused, this desk change has been dealt with. After a refused pause the link says paused
    // and the block still runs, which is what a resume here looks like: the desk is brought back in line.
    own.seen = deskKey(before);
    own.link = plan.link;
    if (result.ok && plan.joins) own.link = { seg: session.segId, phase: 'running', minutes: before.minutes, end: before.end };
    return true;
  }
  /** The desk refused this same edit three times and neither side has changed since. */
  const gaveUp = (own, plan) => !!own.stuck && own.stuck.revision === own.revision && own.stuck.session === session
    && own.stuck.phase === plan.desk.phase && own.stuck.minutes === plan.desk.minutes;
  /** Runs passes until both sides agree. One at a time; a change during a pass asks for another. */
  async function step(own) {
    if (own !== run) return;
    if (own.busy) { own.again = true; return; }
    own.busy = true;
    clearTimeout(own.timer);
    try {
      for (let pass = 0; pass < 12 && own === run && own.online && own.desk && session; pass++) {
        own.again = false;
        const k = readSession(session), plan = decide(own, k, own.desk, now());
        if (plan.to === 'desk') {
          if (gaveUp(own, plan)) { // Only a later length is still worth a timer.
            const wait = k.phase === 'running' && k.end !== null ? nextJoin(k, now()) : null;
            if (wait !== null) later(own, wait);
            return;
          }
          const tried = { revision: own.revision, session, phase: plan.desk.phase, minutes: plan.desk.minutes };
          try { await sendDesk(own, plan); } catch (error) {
            if (own !== run) return;
            // Refused edits mean the desk moved on or its clock is on hold: read it again and try twice more.
            if (error.status === undefined) throw error;
            if (++own.failures >= 3) { own.stuck = tried; own.failures = 0; }
            await readState(own);
          }
          continue;
        }
        if (plan.to === 'session') {
          if (!await sendSession(own, plan)) { later(own, 1000); return; }
          continue;
        }
        own.link = plan.link;
        if (!plan.hold) own.seen = deskKey(own.desk);
        if (plan.wait !== null) later(own, plan.wait);
        if (!own.again) return;
      }
    } catch { // The desk went away. Drop the open wait too, so follow() connects again.
      if (own === run) { own.online = false; own.poll.abort(); }
    } finally { own.busy = false; if (own === run && own.again && own.online) { own.again = false; void step(own); } }
  }
  function later(own, ms) {
    clearTimeout(own.timer);
    own.timer = setTimeout(() => void step(own), Math.min(Math.max(1, Math.ceil(ms)), 3_600_000));
    own.timer.unref?.();
  }
  async function follow(own) {
    let complained = false;
    while (own === run) {
      own.poll = new AbortController();
      try {
        if (!trustedSocket()) throw new DeskError('not running');
        await readState(own);
        if (own !== run) return;
        own.online = true; complained = false;
        setStatus('connected');
        await step(own);
        while (own === run && own.online) {
          const after = own.revision;
          const next = revisionOf(await call(own, 'GET', `/changes?after=${after}`, undefined, 35_000));
          if (own !== run) return;
          // A restored desk may count from a lower number again.
          if (next < after) own.revision = 0n;
          if (next === after) continue;
          await readState(own);
          void step(own);
        }
      } catch (error) {
        if (own !== run) return;
        if (own.online || error.message !== 'not running') { if (!complained) log(`Pixel Companion sync is waiting: ${error.message}`); complained = true; }
      }
      if (own !== run) return;
      own.online = false; own.revision = 0n; own.stuck = null;
      clearTimeout(own.timer);
      setStatus('waiting');
      await sleep(own, retryMs);
    }
  }
  function stop() {
    const old = run;
    run = null;
    if (old) { clearTimeout(old.timer); old.abort.abort(); }
    setStatus('off');
  }
  return {
    enable(on) {
      if (on === !!run) return;
      if (!on) return stop();
      run = { abort: new AbortController(), link: null, seen: null, desk: null, revision: 0n, online: false, busy: false, again: false, failures: 0, stuck: null, timer: null };
      setStatus('waiting');
      void follow(run);
    },
    /** The page published a new session. */
    session(next) {
      session = next;
      // Noted at once: later blocks may run out too before the desk is back.
      if (run?.link && next?.finished === run.link.seg) run.link = { ...run.link, finished: true };
      if (run) void step(run);
    },
    status: () => status,
    stop,
  };
}

const validPixelStatus = value => ['off', 'waiting', 'connected'].includes(value);
module.exports = { readDesk, readSession, deskKey, decide, createPixelSync, validPixelStatus };
