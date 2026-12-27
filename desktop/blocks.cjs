// Turns the page's block reports into events for the opt-in connections: webhook, Focus shortcuts, calendar.
// Nothing here talks to anything outside the app.
const isObj = value => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length <= max;
const time = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const orNull = check => value => value === null || check(value);
const exactly = (value, fields) => isObj(value) && Object.keys(value).length === Object.keys(fields).length &&
  Object.keys(fields).every(key => Object.hasOwn(value, key) && fields[key](value[key]));

const segment = v => ['focus', 'short', 'long'].includes(v);
const LAST = {
  segId: v => text(v, 128) && v.length > 0, segment, completed: v => typeof v === 'boolean', ms: time,
  stretches: v => Array.isArray(v) && v.length <= 100 && v.every(s => exactly(s, { start: time, end: time }) && s.end >= s.start),
  tasks: v => Array.isArray(v) && v.length <= 20 && v.every(t => text(t, 500)),
};
const REPORT = {
  segId: LAST.segId, segment, state: v => ['running', 'paused', 'idle'].includes(v), totalMs: orNull(time), endsAt: orNull(time), bankedMs: time,
  task: orNull(v => text(v, 500)), action: orNull(v => text(v, 500)), last: orNull(v => exactly(v, LAST)),
};
const validReport = value => exactly(value, REPORT);

function createBlocks({ now = Date.now } = {}) {
  let current = null;
  const listeners = new Set();
  const about = report => ({ segId: report.segId, segment: report.segment, totalMs: report.totalMs, task: report.task, action: report.action });
  const began = report => ({ type: report.bankedMs > 0 ? 'resumed' : 'started', at: now(), ...about(report) });
  function ended(before, after) {
    const done = after.last?.segId === before.segId ? after.last : null;
    return { ...about(before), type: done?.completed ? 'finished' : 'stopped', at: done?.stretches.at(-1)?.end ?? now(),
      ms: done?.ms ?? 0, stretches: done?.stretches ?? [], tasks: done?.tasks ?? [] };
  }
  return {
    current: () => current,
    /** `listener(events, report)`. The first report after a launch only says how things stand, so it has no events. */
    listen(listener) { listeners.add(listener); },
    update(next) {
      if (!validReport(next)) return false;
      const before = current, events = [];
      current = next;
      if (before) {
        const same = before.segId === next.segId;
        if (before.state !== 'idle' && (!same || next.state === 'idle')) events.push(ended(before, next));
        if (next.state === 'running' && (!same || before.state !== 'running')) events.push(began(next));
        if (same && before.state === 'running' && next.state === 'paused') events.push({ type: 'paused', at: now(), ...about(next) });
      }
      for (const listener of listeners) listener(events, next);
      return true;
    },
  };
}
module.exports = { validReport, createBlocks };
