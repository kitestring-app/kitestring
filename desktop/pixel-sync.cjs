// Keeps this timer and the Quillperch desk in step (Settings > Focus Timer).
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
//
// `memory` is a small file in the profile that keeps the link over a relaunch, so a pause made while
// the desk was closed is told apart from the pause that quitting makes. It also keeps `worth`: the
// minutes the current block still adds to the desk, however it leaves and rejoins the desk. For a block of the desk's own
// it also has how the desk last showed it, so that after a break only that block is taken for it, and no other.
const http = require('node:http');
const nodeFs = require('node:fs');

const MIN = 60_000;
const LENGTHS = { focus: [50, 25], break: [5] };
const SAME_END = 5000; // Two blocks of one kind ending this close together are the same block.
const LATE_JOIN = 55_000; // The desk accepts a start up to 60 s old.
const DRIFT = 4000; // Most the desk's end may move when its clock sample forbids the exact start.
const NEAR = 2000; // A mirrored block is sent again once the two sides differ by more than this.
const MAX_MINUTES = 600; // Longest block the desk can mirror.
const KEPT_ENDED = 16; // Mirrored blocks the desk remembers after they ended.
const PAGE_FINISH = 2500; // Time the desk page gets to finish a block itself.
const MAX_STATE = 5 * 1024 * 1024;

// ---------- what each side says ----------
/** The timer fields, the day and the sum of the counted minutes of a desk. Nothing else in the desk (notes, plans, cards) is read or kept. */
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
  // What the desk has counted of its own blocks: all its minutes but those of mirrored blocks.
  const sum = values => values.reduce((total, v) => total + (whole(v) ? v : 0), 0), rows = Array.isArray(state.followed) ? state.followed : [];
  const earned = sum(Object.values(state.history ?? {})) - sum(rows.map(row => row.counted ? row.credit : 0));
  return { ...desk, earned, follows, kind: state.rest === true ? 'break' : 'focus', id, credit: state.follow?.credit ?? 0,
    ended: rows.map(({ id, end, credit, counted }) => ({ id, end, credit, counted })),
    day: typeof state.day === 'string' ? state.day : null, offset: Number.isSafeInteger(offset) ? offset : null };
}
/** The published session, reduced to what the desk can follow. */
function readSession(s) {
  return { seg: s.segId, finished: s.finished, phase: s.state, kind: s.kind, total: s.totalMs, end: s.state === 'running' ? s.endsAt : null,
    left: s.totalMs === null ? null : Math.max(0, s.totalMs - s.bankedMs) };
}
/** How the desk shows a block of its own, and the first moment it can have run out there. */
const sight = (desk, now) => ({ end: desk.end, left: desk.left, due: desk.end || now + desk.left * 1000 });
/** The desk's sum, and the counted mirrored blocks it leaves out of it. */
const tally = desk => ({ base: desk.earned, rows: desk.ended.filter(row => row.counted).map(({ id, end, credit }) => ({ id, end, credit })) });
/**
 * The minutes the desk has counted of its own blocks since `was`. A full list forgets its oldest mirrored block, whose
 * minutes then look like the desk's own. A block missing while an older one is still there was not forgotten: a restored
 * desk never had it, nor its minutes.
 */
function earnedSince(desk, was) {
  const oldest = Math.min(...desk.ended.map(row => row.end));
  const forgotten = desk.ended.length < KEPT_ENDED ? [] : was.rows.filter(row => row.end <= oldest && !desk.ended.some(b => b.id === row.id));
  return desk.earned - was.base - forgotten.reduce((sum, row) => sum + row.credit, 0);
}
/** Whether the desk still shows the block it showed as `was`. Without proof it is another one: the desk's blocks have no ID. */
function stillShows(desk, was) {
  if (desk.id !== null || desk.kind !== 'focus' || desk.minutes !== was.credit) return false;
  if (desk.phase === 'running') return was.end ? Math.abs(desk.end - was.end) <= SAME_END : desk.left === was.left && was.left < was.credit * 60;
  // The desk stamps the moment of a pause. The time left then fits only a block with this end.
  return desk.phase === 'paused' && (was.end ? Math.abs(was.end - desk.left * 1000 - desk.trusted) <= SAME_END : desk.left === was.left);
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
/** The minutes this block is known to be worth, or null if the desk has not had it yet. */
const worthOf = (own, k) => own.worth?.seg === k.seg && k.kind === 'focus' ? own.worth.credit : null;
/** Shows this block on the desk as it is now, or waits until the desk can. `worth`: see worthOf. */
function followPlan(k, desk, now, worth) {
  const minutes = Math.min(MAX_MINUTES, Math.max(1, Math.ceil(k.total / MIN), worth ?? 0));
  const leftMs = k.phase === 'running' ? k.end - now : k.left, left = Math.max(1, Math.ceil(leftMs / 1000));
  if (k.phase === 'running' && leftMs <= 0) return quiet(null); // About to finish here.
  if (left > minutes * 60) return quiet(null, k.phase === 'running' ? leftMs - minutes * MIN : null);
  const before = desk.id === k.seg ? desk : desk.ended.find(row => row.id === k.seg);
  if (before?.counted) return quiet(null);
  // Worth the minutes left when the desk first saw it, and as much more as the block grew since.
  const grown = desk.id === k.seg ? Math.max(0, minutes - desk.minutes) : 0;
  const credit = k.kind === 'break' ? 0 : Math.min(minutes, before ? before.credit + grown : worth ?? Math.ceil(left / 60));
  const end = k.phase === 'running' ? Math.floor(k.end) : 0;
  const block = { kind: 'Follow', id: k.seg, end, left, duration: minutes, rest: k.kind === 'break', credit };
  const replace = desk.phase === 'running' && desk.id !== k.seg ? { replace: true } : {};
  // The desk takes at most the minutes left from a new block, but lets a block it has keep its worth.
  // So one that is worth more is first shown whole and paused, then as it is.
  const requests = !before && credit > Math.ceil(left / 60) ? [[{ ...block, end: 0, left: credit * 60, ...replace }], [block]] : [[{ ...block, ...replace }]];
  // A block of the desk's own that ran out unseen is counted there as it makes way.
  const earned = desk.earned + (desk.phase === 'running' && desk.id === null && desk.kind === 'focus' && desk.end <= now ? desk.minutes : 0);
  return { to: 'desk', requests, between: { seg: k.seg, phase: 'paused', mirror: true },
    desk: { phase: k.phase, kind: k.kind, minutes, left, end, id: k.seg, credit, earned }, link: { seg: k.seg, phase: k.phase, minutes, end, mirror: true } };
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
function decideMirror(own, k, desk, now) {
  const { link, refused } = own, worth = worthOf(own, k);
  const ranOut = id => k.finished.includes(id) && !refused?.has(id);
  const late = desk.ended.find(b => !b.counted && ranOut(b.id));
  if (late) return finishPlan(late.id, desk, now, link);
  const countdown = k.phase !== 'idle' && k.left !== null;
  if (desk.id !== null && (desk.id !== k.seg || !countdown)) { // The block it shows is over here.
    if (refused?.has(desk.id)) { // It ran out, but the desk will not count it yet. Only a block that is up may be replaced: it is kept.
      return countdown && desk.phase === 'running' && desk.end <= now ? followPlan(k, desk, now, worth) : quiet(link);
    }
    if (ranOut(desk.id)) {
      const ahead = desk.phase === 'running' ? desk.end - now : 0;
      if (ahead <= 0) return finishPlan(desk.id, desk, now, null);
      if (ahead <= SAME_END) return { ...quiet(link, ahead), hold: true };
      return finishPlan(desk.id, { ...desk, phase: 'paused' }, now, null); // Moved to end now.
    }
    return countdown ? followPlan(k, desk, now, worth) : resetPlan(desk);
  }
  const known = link?.mirror && link.seg === k.seg;
  if (desk.id !== null) {
    const phase = desk.phase === 'running' && desk.end <= now ? 'done' : desk.phase; // Nobody there has ended it yet.
    // A pause made here wins, also without a link. The one that quitting made does not.
    const changed = known ? k.phase !== link.phase : k.phase === 'paused' && phase === 'running';
    if (changed && !(own.away === k.seg && k.phase === 'paused')) return followPlan(k, desk, now, worth);
    if (phase !== k.phase && phase !== 'done') {
      if (phase === 'paused') return { to: 'session', command: { command: 'pause' }, link: { seg: k.seg, phase: 'paused', mirror: true } };
      // Further apart, this side keeps its own time left and the desk is moved to it.
      return { to: 'session', command: { command: 'resume', ...(Math.abs(desk.end - now - k.left) <= SAME_END ? { endsAt: desk.end } : {}) }, link: { seg: k.seg, phase: 'running', mirror: true } };
    }
    const apart = k.phase === 'running' ? Math.abs(k.end - desk.end) : phase === 'done' ? Infinity : Math.abs(k.left - desk.left * 1000);
    if (apart > NEAR || desk.kind !== k.kind) return followPlan(k, desk, now, worth);
    return quiet({ seg: k.seg, phase: k.phase, mirror: true });
  }
  if (!known || !countdown) return null;
  // The mirrored block has left the desk's timer.
  if (desk.phase === 'done') { // It ran out there. This side ends it by itself, unless it was paused or has longer to go.
    return k.phase === link.phase && k.phase === 'running' && k.end - now <= MIN ? quiet(link) : followPlan(k, desk, now, worth);
  }
  if (desk.phase === 'running') return desk.end > now ? startHere(desk) : null; // Reset and started again there.
  return { to: 'session', command: { command: 'reset' }, link: null };
}

// ---------- the desk's own blocks, and older desks ----------
const startHere = desk => ({ to: 'session', link: null, joins: true,
  command: { command: 'start', kind: desk.kind, minutes: desk.minutes, endsAt: desk.end, replace: true } });

/** Ends the desk's own block, whose time is up. Its page does that by itself, so do it only if no page is awake. */
function endPlan(desk, now, link, keep) {
  const wait = desk.end + PAGE_FINISH - now;
  if (wait > 0) return { ...quiet(link, wait), hold: true };
  const today = desk.follows && desk.offset !== null ? dayAt(now, desk.offset) : null, on = today === null ? day(desk.end) : dayAt(desk.end, desk.offset);
  const turn = today !== null && desk.day !== null && desk.day < today && on === today;
  return { to: 'desk', link: keep ? link : null, desk: { ...desk, phase: 'done', left: 0, end: 0, trusted: now, ...(desk.follows && desk.kind === 'focus' ? { earned: desk.earned + desk.minutes } : {}), ...(turn ? { day: today } : {}) }, requests: [[{ kind: 'SampleClock', value: now },
    ...(turn ? [{ kind: 'NextDay', value: today }] : []), timerEdit('Finish', desk, 0, 0, desk.kind === 'focus' ? on : '')]] };
}

/** Starts the desk so that it ends with the session, or null when it cannot show that end. `ours`: a paused desk block was linked. */
function startPlan(k, desk, now, ours, worth) {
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
  if (desk.follows) return followPlan(k, desk, now, worth);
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
  const { seen } = own, worth = worthOf(own, k);
  let link = own.link?.mirror ? null : own.link;
  const dChanged = deskKey(desk) !== seen;
  let ours = null; // The link of a paused desk block that may be carried on or replaced.

  const over = link && (k.seg !== link.seg || k.phase === 'idle');
  // A block the desk owns is worth its minutes once its time is up, whatever happened here.
  if (link && desk.phase === 'running' && ((desk.end <= now && (desk.follows || link.owned)) || (over && desk.end === link.end && k.finished.includes(link.seg)))) {
    return endPlan(desk, now, link, !over);
  }
  if (over) {
    // Reset, stopped or skipped here. After a relaunch the desk may have moved on to something else.
    const same = !own.was || own.was === deskKey(desk);
    if (same && desk.follows && desk.phase === 'paused' && desk.kind === 'focus' && k.finished.includes(link.seg)) {
      // Resumed and finished here, which the desk could not show. It is mirrored for a moment, whole, to be counted.
      if (own.refused?.has(link.seg)) return quiet(link);
      const { minutes } = desk, plan = finishPlan(link.seg, { ...desk, id: link.seg, credit: minutes }, now, null);
      return { ...plan, requests: [[{ kind: 'Follow', id: link.seg, end: 0, left: minutes * 60, duration: minutes, rest: false, credit: minutes }], ...plan.requests] };
    }
    if (same && !k.finished.includes(link.seg) && (desk.phase === 'running' || desk.phase === 'paused')) return resetPlan(desk);
    link = null;
  }
  if (link && own.away === k.seg && k.phase === 'paused' && link.phase === 'running' && desk.phase === 'running') return startHere(desk); // The desk went on while this app was closed.
  // Paused and resumed here while the desk was closed: from now on the desk mirrors it.
  if (link && desk.follows && !dChanged && k.phase === link.phase && (k.phase === 'running' ? desk.phase === 'running' && Math.abs(k.end - desk.end) > SAME_END
    : desk.phase === 'paused' && Math.abs(k.left - desk.left * 1000) > SAME_END)) return followPlan(k, desk, now, worth);

  if (link) {
    if (k.phase !== link.phase) { // Changed here. This side wins even if the desk changed too.
      if (k.phase === 'paused') {
        if (desk.phase === 'running') {
          // The desk has moved on to another block, which this pause was not meant for: leave both alone.
          if (desk.follows && link.owned && own.worth?.seg === k.seg && own.worth.base === null) return quiet(null);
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
      return !desk.follows ? quiet(null) : over > 0 ? quiet(null, over) : followPlan(k, desk, now, worth);
    }
    return startPlan(k, desk, now, !!ours, worth) ?? quiet(ours, nextJoin(k, now));
  }
  // Both paused at the same point, such as after a relaunch: the same block.
  if (k.phase === 'paused' && desk.phase === 'paused' && k.kind === desk.kind && k.left !== null && Math.abs(k.left - desk.left * 1000) <= SAME_END) {
    return quiet({ seg: k.seg, phase: 'paused', minutes: desk.minutes, end: 0 });
  }
  if (desk.follows && k.phase === 'paused' && k.left !== null && (desk.phase === 'idle' || desk.phase === 'done')) return followPlan(k, desk, now, worth);
  if (k.phase === 'paused' && seen === null) return quiet(null); // First contact: a block paused here is not swept away.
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

/** What the last run of this app left behind, or nothing if it cannot be read. */
function recall(file, fs) {
  const none = { seg: null, phase: null, link: null, seen: null, worth: null };
  if (!file) return none;
  try {
    const { seg, phase, link, seen, worth } = JSON.parse(fs.readFileSync(file, 'utf8')), text = v => typeof v === 'string';
    const whole = v => Number.isSafeInteger(v) && v >= 0;
    if (!text(seg) || !text(phase)) return none;
    return { seg, phase, seen: text(seen) ? seen : null,
      link: link && text(link.seg) && ['running', 'paused'].includes(link.phase) && (link.mirror === true || (whole(link.minutes) && Number.isFinite(link.end))) ? link : null,
      // Kitestring 1.1.0 saved no `base` at all. It stays undefined until the desk has been seen: see weigh.
      worth: worth && text(worth.seg) && whole(worth.credit) && worth.credit <= MAX_MINUTES ? { seg: worth.seg, credit: worth.credit, base: 'base' in worth ? null : undefined,
        ...(Number.isSafeInteger(worth.base) && [worth.end, worth.left, worth.due].every(whole) ? { base: worth.base, end: worth.end, left: worth.left, due: worth.due,
          rows: Array.isArray(worth.rows) ? worth.rows.filter(row => row && text(row.id) && whole(row.end) && whole(row.credit)).slice(0, 64) : [] } : {}) } : null };
  } catch { return none; }
}

// ---------- the running bridge ----------
/**
 * `request(command)` runs a timer command in the page and resolves { ok, reason?, session }.
 * `onStatus` hears 'off', 'waiting' (the desk app is not reachable), 'connected', or 'limited':
 * Quillperch has Kitestring switched off, and so takes only the lengths an older desk knows, or nothing at all.
 */
function createPixelSync({ file, request, onStatus = () => {}, now = Date.now, uid = process.getuid?.(), fs = nodeFs,
  memory = null, retryMs = 2000, timeoutMs = 3000, log = console.error }) {
  let run = null; // Everything that belongs to one enabled period.
  let session = null;
  let away = null; // The segment that quitting paused, until something happens to it here.
  let met = false; // A page has published its session since the launch or the last reload.
  let status = 'off';
  const kept = recall(memory, fs); // { seg, phase, link, seen, worth } as last known.
  let written = JSON.stringify(kept);
  function save() {
    if (run) Object.assign(kept, { link: run.link, seen: run.seen ?? run.was, worth: run.worth }); // `was`: the desk has not been met yet.
    const text = JSON.stringify(kept);
    if (!memory || text === written) return;
    written = text;
    try { fs.writeFileSync(`${memory}.new`, text, { mode: 0o600 }); fs.renameSync(`${memory}.new`, memory); } catch (error) { log(`Quillperch sync cannot save its place: ${error.code}`); }
  }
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

  /**
   * 'follow', or what a desk with Kitestring off in its Connections says: 'shut' (it lists `timer-off`: nothing may pass)
   * or 'limited' (Quillperch 0.28, which lists nothing). 'old' is a desk from before mirroring: no list, or no status at all.
   */
  async function readMode(own) {
    try { const { features } = await call(own, 'GET', '/status'); return !Array.isArray(features) ? 'old' : features.includes('timer-off') ? 'shut' : features.includes('follow') ? 'follow' : 'limited'; }
    catch (error) { if (error.status !== 404) throw error; return 'old'; }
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
    for (const [i, edits] of plan.requests.entries()) {
      revision = revisionOf(await call(own, 'POST', revision > 0n ? `/ops?base=${revision}` : '/ops', edits));
      if (plan.between && i < plan.requests.length - 1) own.link = plan.between; // If the next one fails, this is where things stand.
    }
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
    if (result.ok && plan.joins) own.link = { seg: session.segId, phase: 'running', minutes: before.minutes, end: before.end, owned: true };
    return true;
  }
  /** The desk refused this same edit three times and neither side has changed since. */
  const gaveUp = (own, plan) => !!own.stuck && own.stuck.revision === own.revision && own.stuck.session === session
    && own.stuck.phase === plan.desk.phase && own.stuck.minutes === plan.desk.minutes;
  /**
   * Learns what the block here still adds to the desk: its minutes in full, or nothing once the desk has counted it.
   * A mirrored block has its ID there. A block of the desk's own has none, and by the time the two sides meet again the
   * desk may show something else. It was counted there if the desk's sum has grown by its minutes since it was last
   * seen, and it can have run out by now. `base` is that sum, or null once the desk can no longer count it.
   * `rows` are the counted mirrored blocks it held then.
   */
  function weigh(own, k) {
    const { desk, link } = own, first = own.first;
    own.first = false;
    if (!desk.follows) return;
    // Saved by 1.1.0: weighed afresh if the desk is as it was left, else the desk can no longer count it.
    if (own.worth && own.worth.base === undefined) own.worth = link && !link.mirror && own.was === deskKey(desk) ? null : { ...own.worth, base: null };
    if (k.kind === 'focus') {
      if (desk.id === k.seg) { own.worth = { seg: k.seg, credit: desk.credit, base: null }; return; }
      if (link && !link.mirror && link.seg === k.seg) {
        if (desk.phase === 'done' && desk.minutes === link.minutes) { own.worth = { seg: k.seg, credit: 0, base: null }; return; } // The desk has counted it.
        if (own.worth?.seg !== k.seg) own.worth = { seg: k.seg, credit: link.minutes, ...tally(desk), ...sight(desk, now()) };
      }
    }
    const { worth } = own;
    if (!worth || worth.base === null || (worth.seg !== k.seg && !k.finished.includes(worth.seg))) return;
    // Resumed at another moment on each side, the two run apart. The desk counts its one as it makes way.
    if (!link && desk.id === null && desk.kind === 'focus' && desk.minutes === worth.credit && desk.phase === 'running' && desk.end <= now()
      && desk.left < worth.credit * 60 && k.seg === worth.seg && k.phase !== 'idle') { own.worth = { seg: worth.seg, credit: 0, base: null }; return; }
    // A state this side made or has dealt with needs no proof. A pause made here is not stamped, for one.
    const dealt = link && !link.mirror && link.seg === worth.seg && own.seen === deskKey(desk) && ['running', 'paused'].includes(desk.phase);
    if (dealt || stillShows(desk, worth)) {
      // Back after the sync was off, with the same block on both sides.
      if (first && !link) own.link = { seg: worth.seg, phase: worth.end ? 'running' : 'paused', minutes: worth.credit, end: worth.end, owned: true };
      own.worth = { ...worth, ...tally(desk), ...sight(desk, now()) };
      return;
    }
    const ready = now() >= worth.due, alike = desk.id === null && desk.kind === 'focus' && desk.minutes === worth.credit;
    const other = !alike || desk.phase === 'idle' || (desk.phase === 'running' && desk.left === worth.credit * 60); // Reset, or started afresh.
    // The last block that ran out there may be one of another length. Once the desk is reset, its sum cannot tell which one ran.
    const theirs = !alike && desk.id === null && desk.kind === 'focus' && desk.phase === 'done' ? desk.minutes : 0;
    if (ready && earnedSince(desk, worth) - theirs >= worth.credit) own.worth = { seg: worth.seg, credit: 0, base: null };
    else if (other) own.worth = { seg: worth.seg, credit: worth.credit, base: null };
    else if (!ready) own.worth = { ...worth, ...tally(desk) }; // Minutes from elsewhere.
  }
  /** Runs passes until both sides agree. One at a time; a change during a pass asks for another. */
  async function step(own) {
    if (own !== run) return;
    if (own.busy) { own.again = true; return; }
    own.busy = true;
    clearTimeout(own.timer);
    try {
      for (let pass = 0; pass < 12 && own === run && own.online && own.desk && session; pass++) {
        own.again = false;
        if (own.refusedAt !== own.revision) own.refused.clear(); // The desk changed: it may count now.
        const k = readSession(session);
        weigh(own, k);
        const plan = decide(own, k, own.desk, now());
        if (!plan.hold) own.was = null;
        if (plan.to === 'desk') {
          if (gaveUp(own, plan)) { // Only a later length is still worth a timer.
            const wait = k.phase === 'running' && k.end !== null && !own.follows ? nextJoin(k, now()) : null;
            if (wait !== null) later(own, wait);
            return;
          }
          const { revision } = own, from = session, { again } = own;
          own.shut = await readMode(own) === 'shut'; // Switched off since the last answer: this edit may not go.
          if (own !== run) return;
          if (own.shut) throw new DeskError('switched off');
          if (own.revision !== revision || session !== from || own.again !== again) continue; // Worked out from what has changed meanwhile.
          const tried = { revision: own.revision, session, phase: plan.desk.phase, minutes: plan.desk.minutes };
          try { await sendDesk(own, plan); } catch (error) {
            if (own !== run) return;
            // Refused edits mean the desk moved on or its clock is on hold: read it again and try twice more.
            if (error.status === undefined) throw error;
            if (error.status !== 409 && ++own.failures >= 3) { // 409: a tap came first, so nothing was refused.
              own.failures = 0;
              if (plan.finish) { own.refused.add(plan.finish); own.refusedAt = own.revision; } else own.stuck = tried;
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
    } finally { own.busy = false; if (own === run) save(); if (own === run && own.again && own.online) { own.again = false; void step(own); } }
  }
  function later(own, ms) {
    clearTimeout(own.timer);
    own.timer = setTimeout(() => void step(own), Math.min(Math.max(1, Math.ceil(ms)), 3_600_000));
    own.timer.unref?.();
  }
  async function follow(own) {
    let complained = false;
    while (own === run) {
      let limited = false;
      own.shut = false;
      own.poll = new AbortController();
      try {
        if (!trustedSocket()) throw new DeskError('not running');
        const mode = await readMode(own);
        own.follows = mode === 'follow';
        limited = mode === 'limited' || mode === 'shut';
        if (own !== run) return;
        if (limited) setStatus('limited');
        if (mode === 'shut') { own.shut = true; throw new DeskError('switched off'); }
        await readState(own);
        if (own !== run) return;
        own.online = true; complained = false;
        setStatus(limited ? 'limited' : 'connected');
        await step(own);
        while (own === run && own.online) {
          const after = own.revision;
          const next = revisionOf(await call(own, 'GET', `/changes?after=${after}`, undefined, 35_000));
          if (own !== run) return;
          // Switching Kitestring on or off in Quillperch does not change the desk, so ask each time the wait ends, and start over.
          if (await readMode(own) !== mode) break;
          if (own !== run) return;
          if (next === after) continue;
          await readState(own, next < after); // A restored desk may count from a lower number again.
          void step(own);
        }
      } catch (error) {
        if (own !== run) return;
        if (!own.shut && (own.online || error.message !== 'not running')) { if (!complained) log(`Quillperch sync is waiting: ${error.message}`); complained = true; }
        limited = own.shut || (limited && error.message === 'unreadable timer'); // A length such as 37 minutes, left from when Kitestring was on there.
      }
      if (own !== run) return;
      own.online = false; own.revision = 0n; own.stuck = null; own.refused.clear();
      clearTimeout(own.timer);
      setStatus(limited ? 'limited' : 'waiting');
      await sleep(own, retryMs);
    }
  }
  function stop() {
    const old = run;
    if (old) save();
    run = null;
    if (old) { clearTimeout(old.timer); old.abort.abort(); }
    setStatus('off');
  }
  return {
    enable(on) {
      if (on === !!run) return;
      if (!on) { stop(); Object.assign(kept, { link: null, seen: null }); return save(); } // Switched off: next time only a block that is still the same is joined.
      run = { abort: new AbortController(), link: kept.link, seen: null, was: kept.link ? kept.seen : null, worth: kept.worth, first: true, away, desk: null, follows: false, refused: new Set(), refusedAt: 0n, revision: 0n, online: false, busy: false, again: false, failures: 0, stuck: null, timer: null };
      setStatus('waiting');
      void follow(run);
    },
    /** The page published a new session. */
    session(next) {
      if (next) {
        const { segId: seg, state: phase } = next;
        if (!met) away = kept.seg === seg && kept.phase === 'running' && phase === 'paused' ? seg : null;
        else if (seg !== away || phase !== 'paused') away = null;
        Object.assign(kept, { seg, phase });
      }
      met = !!next;
      session = next;
      if (run) { run.away = away; void step(run); } else save();
    },
    status: () => status,
    stop,
  };
}

const validPixelStatus = value => ['off', 'waiting', 'limited', 'connected'].includes(value);

module.exports = { readDesk, readSession, deskKey, decide, createPixelSync, validPixelStatus };
