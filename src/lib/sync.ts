import { preserveTaskAllowances, validTaskAllowances } from "./taskAllowance";
import type { Task } from "../state/tasks";
// Cookie transport on the hosted site; credentials stay in Electron's main process.
import { parseIntentDocument, preserveIntentFinish } from "./intent";
import { intent } from "../state/intent";
import { calmFoundationReady, presetState } from "../state/settings";
import { dbGet, dbSet, dbSetMany } from "./db";
import { migrateNotes } from "../state/notesModel";
import { isMergedKey, mergeBase, mergeSynced, sameJson } from "./syncMerge";
import { storeReadFailed, applySyncedValue, defaultStoreValue, flushAll, onPersisted, storeReady, storeValue } from "./store";

export const CLOUD_ORIGIN = "https://kitestring.custom-pomodoro.workers.dev";
export const SYNC_KEYS = ["settings", "tasks", "focusPick", "stats", "notes", "mixer", "radio", "parked", "intent"] as const;
type Key = (typeof SYNC_KEYS)[number];
const META = "sync-meta";
/** Per key: the account copy both sides last agreed on, and the stamp of this device's latest upload. */
const BASE = "sync-base";
interface Agreed { stamp?: number; base?: unknown; pushed?: number }
// The server takes 2 MB a request and 1.9 MB a value. Leave room for the envelope around the entries.
const MAX_REQUEST_BYTES = 2 * 1024 * 1024 - 16 * 1024;
const MAX_VALUE_BYTES = 1_900_000;
const OFFLINE = "Can't reach your account right now. Changes stay on this device and sync when you're back online.";
const LABELS: Record<Key, string> = { settings: "Settings", tasks: "Tasks", focusPick: "The current task", stats: "Your history", notes: "Notes", mixer: "Saved mixes", radio: "Radio favourites", parked: "Parked thoughts", intent: "The next action" };
export interface SyncStatus {
  state: "off" | "signedOut" | "choice" | "syncing" | "ok" | "error";
  email?: string;
  at?: number;
  error?: string;
  warnings?: Partial<Record<Key, string>>;
}
let status: SyncStatus = { state: "off" };
const subs = new Set<() => void>();
const set = (s: SyncStatus) => { status = s; subs.forEach(f => f()); };
export const syncStatus = { get: () => status, subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)) };
const desktop = () => typeof window === "undefined" ? undefined : window.desktop?.cloud;
const isKey = (k: string): k is Key => (SYNC_KEYS as readonly string[]).includes(k);
let meta: Partial<Record<Key, number>> = {};
let dirty = new Set<Key>();
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
/** Set while the account has not been reached since launch. Any later sync attempt finishes signing in first. */
let connect: (() => Promise<void>) | undefined;
/** The server refuses stamps from the future, so a device whose clock runs fast must not use its own time. */
let clockSkew = 0;
const accountNow = () => Date.now() + (Math.abs(clockSkew) > 30_000 ? clockSkew : 0);
function readServerTime(date: string | null | undefined) {
  const at = date ? Date.parse(date) : NaN;
  if (Number.isFinite(at)) clockSkew = at - Date.now();
}
class CloudError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
let epoch = 0;
let queue: Promise<void> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> { const result = queue.then(job); queue = result.then(() => undefined, () => undefined); return result; }

export function decide(local: number | undefined, remote: number | undefined): "pull" | "push" | "same" {
  if (remote === undefined && local === undefined) return "same";
  if (remote === undefined) return "push";
  if (local === undefined || remote > local) return "pull";
  return remote < local ? "push" : "same";
}
export function syncAvailableAt(loc: { protocol: string; hostname: string }, native = !!desktop()): boolean {
  return native || (loc.protocol === "https:" && [new URL(CLOUD_ORIGIN).hostname, "custom-pomodoro.custom-pomodoro.workers.dev"].includes(loc.hostname));
}
export function syncAllowedAt(loc: { protocol: string; hostname: string }, signedIn = !!status.email, native = !!desktop()): boolean {
  return signedIn && syncAvailableAt(loc, native);
}
export async function cloudRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const bridge = desktop();
  let code: number, data: { error?: string }, retry: string | null | undefined;
  if (bridge) {
    const reply = path === "/api/auth/login" ? await bridge.signIn((body as { email: string }).email, (body as { password: string }).password)
      : path === "/api/auth/logout" ? await bridge.signOut()
      : path === "/api/me" ? await bridge.status() : await bridge.request(method, path, body);
    code = reply.status; data = reply.data; retry = reply.retryAfter; readServerTime(reply.date);
  } else {
    let r: Response;
    try { r = await fetch(path, { method, credentials: "same-origin", redirect: "error", cache: "no-store", headers: { "Content-Type": "application/json", "X-Custom-Pomodoro": "1" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); }
    catch { throw new CloudError(0, OFFLINE); }
    code = r.status; retry = r.headers.get("Retry-After"); readServerTime(r.headers.get("Date"));
    // A hotel or airport sign-in page answers with HTML instead of the account.
    try { data = await r.json(); } catch { throw new CloudError(0, OFFLINE); }
  }
  if (code === 401) { set({ state: "signedOut", error: path === "/api/auth/login" ? data.error : "Your sign-in expired. Sign in again." }); throw new CloudError(401, data.error ?? "Sign in to sync."); }
  if (code === 429) throw new Error(`Too many sign-in attempts. Try again in ${Math.max(1, Math.ceil(Number(retry || 900) / 60))} minutes.`);
  if (code < 200 || code >= 300) throw new CloudError(code, data.error ?? `Could not sync (${code}). Try again.`);
  return data as T;
}
export async function openPasswordReset(): Promise<void> {
  if (desktop()) { if (!await desktop()!.openReset()) throw new Error("Could not open your browser."); }
  else window.open(CLOUD_ORIGIN + "/account/reset/", "_blank", "noopener,noreferrer");
}
function schedulePush(delay = 2000) {
  clearTimeout(timer);
  if (!status.email || status.state === "choice") return;
  timer = setTimeout(() => void syncNow(), delay);
}
async function entries() {
  return (await cloudRequest<{ entries: { key: string; value: unknown; updatedAt: number }[] }>("GET", "/api/sync")).entries.filter(e => isKey(e.key));
}
const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
/** `basedOn` is the stamp of the account copy this upload was combined with, 0 when there was none. */
type Upload = { key: Key; value: unknown; updatedAt: number; basedOn?: number };
const MAX_ROUNDS = 5;
/** One request when everything fits. Otherwise as few as possible, so one large value cannot block the others. */
export function uploadBatches<T>(entries: T[], limit = MAX_REQUEST_BYTES): T[][] {
  const batches: T[][] = [];
  let size = Infinity;
  for (const entry of entries) {
    const bytes = byteLength(entry) + 1;
    if (size + bytes > limit) { batches.push([]); size = 0; }
    batches.at(-1)!.push(entry); size += bytes;
  }
  return batches;
}
/**
 * The server ignores an upload older than what it holds, and still answers ok. Only a copy read back
 * from the account may become the base, or this device's own new items would later look deleted.
 */
async function confirmUploads(current: number) {
  try {
    const stored = await entries();
    const agreed = (await dbGet<Partial<Record<Key, Agreed>>>(BASE)) ?? {};
    let changed = false;
    for (const { key, value, updatedAt } of stored) {
      if (!isMergedKey(key) || agreed[key]?.pushed !== updatedAt) continue;
      agreed[key] = { stamp: updatedAt, base: mergeBase(key, value) }; changed = true;
    }
    if (changed && current === epoch) await dbSet(BASE, agreed);
  } catch { /* The upload itself succeeded. The next sync reads the account again. */ }
}
async function reconcile(choice?: "keep" | "replace") {
  const current = epoch;
  // Each refusal means another device saved between this device's read and its upload. Read again and combine.
  for (let round = 1; await syncRound(current, choice); round++) {
    if (current !== epoch) return;
    if (round === MAX_ROUNDS) throw new CloudError(409, "Another device is syncing right now. Changes stay on this device and sync in a minute.");
    if (choice === "replace") choice = undefined; // Already replaced. Edits made since then are this device's own.
  }
}
/** Resolves to true when the server refused an upload because the account had changed since it was read. */
async function syncRound(current: number, choice?: "keep" | "replace"): Promise<boolean> {
  const remote = new Map((await entries()).map(e => [e.key as Key, e]));
  if (current !== epoch) return false;
  await flushAll();
  // Another tab may have saved edits, uploaded, or combined copies since this tab last looked.
  const savedMeta = (await dbGet<typeof meta>(META)) ?? {};
  for (const key of SYNC_KEYS) if (savedMeta[key] !== undefined) meta[key] = Math.max(meta[key] ?? 0, savedMeta[key]);
  const agreed: Partial<Record<Key, Agreed>> = { ...(choice ? {} : await dbGet<Partial<Record<Key, Agreed>>>(BASE)) };
  let agreedChanged = !!choice;
  if (current !== epoch) return false;
  const warnings: Partial<Record<Key, string>> = {};
  for (const key of SYNC_KEYS) {
    const r = remote.get(key);
    const incomingIntent = key === "intent" && r ? parseIntentDocument(r.value) : null;
    if (key === "intent" && r && !incomingIntent) {
      warnings.intent = "The synced next action is invalid. Your local next action is kept.";
      continue;
    }
    if (key === "tasks" && r && !validTaskAllowances(r.value)) {
      warnings.tasks = "The synced transition allowance is invalid. Your local tasks are kept.";
      continue;
    }
    if (key === "notes" && r) {
      try { migrateNotes(r.value); }
      catch { warnings.notes = "The synced notes can't be read by this version. Your local notes are kept."; continue; }
    }
    // The app is showing an empty default because this device's copy could not be read. Never treat that as an edit.
    const unread = storeReadFailed(key) && !dirty.has(key);
    if (unread && !r) continue;
    const provisionalSettings = key === "settings" && presetState.get().provisional;
    if (provisionalSettings) {
      delete meta.settings;
      dirty.delete("settings");
      if (!r) continue;
    }
    const incoming = !r ? undefined : key === "intent" ? preserveIntentFinish(incomingIntent!, intent.get())
      : key === "tasks" && Array.isArray(r.value) ? preserveTaskAllowances(r.value as Task[], (storeValue("tasks") as Task[] | undefined) ?? []) : r.value;
    const known = agreed[key];
    // Seeing no row is an agreed empty copy. Without it, concurrent first edits fall back to newest-wins.
    if (!r && !known && (key === "tasks" || key === "parked" || key === "notes")) {
      agreed[key] = { base: key === "notes" ? "" : [] };
      agreedChanged = true;
    }
    const agree = () => {
      if (!isMergedKey(key) || !r || known?.stamp === r.updatedAt) return;
      agreed[key] = { ...known, stamp: r.updatedAt, base: mergeBase(key, r.value) }; agreedChanged = true;
    };
    // Only an agreed or uploaded stamp identifies our copy. Independent edits can share a millisecond.
    if (isMergedKey(key) && r && !choice && !storeReadFailed(key) && r.updatedAt !== known?.stamp && r.updatedAt !== known?.pushed) {
      const local = storeValue(key) ?? await dbGet(key);
      // After a first upload that was never confirmed, the empty copy proves nothing: a task missing there may have been deleted since.
      const base = known?.stamp === undefined && known?.pushed !== undefined ? undefined : known?.base;
      const merged = local === undefined || meta[key] === undefined ? undefined : mergeSynced(key, base, local, incoming, meta[key]! > r.updatedAt);
      if (merged !== undefined) {
        const before = meta[key], upload = !sameJson(merged, incoming);
        if (!sameJson(merged, local)) await applySyncedValue(key, merged);
        agree();
        // An edit that landed meanwhile already has a newer stamp and its own upload.
        if (meta[key] === before) {
          meta[key] = upload ? Math.max(accountNow(), r.updatedAt + 1) : r.updatedAt;
          if (!upload) dirty.delete(key);
        }
        if (upload) dirty.add(key);
        continue;
      }
    }
    agree();
    const d = provisionalSettings || unread ? "pull" : choice === "keep" ? "push" : choice === "replace" ? "pull" : decide(meta[key], r?.updatedAt);
    if (d === "pull") {
      if (r || choice === "replace") {
        const before = meta[key];
        await applySyncedValue(key, r ? incoming : defaultStoreValue(key));
        if (meta[key] === before) {
          if (r) meta[key] = r.updatedAt;
          else delete meta[key];
          dirty.delete(key);
        }
      }
    } else if (d === "push" && (storeValue(key) ?? await dbGet(key)) !== undefined) {
      if (choice === "keep") meta[key] = Math.max(accountNow(), (r?.updatedAt ?? 0) + 1);
      meta[key] ??= accountNow();
      dirty.add(key);
    }
  }
  const saved: Upload[] = [];
  const pushedBefore = new Map<Key, number | undefined>();
  for (const key of dirty) {
    if (warnings[key]) continue;
    // Stamps saved while this device's clock was ahead would be refused until that time came around.
    const floor = (remote.get(key)?.updatedAt ?? 0) + 1;
    const updatedAt = Math.max(floor, Math.min(meta[key] ?? Infinity, accountNow()));
    meta[key] = updatedAt;
    const value = storeValue(key) ?? await dbGet(key);
    if (value === undefined) continue;
    if (byteLength(value) > MAX_VALUE_BYTES) {
      warnings[key] = `${LABELS[key]} ${key === "stats" || key === "focusPick" || key === "intent" ? "is" : "are"} too large to sync. Everything is still saved on this device. Export a settings file to move it.`;
      continue;
    }
    // The other keys follow the newest change, so an older copy underneath does not matter.
    saved.push({ key, value, updatedAt, ...(isMergedKey(key) ? { basedOn: remote.get(key)?.updatedAt ?? 0 } : {}) });
    if (isMergedKey(key)) { pushedBefore.set(key, agreed[key]?.pushed); agreed[key] = { ...agreed[key], pushed: updatedAt }; agreedChanged = true; }
  }
  // Saved before uploading: if the reply is lost, the next sync still recognises this device's own copy.
  await dbSetMany([[META, meta], ...(agreedChanged ? [[BASE, agreed] as [string, unknown]] : [])]);
  const refused: Key[] = [];
  for (const batch of uploadBatches(saved)) {
    const reply = await cloudRequest<{ refused?: string[] }>("PUT", "/api/sync", { entries: batch, ...(batch.some(entry => entry.key === "tasks") ? { taskAllowanceVersion: 1 } : {}) });
    for (const entry of batch) {
      // An older server never refuses, and sends no list.
      if (isMergedKey(entry.key) && reply.refused?.includes(entry.key)) refused.push(entry.key);
      else if (meta[entry.key] === entry.updatedAt) dirty.delete(entry.key);
    }
  }
  if (refused.length) {
    // These never reached the account, so their stamps must not identify a copy there as this device's own.
    for (const key of refused) agreed[key] = { ...agreed[key], pushed: pushedBefore.get(key) };
    await dbSet(BASE, agreed);
  }
  if (saved.some(entry => isMergedKey(entry.key) && !refused.includes(entry.key))) await confirmUploads(current);
  if (refused.length) return true;
  if (current === epoch && status.email) set({ state: "ok", email: status.email, at: Date.now(), warnings });
  return false;
}
export function syncNow(): Promise<void> {
  return serial(async () => {
    if (connect) return connect();
    if (!status.email || status.state === "choice") return;
    set({ ...status, state: "syncing", error: undefined });
    try { await reconcile(); }
    catch (e) {
      if (status.email) set({ ...status, state: "error", error: (e as Error).message });
      schedulePush(60_000); // A hidden window has no other timer to try again.
    }
  });
}
async function activate(email: string) {
  await Promise.all([...SYNC_KEYS.map(storeReady), calmFoundationReady]);
  const previous = await dbGet<string>("sync-account");
  const hasLocal = (await Promise.all(SYNC_KEYS.map(key => key === "settings" && presetState.get().provisional ? undefined : dbGet(key)))).some(value => value !== undefined);
  set({ state: previous !== email && hasLocal ? "choice" : "syncing", email });
  if (status.state === "choice") return;
  await reconcile();
  await dbSet("sync-account", email);
}
export function signIn(email: string, password: string): Promise<void> {
  return serial(async () => {
    if (!syncAvailableAt(location)) return;
    await flushAll();
    const me = await cloudRequest<{ email: string }>("POST", "/api/auth/login", { email, password });
    epoch++;
    connect = undefined;
    await activate(me.email);
  });
}
export function chooseInitialData(choice: "keep" | "replace"): Promise<void> {
  return serial(async () => {
    if (status.state !== "choice" || !status.email) return;
    const email = status.email;
    try {
      await reconcile(choice);
      await dbSet("sync-account", email);
    } catch (e) { if (status.email) set({ state: "choice", email, error: (e as Error).message }); }
  });
}
export function signOut(): Promise<void> {
  epoch++;
  clearTimeout(timer);
  return serial(async () => {
    await cloudRequest("POST", "/api/auth/logout");
    dirty.clear();
    connect = undefined;
    set({ state: "signedOut" });
  });
}
export async function metaAfterImport(keys: readonly string[], now = Date.now()): Promise<[string, Partial<Record<Key, number>>]> {
  const current = (await dbGet<Partial<Record<Key, number>>>(META).catch(() => undefined)) ?? {};
  const next = { ...current };
  for (const k of keys) if (isKey(k)) next[k] = Math.max(now, (current[k] ?? 0) + 1, (meta[k] ?? 0) + 1);
  return [META, next];
}
export async function startSync(): Promise<void> {
  if (started || typeof location === "undefined" || !syncAvailableAt(location)) return;
  started = true;
  meta = (await dbGet<typeof meta>(META)) ?? {};
  onPersisted(keys => {
    for (const k of keys) if (isKey(k) && !(k === "settings" && presetState.get().provisional)) { meta[k] = Math.max(accountNow(), (meta[k] ?? 0) + 1); dirty.add(k); }
    void dbSet(META, meta).catch(() => { /* Saved again with the next sync. */ });
    schedulePush();
  });
  set({ state: "signedOut" });
  const account = await dbGet<string>("sync-account").catch(() => undefined);
  connect = async () => {
    try {
      const me = await cloudRequest<{ email: string }>("GET", "/api/me");
      connect = undefined;
      await activate(me.email);
    } catch (e) {
      const { status: code, message } = e as CloudError;
      if (code === 401) { connect = undefined; if (!status.error) set({ state: "signedOut", error: message }); return; }
      // Opening the app without a connection is not a sign-out. Keep the account and try again later.
      if (connect) set(account ? { state: "error", email: account, error: message } : { state: "signedOut" });
      else if (status.email) set({ ...status, state: "error", error: message });
      schedulePush(60_000);
    }
  };
  await syncNow();
  if (typeof window !== "undefined") window.addEventListener?.("online", () => void syncNow());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void syncNow(); });
  setInterval(() => { if (document.visibilityState === "visible") void syncNow(); }, 30_000);
}

/** Import owns the sync queue until its local transaction and stamps have committed. */
export function withSyncPaused<T>(restore: () => Promise<T>): Promise<T> {
  epoch++; // Invalidate an outstanding pull before it starts applying account data.
  clearTimeout(timer);
  return serial(async () => {
    const result = await restore();
    const imported = (await dbGet<typeof meta>(META)) ?? {};
    for (const key of SYNC_KEYS) if (imported[key] !== undefined && imported[key] !== meta[key]) dirty.add(key);
    meta = imported;
    schedulePush();
    return result;
  });
}
