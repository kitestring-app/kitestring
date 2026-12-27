import { storageMode } from "../lib/db";
import { validAllowance } from "../lib/taskAllowance";
import { purposefulAction } from "./returnActivity";
import { commitStoreEntries, createStore, storeReadFailed, uid } from "../lib/store";
import { logTaskDone, unlogTaskDone } from "./stats";

export const TASK_COLORS = ["#C3B8F5", "#F5B5D2", "#A8E5C0", "#A5D8F0", "#F2DCA8", "#F0938A", "#A8E0DC"] as const;
/** In the order of TASK_COLORS. */
export const COLOR_NAMES = ["Lavender", "Pink", "Green", "Blue", "Yellow", "Coral", "Teal"];

export interface Task {
  id: string;
  title: string;
  emoji?: string;
  color?: string;
  etaMin?: number;
  transitionAllowanceMin?: number | null;
  done: boolean;
  parentId?: string;
  /** Optional list name on a top-level task. Subtasks belong to their parent's list. A list exists while a task names it. */
  list?: string;
  createdAt: number;
  /** Where an imported task came from. `sent` once its completion went back there. */
  source?: TaskSource;
}
/** `key` names this import's one completion. It syncs with the task, so a retry, an undo or a second Mac cannot complete a repeating task twice. */
export interface TaskSource { app: "todoist" | "reminders"; id: string; key: string; sent?: true }
export const isTaskSource = (value: unknown): value is TaskSource => {
  const v = value as Partial<TaskSource> | null | undefined;
  return !!v && typeof v === "object" && (v.app === "todoist" || v.app === "reminders") && typeof v.id === "string" && v.id.length <= 200 && typeof v.key === "string" && v.key.length <= 64 && (v.sent === undefined || v.sent === true);
};

/** A task that gains children stops carrying its own allowance. */
export function leafAllowances(all: Task[]): Task[] {
  const parents = new Set(all.map(t => t.parentId).filter(Boolean));
  return all.map(t => {
    if (parents.has(t.id)) return t.transitionAllowanceMin === null ? t : { ...t, transitionAllowanceMin: null };
    if (validAllowance(t.transitionAllowanceMin) && (!parents.has(t.id) || t.transitionAllowanceMin == null)) return t;
    const { transitionAllowanceMin: _ignored, ...rest } = t;
    return rest;
  });
}
/** Subtasks go one level deep. A subtask whose parent is gone or is itself a subtask would never be shown. */
function visibleRows(rows: Task[]): Task[] {
  const seen = new Set<string>();
  const all = rows.filter(t => !seen.has(t.id) && seen.add(t.id));
  const top = new Set(all.filter(t => !t.parentId).map(t => t.id));
  return all.map(t => {
    if (!t.parentId || top.has(t.parentId)) return t;
    const { parentId: _lost, ...rest } = t;
    return rest;
  });
}
export const LIST_NAME_MAX = 40;
/** One line, trimmed, at most 40 characters. An empty name means no list. */
export const cleanListName = (name: string) => Array.from(name.replace(/\s+/g, " ").trim()).slice(0, LIST_NAME_MAX).join("").trim();
function readList(t: Task): Task {
  if (t.list === undefined) return t;
  const { list, ...rest } = t;
  const name = typeof list === "string" && !t.parentId ? cleanListName(list) : "";
  return name ? { ...rest, list: name } : rest;
}
export const tasks = createStore<Task[]>("tasks", [], (stored) =>
  Array.isArray(stored)
    ? leafAllowances(visibleRows((stored as Task[]).filter((t) => t && typeof t.id === "string" && typeof t.title === "string").map((t) => (t.color && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(t.color) ? { ...t, color: undefined } : t)).map(readList)))
    : [],
);

export const topLevel = (all: Task[]) => all.filter((t) => !t.parentId);
/** List names in the order their first task appears. */
export const listNames = (all: Task[]) => [...new Set(topLevel(all).flatMap((t) => t.list ? [t.list] : []))];
export const childrenOf = (all: Task[], id: string) => all.filter((t) => t.parentId === id);

/** Task the user explicitly chose to work on ("Focus on this"). Falls back to list order when empty or done. */
export const focusPick = createStore<string | null>("focusPick", null);

/** The task the timer is working on: the picked task if still open, else the first unfinished top-level task (or its first open subtask). */
export function currentTask(all: Task[], pick: string | null = focusPick.get()): Task | undefined {
  const picked = pick ? all.find((t) => t.id === pick && !t.done) : undefined;
  if (picked) return childrenOf(all, picked.id).find((c) => !c.done) ?? picked;
  const parent = topLevel(all).find((t) => !t.done);
  if (!parent) return undefined;
  return childrenOf(all, parent.id).find((c) => !c.done) ?? parent;
}

/** ETA of a task in minutes; parents with subtasks sum their unfinished subtasks. */
export function etaOf(all: Task[], t: Task): number {
  const kids = childrenOf(all, t.id);
  if (!kids.length) return t.etaMin ?? 0;
  return kids.filter((k) => !k.done).reduce((a, k) => a + (k.etaMin ?? 0), 0);
}

export function remainingMinutes(all: Task[]): number {
  return topLevel(all).filter((t) => !t.done).reduce((a, t) => a + etaOf(all, t), 0);
}

export function addTask(patch: Partial<Task> = {}): string {
  purposefulAction();
  const id = uid();
  tasks.set((all) => {
    const t: Task = { title: "", done: false, createdAt: Date.now(), ...patch, id };
    if (!t.parentId) return [...all, t];
    // insert after the parent's last child
    const idx = all.reduce((last, x, i) => (x.id === t.parentId || x.parentId === t.parentId ? i : last), all.length - 1);
    return leafAllowances([...all.slice(0, idx + 1), t, ...all.slice(idx + 1)]);
  });
  return id;
}

export function updateTask(id: string, patch: Partial<Task>) {
  purposefulAction();
  tasks.set((all) => all.map((t) => (t.id === id ? { ...t, ...patch } : t)));
}

/** The estimate editor closes only after a guarded durable field write. */
export async function saveTaskAllowance(id: string, value: number | null, expected: Task): Promise<void> {
  await tasks.ready;
  if (value === undefined || !validAllowance(value)) throw new Error("Use a whole number from 0 to 240, or leave it blank.");
  if (storageMode() !== "indexeddb" || storeReadFailed("tasks")) throw new Error("Storage is unavailable. Your draft is kept. Reload to retry.");
  const saved = await commitStoreEntries(() => {
    const all = tasks.get(), current = all.find(t => t.id === id);
    if (!current || current !== expected) throw new Error("This task changed elsewhere. Your draft is kept. Close and reopen the editor to use the saved task.");
    if (childrenOf(all, id).length) throw new Error("Only a leaf task can have a transition allowance.");
    return [["tasks", all.map(t => t.id === id ? { ...t, transitionAllowanceMin: value } : t)]];
  });
  if (!saved) throw new Error("The task changed while saving. Your draft is kept. Close and reopen the editor to retry.");
  purposefulAction();
}

export function toggleTask(id: string) {
  purposefulAction();
  const t = tasks.get().find((x) => x.id === id);
  if (!t) return;
  const done = !t.done;
  updateTask(id, { done });
  if (done) logTaskDone(id);
  else unlogTaskDone(id);
  // finishing every subtask finishes the parent
  if (t.parentId) {
    const sibs = childrenOf(tasks.get(), t.parentId);
    const parent = tasks.get().find((x) => x.id === t.parentId);
    if (parent && sibs.every((s) => s.done) !== parent.done) toggleTask(parent.id);
  }
}

/** Remove rows and return a function that puts them back where they were, keeping any edits made since. */
function removeTasks(gone: (t: Task, all: Task[]) => boolean): (() => void) | undefined {
  purposefulAction();
  const before = tasks.get();
  const removed = before.filter((t) => gone(t, before));
  if (!removed.length) return undefined;
  const ids = new Set(removed.map((t) => t.id));
  tasks.set((all) => all.filter((t) => !ids.has(t.id)));
  const wasOpen = new Set(before.filter((t) => !t.done).map((t) => t.id));
  const putBack = () => tasks.set((all) => {
    const next = [...all];
    for (const task of removed) {
      // Its parent may have been deleted since, and a subtask never stands alone.
      if (next.some((t) => t.id === task.id) || (task.parentId && !next.some((t) => t.id === task.parentId))) continue;
      const index = before.indexOf(task);
      const previous = before.slice(0, index).findLast((t) => next.some((n) => n.id === t.id));
      next.splice(previous ? next.findIndex((t) => t.id === previous.id) + 1 : 0, 0, task);
    }
    return leafAllowances(next);
  });
  return () => {
    putBack();
    // Finishing the other subtasks meanwhile finished the parent. With open work back under it, it is open again.
    for (const parent of tasks.get().filter((t) => t.done && !ids.has(t.id) && wasOpen.has(t.id))) {
      if (!removed.some((t) => t.parentId === parent.id && !t.done)) continue;
      updateTask(parent.id, { done: false });
      unlogTaskDone(parent.id);
    }
  };
}

export function deleteTask(id: string) {
  return removeTasks((t) => t.id === id || t.parentId === id);
}

export function duplicateTask(id: string) {
  const all = tasks.get();
  const t = all.find((x) => x.id === id);
  if (!t) return;
  const copyId = addTask({ ...t, id: undefined, source: undefined, done: false, createdAt: Date.now(), title: t.title });
  for (const k of childrenOf(all, id)) addTask({ ...k, id: undefined, source: undefined, parentId: copyId, done: false, createdAt: Date.now() });
}

export function moveTask(id: string, dir: -1 | 1) {
  purposefulAction();
  tasks.set((all) => {
    const tops = topLevel(all);
    const i = tops.findIndex((t) => t.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= tops.length) return all;
    [tops[i], tops[j]] = [tops[j], tops[i]];
    return tops.flatMap((t) => [t, ...childrenOf(all, t.id)]);
  });
}

/** Clear completed tasks everywhere, or only in one list. */
export function clearDone(list?: string) {
  return removeTasks((t, all) => {
    const parent = all.find((p) => p.id === t.parentId);
    return (t.done || !!parent?.done) && (list === undefined || (parent ?? t).list === list);
  });
}

/** Typing an existing name in other capitals joins that list instead of starting a twin. */
function matchingList(name: string): string | undefined {
  const clean = cleanListName(name);
  return clean ? listNames(tasks.get()).find((n) => n.toLocaleLowerCase() === clean.toLocaleLowerCase()) ?? clean : undefined;
}
/** Put a task (with its subtasks) in a list, or take it out with an empty name. Returns the list it is in now. */
export function moveToList(id: string, name: string): string | undefined {
  const list = matchingList(name);
  updateTask(id, { list });
  return list;
}
/** Rename a list, or remove it with an empty name. Its tasks always stay. Returns the new name. */
export function renameList(from: string, to: string): string | undefined {
  const clean = cleanListName(to);
  const list = clean.toLocaleLowerCase() === from.toLocaleLowerCase() ? clean : matchingList(to);
  purposefulAction();
  tasks.set((all) => all.map((t) => (t.list === from ? { ...t, list } : t)));
  return list;
}

const foldText = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
/**
 * Ids to show for a list and a search. Every word must appear in the task's title or list name.
 * A matching parent brings all its subtasks; a matching subtask brings its parent.
 */
export function findTasks(all: Task[], query: string, list?: string): Set<string> {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (const parent of topLevel(all)) {
    if (list !== undefined && parent.list !== list) continue;
    const has = (t: Task) => { const text = foldText(`${t.title} ${parent.list ?? ""}`); return words.every((w) => text.includes(w)); };
    const kids = childrenOf(all, parent.id);
    const found = has(parent) ? kids : kids.filter(has);
    if (found.length || has(parent)) for (const t of [parent, ...found]) out.add(t.id);
  }
  return out;
}

/** Insert a sibling directly below a row, keeping a parent's children together. */
export function insertTaskAfter(afterId?: string, patch: Partial<Task> = {}): string {
  const anchor = tasks.get().find((t) => t.id === afterId);
  const parentId = anchor?.parentId ?? patch.parentId;
  // A new row under a task joins that task's list, so it does not vanish from the list being viewed.
  const id = addTask({ ...(!parentId && anchor?.list ? { list: anchor.list } : {}), ...patch, parentId });
  if (anchor) tasks.set((all) => {
    const added = all.find((t) => t.id === id)!;
    const rest = all.filter((t) => t.id !== id);
    const index = rest.reduce((last, t, i) =>
      t.id === anchor.id || (!anchor.parentId && t.parentId === anchor.id) ? i : last, -1);
    return [...rest.slice(0, index + 1), added, ...rest.slice(index + 1)];
  });
  if (parentId && tasks.get().find((t) => t.id === parentId)?.done) toggleTask(parentId);
  return id;
}

/** One level of subtasks, matching etaOf and the timer's current-task contract. */
export function addSubtask(id: string): string | undefined {
  const task = tasks.get().find((t) => t.id === id);
  if (!task) return;
  const parentId = task.parentId ?? task.id;
  const all = tasks.get();
  const last = childrenOf(all, parentId).at(-1);
  return insertTaskAfter(last?.id ?? parentId, { parentId });
}

/** Complete/reopen a parent and its children without changing toggleTask's API. */
export function toggleTaskGroup(id: string) {
  purposefulAction();
  const task = tasks.get().find((t) => t.id === id);
  if (!task) return;
  const done = !task.done;
  for (const child of childrenOf(tasks.get(), id)) {
    if (child.done !== done) toggleTask(child.id);
  }
  if (tasks.get().find((t) => t.id === id)?.done !== done) toggleTask(id);
}

/** Move children within their own group; top-level moves retain existing behavior. */
export function moveTaskAmongSiblings(id: string, dir: -1 | 1) {
  purposefulAction();
  const task = tasks.get().find((t) => t.id === id);
  if (!task) return;
  if (!task.parentId) return moveTask(id, dir);
  tasks.set((all) => {
    const siblings = childrenOf(all, task.parentId!);
    const other = siblings[siblings.findIndex((t) => t.id === id) + dir];
    if (!other) return all;
    const next = [...all];
    const i = all.findIndex((t) => t.id === id), j = all.findIndex((t) => t.id === other.id);
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
}


/** Explicit list reordering is purposeful activity; incoming sync/backup values are not. */
export function editTaskOrder(reorder: (all: Task[]) => Task[]) {
  purposefulAction();
  tasks.set(reorder);
}
