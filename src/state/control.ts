import { canWriteClockStore, createStore } from "../lib/store";
import { intent, updateIntent } from "./intent";
import { sanitizeSettings, settings, settingsUpdate } from "./settings";
import { dayKey, focusRecordDays, startOfDay, stats } from "./stats";
import { addTask, currentTask, focusPick, tasks, toggleTaskGroup } from "./tasks";
import { HARD_MODE_MESSAGE, hardModeLocked, resumeOutsideBlock, runCliTimer, runTimerCommand, startOutsideBlock, timer, timerActions, timerHydrationReady, totalMs } from "./timer";

// The page's half of the Mac app's outside interface (desktop/control.cjs) and of the Quillperch sync
// (desktop/pixel-sync.cjs). Commands use the buttons' own functions, so every timer rule still applies.

/** Read from the saved history, so it holds across a relaunch and for several blocks that end while the desk is closed. */
function lastFinished() {
  const { chunks } = stats.get(), ids: string[] = [];
  for (let i = chunks.length - 1; i >= 0 && ids.length < 16; i--) {
    const { completed, segId } = chunks[i];
    if (completed && segId && !ids.includes(segId)) ids.push(segId);
  }
  return ids;
}

/** The session as the socket reports it. Changes only when something happened, never with the clock. */
export function controlSession(): DesktopControlSession {
  const s = timer.get(), total = totalMs(s), task = currentTask(tasks.get());
  return {
    segId: s.segId,
    kind: s.segment === "focus" ? "focus" : "break",
    segment: s.segment,
    state: s.startedAt !== null ? "running" : s.elapsedBefore > 0 ? "paused" : "idle",
    totalMs: total,
    endsAt: s.startedAt === null || total === null ? null : s.startedAt + total - s.elapsedBefore,
    startedAt: s.startedAt,
    bankedMs: s.elapsedBefore,
    finished: lastFinished(),
    hardLocked: hardModeLocked(s),
    mode: settings.get().timer.mode,
    task: task ? { id: task.id, title: task.title.slice(0, 500) } : null,
  };
}

const refuse = (reason: string, message: string): DesktopControlOutcome => ({ ok: false, reason, message });
const invalid = () => refuse("invalid-command", "Invalid command or value.");
const only = (command: DesktopControlCommand, ...fields: string[]) => Object.keys(command).every(k => k === "command" || fields.includes(k));

function savedLengths(): DesktopLengths {
  const { lengths, longEvery } = settings.get().timer;
  return { focus: lengths.pomodoro, break: lengths.short, longBreak: lengths.long, rounds: longEvery };
}

// Project the allowed fields explicitly, even for reads. Never spread a caller's object into settings.
function timerSettings(): DesktopTimerSettings {
  const { autoRun, countdownRepeat, hardMode, display, ticking, tickStyle, tickVolume, alertVolume } = settings.get().timer;
  return { autoRun, countdownRepeat, hardMode, display, ticking, tickStyle, tickVolume, alertVolume };
}

async function execute(command: DesktopControlCommand): Promise<DesktopControlOutcome> {
  const s = timer.get();
  switch (command.command) {
    case "open":
    case "quit": // The main process calls app.quit() after the socket reply. Its flush guard banks the time.
      return only(command) ? { ok: true } : invalid();
    case "lengths":
      return only(command) ? { ok: true, lengths: savedLengths() } : invalid();
    case "set-lengths": {
      const { command: _action, ...patch } = command;
      if (!only(command, "focus", "break", "longBreak", "rounds") || !Object.keys(patch).length || !Object.values(patch).every(Number.isInteger)) return invalid();
      const { focus, break: short, longBreak: long, rounds: longEvery } = { ...savedLengths(), ...patch };
      const lengths = { ...settings.get().timer.lengths, pomodoro: focus, short, long };
      const checked = sanitizeSettings({ timer: { lengths, longEvery } }).timer;
      if (checked.longEvery !== longEvery || checked.lengths.pomodoro !== focus || checked.lengths.short !== short || checked.lengths.long !== long) return invalid();
      settingsUpdate("timer", { lengths, longEvery });
      return { ok: true, lengths: savedLengths() };
    }
    case "settings": {
      const allowed = timerSettings();
      if (only(command)) return { ok: true, settings: allowed };
      const { name, value } = command;
      if (!only(command, "name", "value") || typeof name !== "string" || !Object.hasOwn(allowed, name)) return invalid();
      const key = name as keyof DesktopTimerSettings;
      if ("value" in command) {
        if (sanitizeSettings({ timer: { [key]: value } }).timer[key] !== value) return invalid();
        if (key === "hardMode" && value === false && hardModeLocked(s)) return refuse("hard-mode", HARD_MODE_MESSAGE);
        settingsUpdate("timer", { [key]: value });
      }
      return { ok: true, settings: { [key]: settings.get().timer[key] } };
    }
    case "list-tasks": {
      if (!only(command)) return invalid();
      const all = tasks.get(), current = currentTask(all);
      return { ok: true, tasks: all.filter(t => !t.done).map(t => ({ id: t.id, title: t.title.slice(0, 500), current: t === current })) };
    }
    case "pick-task": {
      if (!only(command, "task") || typeof command.task !== "string" || command.task.length > 500 || !command.task.trim()) return invalid();
      const wanted = command.task.trim(), open = tasks.get().filter(t => !t.done);
      const matches = /^\d+$/.test(wanted) ? [open[Number(wanted) - 1]] : open.filter(t => t.title.trim() === wanted);
      if (!matches[0]) return refuse("no-task", "No open task has that number or name.");
      if (matches.length > 1) return refuse("no-task", "More than one open task has that name. Pick by number.");
      focusPick.set(matches[0].id);
      return { ok: true, taskId: matches[0].id };
    }
    case "stats-today": {
      if (!only(command)) return invalid();
      const data = stats.get(), now = Date.now(), from = startOfDay(now);
      const ms = focusRecordDays(data, now).get(dayKey(now))?.focusMs ?? 0;
      const blocks = new Set(data.chunks.filter(c => c.kind === "focus" && c.completed && c.start + c.ms >= from && c.start + c.ms <= now)
        .map(c => c.segId ?? c.id)).size;
      return { ok: true, stats: { minutes: Math.floor(ms / 60_000), blocks } };
    }
    case "start":
      if (command.kind !== undefined && command.minutes !== undefined) return startOutsideBlock(command.kind, command.minutes, command);
      if (s.startedAt !== null) return refuse("already-running", "The timer is already running.");
      // An ended block still waiting for its answer: the Start button there means "continue focus", not the break the session shows.
      if (s.boundary) return refuse("unavailable", "The last block is waiting for an answer in Kitestring. Choose there, or start a block with a length.");
      await timerActions.start();
      return timer.get().startedAt !== null ? { ok: true } : refuse("stale-segment", "The block just changed. Try again.");
    case "resume":
      return resumeOutsideBlock(command.endsAt);
    case "pause": {
      if (s.startedAt === null) return refuse("not-running", "The timer is not running.");
      const result = await runTimerCommand("pause");
      return !result.ok || timer.get().startedAt === null ? result : refuse("stale-segment", "The block just changed. Try again.");
    }
    case "stop":
    case "skip":
    case "reset":
      if (command.command === "stop" && s.startedAt === null && s.elapsedBefore === 0) return refuse("not-running", "There is no block to stop.");
      return runTimerCommand(command.command);
    case "add-task": {
      const title = command.title.replace(/\p{Cc}+/gu, " ").trim().slice(0, 200);
      return title ? { ok: true, taskId: addTask({ title }) } : refuse("invalid-command", "Enter a task title.");
    }
    case "complete-task": {
      const all = tasks.get(), wanted = command.task;
      const byId = all.find(t => t.id === wanted);
      const matches = wanted === undefined ? [currentTask(all)].filter(t => t !== undefined) : byId ? [byId] : all.filter(t => !t.done && t.title.trim() === wanted.trim());
      if (matches.length === 0) return refuse("no-task", wanted === undefined ? "There is no open task." : "No open task has that name.");
      if (matches.length > 1) return refuse("no-task", "More than one open task has that name.");
      const task = matches[0];
      if (!task.done) toggleTaskGroup(task.id); // The same as ticking its box.
      return { ok: true, taskId: task.id };
    }
    case "set-action": {
      const action = command.action.replace(/\p{Cc}+/gu, " ").trim();
      if (!only(command, "action") || action.length > 500) return invalid();
      await intent.ready;
      if (action !== intent.get().action) updateIntent({ action });
      return { ok: true };
    }
    case "kindle": {
      if (command.on !== undefined) pixelSync.set({ enabled: command.on });
      await applied;
      // Give a desk that is open a moment to answer, so the reply is the settled state.
      for (let i = 0; command.on && i < 20 && status === "waiting"; i++) await new Promise(resolve => setTimeout(resolve, 50));
      return { ok: true, kindle: { on: status !== "off", status } };
    }
    default: return invalid();
  }
}

/** Everything from outside the app comes in here: the socket, the desk sync and the loopback timer API. */
export async function runControlCommand(command: DesktopControlCommand | DesktopCliRequest): Promise<DesktopControlResult | DesktopCliResult> {
  if ("cli" in command) return runCliTimer(command.cli, command.expires);
  await timerHydrationReady;
  const outcome = canWriteClockStore("timer") ? await execute(command) : refuse("unavailable", "Kitestring is not ready yet. Try again.");
  return { ...outcome, session: controlSession() };
}

/** Publishes the session and answers commands once this page owns the timer. No-op on the web and in the floating timer. */
export async function connectControl() {
  const bridge = typeof window === "undefined" ? undefined : window.desktop;
  if (!bridge?.publishControlSession || !bridge.onControlRequest || bridge.mini) return () => {};
  await timerHydrationReady;
  while (!canWriteClockStore("timer")) await new Promise(resolve => setTimeout(resolve, 100));
  let previous = "", queued = false;
  const publish = () => {
    queued = false;
    const session = controlSession(), key = JSON.stringify(session);
    if (key === previous) return;
    previous = key;
    bridge.publishControlSession!(session);
  };
  // One button may write the store several times; only the result goes out.
  const changed = () => { if (!queued) { queued = true; queueMicrotask(publish); } };
  const off = [timer, tasks, focusPick, settings].map(store => store.subscribe(changed));
  off.push(bridge.onControlRequest(runControlCommand));
  publish();
  return () => off.forEach(fn => fn());
}

/** Mac app only, and only for this Mac: never synced, exported or imported. null, which means off,
 *  until the user chooses. */
export const pixelSync = createStore<{ enabled: boolean | null }>("pixelSync", { enabled: null }, stored => {
  const enabled = (stored as { enabled?: unknown } | null)?.enabled;
  return { enabled: typeof enabled === "boolean" ? enabled : null };
});

let status: PixelSyncStatus = "off";
let applied: Promise<void> = Promise.resolve(); // Settles once the main process has the latest choice.
const listeners = new Set<() => void>();
export const pixelSyncStatus = {
  get: () => status,
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
};
function setStatus(next: PixelSyncStatus | null) {
  if (next === null || next === status) return;
  status = next;
  listeners.forEach(fn => fn());
}

export async function connectPixelSync() {
  const bridge = typeof window === "undefined" ? undefined : window.desktop;
  if (!bridge?.setPixelSync || bridge.mini) return () => {};
  await pixelSync.ready;
  const offStatus = bridge.onPixelSyncStatus?.(setStatus);
  let sent: boolean | null | undefined;
  const sync = () => {
    const { enabled } = pixelSync.get();
    if (enabled === sent) return;
    sent = enabled;
    applied = bridge.setPixelSync!(enabled).then(setStatus, () => { sent = undefined; });
  };
  const off = pixelSync.subscribe(sync);
  sync();
  return () => { off(); offStatus?.(); };
}
