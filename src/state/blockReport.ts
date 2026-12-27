import { focusEvents } from "../lib/focusEvents";
import { canWriteClockStore } from "../lib/store";
import { intent } from "./intent";
import { stats, type LoggedChunk } from "./stats";
import { currentTask, focusPick, tasks, type Task } from "./tasks";
import { timer, timerHydrationReady, totalMs } from "./timer";

// How the timer stands, for the Mac app's opt-in connections (desktop/blocks.cjs works out what happened).

const line = (value: string) => value.replace(/\p{Cc}+/gu, " ").trim().slice(0, 500);

/** The block recorded most recently, with its real working times: pauses and time away are left out. */
export function lastBlock(chunks: readonly LoggedChunk[], all: readonly Task[]): DesktopBlockReport["last"] {
  const newest = chunks.findLast(c => !c.away && c.segId);
  if (!newest) return null;
  // A block's pieces sit together at the end of the history, so there is no need to read years of it.
  const own = chunks.slice(-500).filter(c => c.segId === newest.segId && !c.away);
  const titles = new Map(all.map(t => [t.id, line(t.title)]));
  return {
    segId: newest.segId!, segment: newest.segment, completed: own.some(c => c.completed), ms: own.reduce((sum, c) => sum + Math.max(0, c.ms), 0),
    stretches: focusEvents(own.map(c => ({ ...c, kind: "focus" as const })), [], { finishedOnly: false, shortest: 0 }).slice(0, 100).map(({ start, end }) => ({ start, end })),
    tasks: [...new Set(own.map(c => titles.get(c.taskId ?? "")).filter(title => !!title))].slice(0, 20) as string[],
  };
}

export function blockReport(): DesktopBlockReport {
  const s = timer.get(), total = totalMs(s), all = tasks.get();
  return {
    segId: s.segId, segment: s.segment, state: s.startedAt !== null ? "running" : s.elapsedBefore > 0 ? "paused" : "idle",
    totalMs: total, endsAt: s.startedAt === null || total === null ? null : s.startedAt + total - s.elapsedBefore, bankedMs: s.elapsedBefore,
    task: line(currentTask(all)?.title ?? "") || null, action: line(intent.get().action) || null, last: lastBlock(stats.get().chunks, all),
  };
}

/** Mac app only, and only from the page that owns the timer. */
export async function connectBlocks() {
  const bridge = typeof window === "undefined" ? undefined : window.desktop;
  if (!bridge?.publishBlock || bridge.mini) return () => {};
  await Promise.all([timerHydrationReady, intent.ready]);
  while (!canWriteClockStore("timer")) await new Promise(resolve => setTimeout(resolve, 100));
  let previous = "", queued = false;
  const publish = () => {
    queued = false;
    const report = blockReport(), key = JSON.stringify(report);
    if (key !== previous) { previous = key; bridge.publishBlock!(report); }
  };
  // One button may write several stores; only the result goes out.
  const changed = () => { if (!queued) { queued = true; queueMicrotask(publish); } };
  const off = [timer, stats, tasks, focusPick, intent].map(store => store.subscribe(changed));
  publish();
  return () => off.forEach(fn => fn());
}
