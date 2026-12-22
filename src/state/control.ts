import { canWriteClockStore, createStore } from "../lib/store";
import { settings } from "./settings";
import { stats } from "./stats";
import { addTask, currentTask, focusPick, tasks, toggleTaskGroup } from "./tasks";
import { hardModeLocked, resumeOutsideBlock, runCliTimer, runTimerCommand, startOutsideBlock, timer, timerActions, timerHydrationReady, totalMs, type OutsideResult } from "./timer";

// The page's half of the Mac app's outside interface (desktop/control.cjs) and of the Pixel Companion sync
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

type Outcome = OutsideResult | { ok: true; taskId?: string; kindle?: { on: boolean; status: PixelSyncStatus } } | { ok: false; reason: string; message: string };
const refuse = (reason: string, message: string): Outcome => ({ ok: false, reason, message });

async function execute(command: DesktopControlCommand): Promise<Outcome> {
  const s = timer.get();
  switch (command.command) {
    case "start":
      if (command.kind !== undefined && command.minutes !== undefined) return startOutsideBlock(command.kind, command.minutes, command);
      if (s.startedAt !== null) return refuse("already-running", "The timer is already running.");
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
    case "kindle": {
      if (command.on !== undefined) pixelSync.set({ enabled: command.on });
      await applied;
      // Give a desk that is open a moment to answer, so the reply is the settled state.
      for (let i = 0; command.on && i < 20 && status === "waiting"; i++) await new Promise(resolve => setTimeout(resolve, 50));
      return { ok: true, kindle: { on: status !== "off", status } };
    }
  }
}

/** Everything from outside the app comes in here: the socket, the desk sync and the loopback timer API. */
export async function runControlCommand(command: DesktopControlCommand | DesktopCliRequest): Promise<DesktopControlResult | DesktopCliResult> {
  if ("cli" in command) return runCliTimer(command.cli, command.expires);
  await timerHydrationReady;
  const outcome = canWriteClockStore("timer") ? await execute(command) : refuse("unavailable", "Kitestring is not ready yet. Try again.");
  return { ...outcome, session: controlSession() } as DesktopControlResult;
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

/** Mac app only, and only for this Mac: never synced, exported or imported. null until the user chooses; the main process
 *  then turns it on if Pixel Companion is on this Mac. */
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
