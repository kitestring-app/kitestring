import { canWriteClockStore, createStore } from "../lib/store";
import { addTask, isTaskSource, tasks, type Task, type TaskSource } from "./tasks";
import { timerHydrationReady } from "./timer";

// Tasks brought in from Todoist and Apple Reminders. Finishing one here ticks it off there; nothing else goes back.

type Found = { id: string; title: string };
const keyOf = ({ app, id }: Pick<TaskSource, "app" | "id">) => `${app}:${id}`;

export function notImported(app: TaskSource["app"], found: readonly Found[], all: readonly Task[], unsent: readonly Finished[] = finishedElsewhere.get()): Found[] {
  // A task that was finished and sent back can return: a repeating one comes round again under the same id.
  const here = new Set(all.flatMap(t => t.source && !(t.done && t.source.sent) ? [keyOf(t.source)] : []));
  for (const { source } of unsent) here.add(keyOf(source)); // Finished and cleared here, but still open over there.
  return found.filter(row => !here.has(keyOf({ app, id: row.id })));
}
export function importTasks(app: TaskSource["app"], found: readonly Found[]) {
  for (const { id, title } of notImported(app, found, tasks.get())) addTask({ title, source: { app, id, key: crypto.randomUUID() } });
}

type Finished = { task: string; source: TaskSource };
/** Ticks the other app has not heard of yet. Kept apart from the list, and saved on this device only, so clearing finished tasks or quitting does not lose one. */
export const finishedElsewhere = createStore<Finished[]>("taskSourcesDone", [], value => Array.isArray(value)
  ? value.filter((row): row is Finished => typeof row?.task === "string" && isTaskSource(row.source)) : []);

const SETTLE = 10_000; // Time to take back a wrong tick before the other app hears of it.
const RETRY = 5 * 60_000;

/** Mac app only, and only in the page that owns the timer, so one tick is sent once. */
export async function connectTaskSources() {
  const bridge = typeof window === "undefined" ? undefined : window.desktop;
  if (!bridge?.connectionAction || bridge.mini) return () => {};
  await timerHydrationReady;
  while (!canWriteClockStore("timer")) await new Promise(resolve => setTimeout(resolve, 100));
  await finishedElsewhere.ready;
  let timer: ReturnType<typeof setTimeout> | undefined, sending = false;
  const later = (ms: number) => { timer ??= setTimeout(() => { timer = undefined; void send(); }, ms); };
  const told = new Set<string>(); // Undo can bring a task back as it was before it was sent.
  const markSent = (match: (t: Task) => boolean) => tasks.set(all => all.map(t => t.source && match(t) ? { ...t, source: { ...t.source, sent: true as const } } : t));
  const heard = (task: string) => finishedElsewhere.set(all => all.filter(row => row.task !== task));
  const notice = () => {
    const open = new Set(tasks.get().filter(t => !t.done).map(t => t.id));
    if (finishedElsewhere.get().some(row => open.has(row.task))) finishedElsewhere.set(all => all.filter(row => !open.has(row.task))); // Unticked again.
    if (tasks.get().some(t => t.done && t.source && !t.source.sent && told.has(t.source.key))) markSent(t => told.has(t.source!.key));
    const waiting = new Set(finishedElsewhere.get().map(row => row.task));
    const fresh = tasks.get().flatMap(t => t.done && t.source && !t.source.sent && !waiting.has(t.id) ? [{ task: t.id, source: t.source }] : []);
    if (!fresh.length) return;
    finishedElsewhere.set(all => [...all, ...fresh]);
    if (!sending) { clearTimeout(timer); timer = undefined; later(SETTLE); }
  };
  async function send() {
    sending = true;
    let failed = false;
    for (const { task, source } of finishedElsewhere.get()) {
      if (!finishedElsewhere.get().some(row => row.task === task)) continue; // Unticked while the others were on their way.
      if (tasks.get().find(t => t.id === task)?.source?.sent) { heard(task); continue; }
      const result = await (source.app === "todoist" ? bridge!.connectionAction!("todoist-done", `${source.key} ${source.id}`) : bridge!.connectionAction!("reminders-done", source.id)).catch(() => null);
      if (!result?.state) { failed = true; continue; }
      if (result.state === "sent") { told.add(source.key); markSent(t => t.id === task); }
      heard(task);
    }
    sending = false;
    if (failed) later(RETRY);
    else if (finishedElsewhere.get().length) later(SETTLE); // Ticked while the others were on their way.
  }
  const off = tasks.subscribe(notice);
  notice();
  if (finishedElsewhere.get().length) later(SETTLE); // Left over from last time.
  return () => { off(); clearTimeout(timer); };
}
