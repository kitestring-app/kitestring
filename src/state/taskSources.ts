import { canWriteClockStore } from "../lib/store";
import { addTask, tasks, type Task, type TaskSource } from "./tasks";
import { timerHydrationReady } from "./timer";

// Tasks brought in from Todoist and Apple Reminders. Finishing one here ticks it off there; nothing else goes back.

type Found = { id: string; title: string };
const keyOf = ({ app, id }: TaskSource) => `${app}:${id}`;

export function notImported(app: TaskSource["app"], found: readonly Found[], all: readonly Task[]): Found[] {
  // A task that was finished and sent back can return: a repeating one comes round again under the same id.
  const here = new Set(all.flatMap(t => t.source && !(t.done && t.source.sent) ? [keyOf(t.source)] : []));
  return found.filter(row => !here.has(keyOf({ app, id: row.id })));
}
export function importTasks(app: TaskSource["app"], found: readonly Found[]) {
  for (const { id, title } of notImported(app, found, tasks.get())) addTask({ title, source: { app, id } });
}

const SETTLE = 10_000; // Time to take back a wrong tick before the other app hears of it.
const RETRY = 5 * 60_000;

/** Mac app only, and only in the page that owns the timer, so one tick is sent once. */
export async function connectTaskSources() {
  const bridge = typeof window === "undefined" ? undefined : window.desktop;
  if (!bridge?.connectionAction || bridge.mini) return () => {};
  await timerHydrationReady;
  while (!canWriteClockStore("timer")) await new Promise(resolve => setTimeout(resolve, 100));
  // Kept apart from the list, so clearing finished tasks right after a tick does not lose it.
  const waiting = new Map<string, { task: string; source: TaskSource }>();
  let timer: ReturnType<typeof setTimeout> | undefined, sending = false;
  const later = (ms: number) => { timer ??= setTimeout(() => { timer = undefined; void send(); }, ms); };
  const notice = () => {
    let fresh = false;
    for (const t of tasks.get()) if (t.done && t.source && !t.source.sent && !waiting.has(t.id)) { waiting.set(t.id, { task: t.id, source: t.source }); fresh = true; }
    if (fresh && !sending) { clearTimeout(timer); timer = undefined; later(SETTLE); }
  };
  async function send() {
    sending = true;
    let failed = false;
    const batch = [...waiting.values()];
    for (const { task, source } of batch) {
      const now = tasks.get().find(t => t.id === task);
      if (now && (!now.done || now.source?.sent)) { waiting.delete(task); continue; }
      const result = await bridge!.connectionAction!(source.app === "todoist" ? "todoist-done" : "reminders-done", source.id).catch(() => null);
      if (!result?.state) { failed = true; continue; }
      waiting.delete(task);
      if (result.state === "sent") tasks.set(all => all.map(t => t.id === task && t.source ? { ...t, source: { ...t.source, sent: true as const } } : t));
    }
    sending = false;
    if (failed) later(RETRY);
    else if (waiting.size) later(SETTLE); // Ticked while the others were on their way.
  }
  const off = tasks.subscribe(notice);
  notice();
  return () => { off(); clearTimeout(timer); };
}
