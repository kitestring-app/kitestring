// Combines edits made on two devices since they last agreed. The base is the account's copy at that
// point, so an item missing from one side can be told apart from an item the other side just added.
import { NOTES_LIMIT } from "../state/notesModel";

export const MERGED_KEYS = ["stats", "tasks", "parked", "notes"] as const;
export type MergedKey = (typeof MERGED_KEYS)[number];
export const isMergedKey = (key: string): key is MergedKey => (MERGED_KEYS as readonly string[]).includes(key);

type Item = Record<string, unknown>;
const isObject = (v: unknown): v is Item => typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep equality for JSON values. A key holding undefined equals a missing key, as it does once saved. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => sameJson(a[key], b[key]));
}

const itemKey = (item: unknown) => isObject(item) && typeof item.id === "string" ? item.id : JSON.stringify(item) ?? "";
const doneKey = (item: unknown) => isObject(item) ? `${String(item.at)}:${String(item.taskId)}` : JSON.stringify(item) ?? "";
const byKey = (list: readonly unknown[], key: (item: unknown) => string) => new Map(list.map(item => [key(item), item]));

/** History is append-only, so its base needs identities only. The other values are small enough to keep whole. */
export function mergeBase(key: MergedKey, value: unknown): unknown {
  if (key !== "stats") return value;
  const { chunks, tasksDone } = isObject(value) ? value : {};
  return { chunks: Array.isArray(chunks) ? chunks.map(itemKey) : [], tasksDone: Array.isArray(tasksDone) ? tasksDone.map(doneKey) : [] };
}

interface ListRules {
  key: (item: unknown) => string;
  inBase: (key: string) => boolean;
  /** Changed since the base. An item edited on one device and deleted on the other is kept. */
  edited: (key: string, item: unknown) => boolean;
  both: (key: string, local: unknown, remote: unknown) => unknown;
}
/** `lead` sets the order. Items only the other side has go after the neighbour they followed there. */
function mergeList(local: readonly unknown[], remote: readonly unknown[], leadWithLocal: boolean, rules: ListRules): unknown[] {
  const mine = byKey(local, rules.key), theirs = byKey(remote, rules.key);
  const merged = new Map<string, unknown>();
  for (const key of new Set([...mine.keys(), ...theirs.keys()])) {
    if (mine.has(key) && theirs.has(key)) merged.set(key, rules.both(key, mine.get(key), theirs.get(key)));
    else {
      const item = mine.has(key) ? mine.get(key) : theirs.get(key);
      if (!rules.inBase(key) || rules.edited(key, item)) merged.set(key, item);
    }
  }
  const [lead, other] = leadWithLocal ? [mine, theirs] : [theirs, mine];
  const after = new Map<string | null, string[]>();
  let anchor: string | null = null;
  for (const key of other.keys()) {
    if (!merged.has(key)) continue;
    if (lead.has(key)) anchor = key;
    else after.set(anchor, [...after.get(anchor) ?? [], key]);
  }
  const order = [...after.get(null) ?? []];
  for (const key of lead.keys()) if (merged.has(key)) order.push(key, ...after.get(key) ?? []);
  return order.map(key => merged.get(key));
}

function mergeFields(base: unknown, local: unknown, remote: unknown, localNewer: boolean): unknown {
  if (!isObject(local) || !isObject(remote)) return localNewer ? local : remote;
  const before = isObject(base) ? base : {};
  const out: Item = {};
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const mineChanged = !sameJson(local[key], before[key]), theirsChanged = !sameJson(remote[key], before[key]);
    const value = mineChanged && (!theirsChanged || localNewer) ? local[key] : remote[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function mergeItems(base: readonly unknown[], local: readonly unknown[], remote: readonly unknown[], localNewer: boolean) {
  const old = byKey(base, itemKey);
  const orderOf = (list: readonly unknown[], other: readonly unknown[]) => {
    const shared = byKey(other, itemKey);
    return list.map(itemKey).filter(key => old.has(key) && shared.has(key)).join("\n");
  };
  const baseOrder = [...old.keys()].filter(key => byKey(local, itemKey).has(key) && byKey(remote, itemKey).has(key)).join("\n");
  const mineMoved = orderOf(local, remote) !== baseOrder, theirsMoved = orderOf(remote, local) !== baseOrder;
  return mergeList(local, remote, mineMoved && (!theirsMoved || localNewer), {
    key: itemKey, inBase: key => old.has(key), edited: (key, item) => !sameJson(item, old.get(key)),
    both: (key, mine, theirs) => mergeFields(old.get(key), mine, theirs, localNewer),
  });
}

function mergeHistory(base: unknown, local: Item, remote: Item, localNewer: boolean): Item {
  const known = isObject(base) ? base : {};
  const out: Item = { ...remote };
  for (const [field, key] of [["chunks", itemKey], ["tasksDone", doneKey]] as const) {
    const mine = local[field], theirs = remote[field];
    if (!Array.isArray(mine)) continue;
    const ids = new Set(Array.isArray(known[field]) ? known[field] as unknown[] : []);
    out[field] = mergeList(mine, Array.isArray(theirs) ? theirs : [], false, {
      key, inBase: id => ids.has(id), edited: () => false, both: (_id, a, b) => localNewer ? a : b,
    });
    if (theirs === undefined && !(out[field] as unknown[]).length) delete out[field];
  }
  return out;
}

/** Keeps separate edits side by side. Where both devices changed the same lines, both versions stay. */
export function mergeText(base: string, local: string, remote: string, localNewer: boolean): string {
  if (local === base || local === remote) return remote;
  if (remote === base) return local;
  const before = base.split("\n");
  const change = (text: string) => {
    const lines = text.split("\n"), shared = Math.min(before.length, lines.length);
    let start = 0, tail = 0;
    while (start < shared && lines[start] === before[start]) start++;
    while (tail < shared - start && lines[lines.length - 1 - tail] === before[before.length - 1 - tail]) tail++;
    return { start, end: before.length - tail, lines: lines.slice(start, lines.length - tail) };
  };
  const mine = change(local), theirs = change(remote);
  const [first, second] = mine.start < theirs.start || (mine.start === theirs.start && mine.end < theirs.end) ? [mine, theirs] : [theirs, mine];
  if (first.end <= second.start && first.start !== second.start) {
    return [...before.slice(0, first.start), ...first.lines, ...before.slice(first.end, second.start), ...second.lines, ...before.slice(second.end)].join("\n");
  }
  const start = Math.min(mine.start, theirs.start), end = Math.max(mine.end, theirs.end);
  const region = (c: typeof mine) => [...before.slice(start, c.start), ...c.lines, ...before.slice(c.end, end)];
  const [lead, other] = localNewer ? [region(mine), region(theirs)] : [region(theirs), region(mine)];
  const kept = new Set(lead);
  const extra = other.filter(line => !line.trim() || !kept.has(line));
  return [...before.slice(0, start), ...lead, ...(extra.some(line => line.trim()) ? extra : []), ...before.slice(end)].join("\n");
}

/**
 * The combined value, or undefined when the two copies can't be combined and the newer one should win.
 * Without a base only history is combined: its entries are never edited, so a union cannot lose any.
 */
export function mergeSynced(key: MergedKey, base: unknown, local: unknown, remote: unknown, localNewer: boolean): unknown {
  if (key === "stats") return isObject(local) && isObject(remote) ? mergeHistory(base, local, remote, localNewer) : undefined;
  if (base === undefined) return undefined;
  if (key === "notes") {
    if (typeof base !== "string" || typeof local !== "string" || typeof remote !== "string") return undefined;
    const text = mergeText(base, local, remote, localNewer);
    return text.length <= NOTES_LIMIT ? text : undefined;
  }
  return Array.isArray(base) && Array.isArray(local) && Array.isArray(remote) ? mergeItems(base, local, remote, localNewer) : undefined;
}
