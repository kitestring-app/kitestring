// Keeps this timer and the Pixel Companion desk in step (Settings > Focus Timer).
// It talks to the desk app's own Unix socket on this Mac: GET /status, /state and /changes, POST /ops.
//
// A desk whose status lists the feature "follow" mirrors any countdown. A block that began here is
// sent as Follow with its segment ID, joined midway if need be. The desk shows it and adds its
// minutes only on Finish with that ID, sent once Kitestring has counted the block as finished. A
// block that began on the desk stays the desk's own: it is worked with the desk's own buttons and
// the desk counts it. A stopwatch has no end to show and never appears.
//
// An older desk knows three lengths (focus 25 and 50, break 5) and can only start one of them from
// its full length. There one rule covers every block: the desk joins when the time left here equals
// one of its lengths. A 25-minute block joins at once, a 52-minute block with 50 minutes left, a
// 15-minute break with 5 left, and a 15-minute focus never does.
//
// `link` is the block both sides agreed on, and `seen` is the last desk state that was dealt with.
// Each pass compares both sides with them, like a three-way merge: a side that did not change never
// causes an edit, so our own edits cannot echo. If both changed, Kitestring wins, because it holds
// Hard mode and the history. Every write names the desk revision it was worked out from, so a tap
// that lands first makes the write fail and is then dealt with.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const nodeFs = require('node:fs');

const MIN = 60_000;
const LENGTHS = { focus: [50, 25], break: [5] };
const SAME_END = 5000; // Two blocks of one kind ending this close together are the same block.
const LATE_JOIN = 55_000; // The desk accepts a start up to 60 s old.
const DRIFT = 4000; // Most the desk's end may move when its clock sample forbids the exact start.
const NEAR = 2000; // A mirrored block is sent again once the two sides differ by more than this.
const MAX_MINUTES = 600; // Longest block the desk can mirror.
const PAGE_FINISH = 2500; // Time the desk page gets to finish a block itself.
const MAX_STATE = 5 * 1024 * 1024;

// ---------- what each side says ----------
/** The timer fields and the day of a desk. Nothing else in the desk (notes, plans, cards) is read or kept. */
function readDesk(state, follows = false, offset = null) {
  const whole = v => Number.isSafeInteger(v) && v >= 0;
  if (!state || typeof state !== 'object' || !(follows ? state.duration >= 1 && state.duration <= MAX_MINUTES && whole(state.duration) : [5, 25, 50].includes(state.duration)) || !whole(state.left) || state.left > state.duration * 60) return null;
  const end = state.end ?? 0, trusted = state.lastTrustedMs ?? 0;
  if (!whole(end) || !whole(trusted)) return null;
  const full = state.duration * 60;
  const desk = { phase: end ? 'running' : state.left === 0 ? 'done' : state.left === full ? 'idle' : 'paused',
    kind: state.duration === 5 ? 'break' : 'focus', minutes: state.duration, left: state.left, end, trusted };
  if (!follows) return desk;
  // `id` is the mirrored block on the timer, `ended` the mirrored blocks that left it.
  const id = state.follow?.id ?? null;
  if (id !== null && desk.phase === 'idle') desk.phase = 'paused'; // Paused within its first second.
  return { ...desk, follows, kind: state.rest === true ? 'break' : 'focus', id, credit: state.follow?.credit ?? 0,
    ended: Array.isArray(state.followed) ? state.followed.map(({ id, end, credit, counted }) => ({ id, end, credit, counted })) : [],
    day: typeof state.day === 'string' ? state.day : null, offset: Number.isSafeInteger(offset) ? offset : null };
}
/** The published session, reduced to what the desk can follow. */
function readSession(s) {
  return { seg: s.segId, finished: s.finished, phase: s.state, kind: s.kind, total: s.totalMs, end: s.state === 'running' ? s.endsAt : null,
    left: s.totalMs === null ? null : Math.max(0, s.totalMs - s.bankedMs) };
}
const deskKey = d => `${d.phase}:${d.kind}:${d.minutes}:${d.left}:${d.end}`;

// ---------- the decision ----------
/** The date on the desk, whose clock is `offset` seconds east of UTC. */
const dayAt = (ms, offset) => new Date(ms + offset * 1000).toISOString().slice(0, 10);
const day = ms => { const d = new Date(ms), two = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
const timerEdit = (kind, block, left, end, onDay = '') => ({ kind, day: onDay, end, left, duration: block.minutes, rest: block.kind === 'break', localSelected: kind !== 'Finish' });
// The desk server takes one timer edit per request, so a plan lists requests, each a list of edits.
const resetPlan = ({ minutes, kind }) => ({ to: 'desk', requests: [[timerEdit('Reset', { minutes, kind }, minutes * 60, 0)]], link: null,
  desk: { phase: 'idle', kind, minutes, left: minutes * 60, end: 0, id: null, credit: 0 } });
const quiet = (link, wait = null) => ({ to: null, link, wait });

// ---------- desks that mirror any countdown ----------
/** Shows this block on the desk as it is now, or waits until the desk can. */
function followPlan(k, desk, now) {
  const minutes = Math.min(MAX_MINUTES, Math.max(1, Math.ceil(k.total / MIN)));
  const leftMs = k.phase === 'running' ? k.end - now : k.left, left = Math.max(1, Math.ceil(leftMs / 1000));
  if (k.phase === 'running' && leftMs <= 0) return quiet(null); // About to finish here.
  if (left > minutes * 60) return quiet(null, k.phase === 'running' ? leftMs - minutes * MIN : null);
  const before = desk.id === k.seg ? desk : desk.ended.find(row => row.id === k.seg);
  if (before?.counted) return quiet(null);
  // Worth the minutes left when the desk first saw it, and as much more as the block grew since.
  const grown = desk.id === k.seg ? Math.max(0, minutes - desk.minutes) : 0;
  const credit = k.kind === 'break' ? 0 : Math.min(minutes, before ? before.credit + grown : Math.ceil(left / 60));
  const end = k.phase === 'running' ? Math.floor(k.end) : 0;
  return { to: 'desk', requests: [[{ kind: 'Follow', id: k.seg, end, left, duration: minutes, rest: k.kind === 'break', credit,
    ...(desk.phase === 'running' && desk.id !== k.seg ? { replace: true } : {}) }]],
    desk: { phase: k.phase, kind: k.kind, minutes, left, end, id: k.seg, credit }, link: { seg: k.seg, phase: k.phase, minutes, end, mirror: true } };
}
/** Tells the desk that Kitestring counted this block. The desk adds its minutes once, however often it hears it. */
function finishPlan(id, desk, now, link) {
  const active = desk.id === id, row = active ? { id, end: desk.end, credit: desk.credit } : desk.ended.find(b => b.id === id);
  const requests = [];
  if (active && desk.phase === 'paused') { // Paused there while this side ran on to the end.
    row.end = now;
    requests.push([{ kind: 'Follow', id, end: now, left: 1, duration: desk.minutes, rest: desk.kind === 'break', credit: desk.credit }]);
  }
  // A block that ended today counts as a session of today only once the desk has turned its page.
  const today = desk.offset === null ? null : dayAt(now, desk.offset);
  const turn = today !== null && desk.day !== null && desk.day < today && dayAt(row.end, desk.offset) === today;
  requests.push([...(turn ? [{ kind: 'NextDay', value: today }] : []), { kind: 'Finish', id }]);
  return { to: 'desk', requests, finish: id, link, desk: { ...(active ? { phase: 'done', left: 0, end: 0, id: null, credit: 0 } : {}), ...(turn ? { day: today } : {}),
    ended: [...desk.ended.filter(b => b.id !== id), { ...row, counted: true }] } };
}
/** The step for a mirrored block, or null when the timer on the desk is its own. */
function decideMirror({ link, refused }, k, desk, now) {
  const ranOut = id => k.finished.includes(id) && !refused?.has(id);
  const late = desk.ended.find(b => !b.counted && ranOut(b.id));
  if (late) return finishPlan(late.id, desk, now, link);
  const countdown = k.phase !== 'idle' && k.left !== null;
  if (desk.id !== null && (desk.id !== k.seg || !countdown)) { // The block it shows is over here.
    if (ranOut(desk.id)) {
      const ahead = desk.phase === 'running' ? desk.end - now : 0;
      if (ahead <= 0) return finishPlan(desk.id, desk, now, null);
      if (ahead <= SAME_END) return { ...quiet(link, ahead), hold: true };
      return finishPlan(desk.id, { ...desk, phase: 'paused' }, now, null); // Moved to end now.
    }
    return countdown ? followPlan(k, desk, now) : resetPlan(desk);
  }
  const known = link?.mirror && link.seg === k.seg;
  if (desk.id !== null) {
    const phase = desk.phase === 'running' && desk.end <= now ? 'done' : desk.phase; // Nobody there has ended it yet.
    // Without a link, such as after a relaunch, a difference is a tap made while this app was away.
    if (k.phase !== (known ? link.phase : k.phase)) return followPlan(k, desk, now);
    if (phase !== k.phase && phase !== 'done') {
      if (phase === 'paused') return { to: 'session', command: { command: 'pause' }, link: { seg: k.seg, phase: 'paused', mirror: true } };
      // Further apart, this side keeps its own time left and the desk is moved to it.
      return { to: 'session', command: { command: 'resume', ...(Math.abs(desk.end - now - k.left) <= SAME_END ? { endsAt: desk.end } : {}) }, link: { seg: k.seg, phase: 'running', mirror: true } };
    }
    const apart = k.phase === 'running' ? Math.abs(k.end - desk.end) : phase === 'done' ? Infinity : Math.abs(k.left - desk.left * 1000);
    if (apart > NEAR || desk.kind !== k.kind) return followPlan(k, desk, now);
    return quiet({ seg: k.seg, phase: k.phase, mirror: true });
  }
  if (!known || !countdown) return null;
  // The mirrored block has left the desk's timer.
  if (desk.phase === 'done') { // It ran out there. This side ends it by itself, unless it was paused or has longer to go.
    return k.phase === link.phase && k.phase === 'running' && k.end - now <= MIN ? quiet(link) : followPlan(k, desk, now);
  }
  if (desk.phase === 'running') return desk.end > now ? startHere(desk) : null; // Reset and started again there.
  return { to: 'session', command: { command: 'reset' }, link: null };
}

// ---------- the desk's own blocks, and older desks ----------
const startHere = desk => ({ to: 'session', link: null, joins: true,
  command: { command: 'start', kind: desk.kind, minutes: desk.minutes, endsAt: desk.end, replace: true } });

/** Starts the desk so that it ends with the session, or null when it cannot show that end. `ours`: a paused desk block was linked. */
function startPlan(k, desk, now, ours) {
  if (desk.phase === 'paused' && !ours) return null; // Someone's own paused block there: leave it.
  const fit = (minutes, left) => {
    const ideal = Math.floor(k.end) - left * 1000;
    const start = Math.max(ideal, desk.trusted);
    if (ideal > now || now - ideal > LATE_JOIN || start > now || start - ideal > DRIFT) return null;
    const requests = desk.minutes === minutes && desk.left === left ? [] : [[timerEdit('Reset', { minutes, kind: k.kind }, left, 0)]];
    const end = start + left * 1000;
    requests.push([{ kind: 'SampleClock', value: start }, timerEdit('Start', { minutes, kind: k.kind }, left, end)]);
    return { to: 'desk', requests, desk: { phase: 'running', kind: k.kind, minutes, left, end, trusted: start },
      link: { seg: k.seg, phase: 'running', minutes, end } };
  };
  // Carry on from the desk's own pause when both sides stopped at the same point.
  const resumed = desk.phase === 'paused' && desk.kind === k.kind ? fit(desk.minutes, desk.left) : null;
  if (resumed) return resumed;
  if (desk.follows) return followPlan(k, desk, now);
  for (const minutes of LENGTHS[k.kind]) { const plan = fit(minutes, minutes * 60); if (plan) return plan; }
  return null;
}
/** Milliseconds until the time left equals one of the desk's lengths. */
function nextJoin(k, now) {
  const waits = LENGTHS[k.kind].map(minutes => k.end - now - minutes * MIN).filter(ms => ms > 0);
  return waits.length ? Math.min(...waits) : null;
}

/**
 * One step towards agreement. `seen` is the key of the last desk state dealt with.
 * Returns { to: null, link, wait } when there is nothing to do, or one plan for the desk or the session.
 */
function decide(own, k, desk, now) {
  const mirrored = desk.follows ? decideMirror(own, k, desk, now) : null;
  if (mirrored) return mirrored;
  const { seen } = own;
  let link = own.link?.mirror ? null : own.link;
  const dChanged = deskKey(desk) !== seen;
  let ours = null; // The link of a paused desk block that may be carried on or replaced.

  if (link && (k.seg !== link.seg || k.phase === 'idle')) {
    if (k.finished.includes(link.seg)) {
      // The block ran out here. The desk page finishes its own copy; do it only if no page is awake.
      if (desk.phase === 'running' && desk.end === link.end) {
        const due = link.end + PAGE_FINISH;
        if (now < due) return { ...quiet(link, due - now), hold: true };
        return { to: 'desk', link: null, desk: { ...desk, phase: 'done', left: 0, end: 0, trusted: now }, requests: [[{ kind: 'SampleClock', value: now },
          timerEdit('Finish', desk, 0, 0, desk.kind === 'focus' ? day(desk.end) : '')]] };
      }
    } else if (desk.phase === 'running' || desk.phase === 'paused') return resetPlan(desk); // Reset, stopped or skipped here.
    link = null;
  }

  if (link) {
    if (k.phase !== link.phase) { // Changed here. This side wins even if the desk changed too.
      if (k.phase === 'paused') {
        if (desk.phase === 'running') {
          // The desk refuses less time than its own clock shows, or more than it started with.
          const left = Math.min(desk.left, Math.max(1, Math.ceil(k.left / 1000), Math.ceil((desk.end - now) / 1000)));
          return { to: 'desk', requests: [[timerEdit('Pause', desk, left, 0)]], link: { ...link, phase: 'paused' },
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
        return startHere(desk); // Reset and started again there, or paused at another point.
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
      if (k.kind === desk.kind && Math.abs(k.end - desk.end) <= SAME_END) return quiet({ seg: k.seg, phase: 'running', minutes: desk.minutes, end: desk.end });
      // Two different blocks: leave both alone. A desk that mirrors ends and counts its own block when it is up.
      const over = desk.end + PAGE_FINISH - now;
      return !desk.follows ? quiet(null) : over > 0 ? quiet(null, over) : followPlan(k, desk, now);
    }
    return startPlan(k, desk, now, !!ours) ?? quiet(ours, nextJoin(k, now));
  }
  // Both paused at the same point, such as after a relaunch: the same block.
  if (k.phase === 'paused' && desk.phase === 'paused' && k.kind === desk.kind && k.left !== null && Math.abs(k.left - desk.left * 1000) <= SAME_END) {
    return quiet({ seg: k.seg, phase: 'paused', minutes: desk.minutes, end: 0 });
  }
  if (desk.follows && k.phase === 'paused' && k.left !== null && (desk.phase === 'idle' || desk.phase === 'done')) return followPlan(k, desk, now);
  // An expired desk block is waiting for its own page; do not start it here.
  if (desk.phase === 'running' && dChanged && desk.end > now + 1000) return startHere(desk);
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

  /** A desk from before mirroring has no such list, or no status at all. */
  async function readFeatures(own) {
    try { const { features } = await call(own, 'GET', '/status'); own.follows = Array.isArray(features) && features.includes('follow'); }
    catch (error) { if (error.status === undefined) throw error; own.follows = false; }
  }
  async function readState(own, restored = false) {
    const answer = await call(own, 'GET', '/state');
    const revision = revisionOf(answer), desk = readDesk(answer.state, own.follows, answer.offset);
    if (!desk) throw new DeskError('unreadable timer');
    // An answer older than our own last edit would look like someone undoing it.
    if (restored || revision >= own.revision) { own.revision = revision; own.desk = desk; }
  }
  async function sendDesk(own, plan) {
    // The desk refuses an edit worked out from a state it has left. An older one ignores the number.
    let revision = own.revision;
    for (const edits of plan.requests) revision = revisionOf(await call(own, 'POST', revision > 0n ? `/ops?base=${revision}` : '/ops', edits));
    own.link = plan.link;
    // Remember the exact result, not a fresh read: a tap that lands in between must still count as a change.
    const result = { ...own.desk, ...plan.desk };
    if (!plan.finish || deskKey(result) !== deskKey(own.desk)) own.seen = deskKey(result); // Counting an ended block does not deal with a tap.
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
            const wait = k.phase === 'running' && k.end !== null && !own.follows ? nextJoin(k, now()) : null;
            if (wait !== null) later(own, wait);
            return;
          }
          const tried = { revision: own.revision, session, phase: plan.desk.phase, minutes: plan.desk.minutes };
          try { await sendDesk(own, plan); } catch (error) {
            if (own !== run) return;
            // Refused edits mean the desk moved on or its clock is on hold: read it again and try twice more.
            if (error.status === undefined) throw error;
            if (error.status !== 409 && ++own.failures >= 3) { // 409: a tap came first, so nothing was refused.
              own.failures = 0;
              if (plan.finish) own.refused.add(plan.finish); else own.stuck = tried;
            }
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
        await readFeatures(own);
        await readState(own);
        if (own !== run) return;
        own.online = true; complained = false;
        setStatus('connected');
        await step(own);
        while (own === run && own.online) {
          const after = own.revision;
          const next = revisionOf(await call(own, 'GET', `/changes?after=${after}`, undefined, 35_000));
          if (own !== run) return;
          if (next === after) continue;
          await readState(own, next < after); // A restored desk may count from a lower number again.
          void step(own);
        }
      } catch (error) {
        if (own !== run) return;
        if (own.online || error.message !== 'not running') { if (!complained) log(`Pixel Companion sync is waiting: ${error.message}`); complained = true; }
      }
      if (own !== run) return;
      own.online = false; own.revision = 0n; own.stuck = null; own.refused.clear();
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
      run = { abort: new AbortController(), link: null, seen: null, desk: null, follows: false, refused: new Set(), revision: 0n, online: false, busy: false, again: false, failures: 0, stuck: null, timer: null };
      setStatus('waiting');
      void follow(run);
    },
    /** The page published a new session. */
    session(next) { session = next; if (run) void step(run); },
    status: () => status,
    stop,
  };
}

const validPixelStatus = value => ['off', 'waiting', 'connected'].includes(value);
/** Until the user chooses: on when Pixel Companion is on this Mac. A throwaway profile never finds the real desk by itself. */
const onByDefault = ({ file, chosen, throwaway, exists = fs.existsSync }) => (chosen || !throwaway) && exists(path.dirname(file));

module.exports = { onByDefault, readDesk, readSession, deskKey, decide, createPixelSync, validPixelStatus };
