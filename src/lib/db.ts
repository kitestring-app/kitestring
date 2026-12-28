// Tiny IndexedDB key-value store. Everything the app persists goes through here.
// Writes resolve only when their transaction commits, and reject on error/abort (e.g. quota exceeded).
// Falls back to an in-memory map when IndexedDB is unavailable; `storageMode()` reports which one is live.

const DB_NAME = "custom-pomodoro";
const STORE = "kv";

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, unknown>();
let mode: "indexeddb" | "memory" | "unknown" = "unknown";

export const storageMode = () => mode;

function open(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  const opening = dbPromise = new Promise<IDBDatabase | null>((resolve, reject) => {
    let fellBack = false;
    const fallback = () => {
      fellBack = true;
      // Saved data was already read from disk in this tab. An empty in-memory copy would look like
      // everything had been deleted, so fail this request and let the next one try to reopen.
      if (mode === "indexeddb") { reject(new Error("Saved data is unavailable right now.")); return; }
      mode = "memory";
      resolve(null);
    };
    try {
      if (typeof indexedDB === "undefined") return fallback();
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => {
        const db = req.result;
        if (fellBack) { db.close(); return; }
        mode = "indexeddb";
        // The browser can close a connection by itself, for example after a disk error or cleared site data.
        const forget = () => { if (dbPromise === opening) dbPromise = null; };
        db.onclose = forget;
        db.onversionchange = () => { forget(); db.close(); };
        resolve(db);
      };
      req.onerror = fallback;
      req.onblocked = fallback;
    } catch {
      fallback();
    }
  });
  // Only a working connection is worth keeping.
  opening.catch(() => { if (dbPromise === opening) dbPromise = null; });
  return opening;
}

/** Start a transaction, reopening once if the cached connection has been closed underneath us. */
async function begin(access: IDBTransactionMode): Promise<IDBTransaction | null> {
  const db = await open();
  if (!db) return null;
  try { return db.transaction(STORE, access); }
  catch (error) {
    if ((error as DOMException)?.name !== "InvalidStateError") throw error;
    dbPromise = null;
    return (await open())?.transaction(STORE, access) ?? null;
  }
}

export async function dbGet<T>(key: string): Promise<T | undefined> {
  const tx = await begin("readonly");
  if (!tx) return memory.get(key) as T | undefined;
  return new Promise<T | undefined>((resolve, reject) => {
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error(`read failed: ${key}`));
    tx.onabort = () => reject(tx.error ?? new Error(`read aborted: ${key}`));
  });
}

/** Write several keys in one transaction: all of them land, or none do. */
export async function dbSetMany(entries: [string, unknown][], deletes: string[] = []): Promise<void> {
  if (!entries.length && !deletes.length) return;
  const tx = await begin("readwrite");
  if (!tx) {
    for (const [k, v] of entries) memory.set(k, v);
    for (const k of deletes) memory.delete(k);
    return;
  }
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("write failed"));
    tx.onabort = () => reject(tx.error ?? new Error("write aborted"));
    try {
      const s = tx.objectStore(STORE);
      for (const [k, v] of entries) s.put(v, k);
      for (const k of deletes) s.delete(k);
      tx.commit?.(); // Without this, a reload or leaving the page right after an edit throws the write away.
    } catch (e) {
      // A synchronous put/delete failure does not abort previously queued requests.
      try { tx.abort(); } catch { /* Already finished or aborted. */ }
      reject(e);
    }
  });
}

export const dbSet = (key: string, value: unknown) => dbSetMany([[key, value]]);
export const dbDel = (key: string) => dbSetMany([], [key]);

export async function dbKeys(): Promise<string[]> {
  const tx = await begin("readonly");
  if (!tx) return [...memory.keys()];
  return new Promise<string[]>((resolve, reject) => {
    const req = tx.objectStore(STORE).getAllKeys();
    req.onsuccess = () => resolve(req.result.map(String));
    req.onerror = () => reject(req.error ?? new Error("keys failed"));
    tx.onabort = () => reject(tx.error ?? new Error("keys aborted"));
  });
}

/** Read accounting partners from the same transaction during an owner handoff. */
export async function dbGetMany(keys: readonly string[]): Promise<[string, unknown][]> {
  const tx = await begin("readonly");
  if (!tx) return keys.map(key => [key, memory.get(key)]);
  return new Promise((resolve, reject) => {
    const store = tx.objectStore(STORE);
    const values: [string, unknown][] = keys.map(key => [key, undefined]);
    keys.forEach((key, index) => { const req = store.get(key); req.onsuccess = () => { values[index][1] = req.result; }; });
    tx.oncomplete = () => resolve(values);
    tx.onerror = () => reject(tx.error ?? new Error("Could not read the clock snapshot"));
    tx.onabort = () => reject(tx.error ?? new Error("Clock snapshot read aborted"));
  });
}
