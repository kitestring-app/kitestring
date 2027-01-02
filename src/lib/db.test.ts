import { afterEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore, IDBTransaction } from "fake-indexeddb";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it("rolls back earlier queued writes when a later value cannot be cloned", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await import("./db");
  await db.dbSet("first", "original");
  await expect(db.dbSetMany([["first", "changed"], ["second", () => {}]])).rejects.toMatchObject({ name: "DataCloneError" });
  expect(await db.dbGet("first")).toBe("original");
  expect(await db.dbGet("second")).toBeUndefined();
});

it("keeps memory fallback consistent when a blocked open later succeeds", async () => {
  const close = vi.fn();
  const request = { result: { close }, onblocked: null as null | (() => void), onsuccess: null as null | (() => void) };
  vi.stubGlobal("indexedDB", { open: () => request });
  const db = await import("./db");
  const write = db.dbSet("saved", "in memory");
  request.onblocked!();
  await write;
  request.onsuccess!();
  expect(db.storageMode()).toBe("memory");
  expect(close).toHaveBeenCalledOnce();
  expect(await db.dbGet("saved")).toBe("in memory");
});

it("commits a write in the same step that queues it, and still reports a failed one", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const db = await import("./db");
  await db.dbSet("saved", "first");
  const steps: string[] = [];
  const put = vi.spyOn(IDBObjectStore.prototype, "put"), commit = vi.spyOn(IDBTransaction.prototype, "commit");
  put.mockImplementationOnce(function (this: IDBObjectStore, ...args) { steps.push("put"); void Promise.resolve().then(() => steps.push("later")); put.mockRestore(); return this.put(...args); });
  commit.mockImplementationOnce(function (this: IDBTransaction) { steps.push("commit"); commit.mockRestore(); this.commit(); });
  await db.dbSet("saved", "second");
  expect(steps).toEqual(["put", "commit", "later"]);
  expect(await db.dbGet("saved")).toBe("second");
  vi.spyOn(IDBTransaction.prototype, "commit").mockImplementationOnce(function (this: IDBTransaction) { this.abort(); });
  await expect(db.dbSet("saved", "third")).rejects.toBeTruthy();
  expect(await db.dbGet("saved")).toBe("second");
  vi.restoreAllMocks();
});

/** Swap in connections we can close from outside, as a browser does after a disk error. */
function trackConnections(factory: IDBFactory) {
  const connections: IDBDatabase[] = [];
  const open = factory.open.bind(factory);
  factory.open = (...args) => {
    const request = open(...args);
    request.addEventListener("success", () => connections.push(request.result));
    return request;
  };
  vi.stubGlobal("indexedDB", factory);
  return connections;
}
it("reopens after the browser closes the connection, without losing what was saved", async () => {
  const connections = trackConnections(new IDBFactory());
  const db = await import("./db");
  await db.dbSet("saved", "on disk");
  connections[0].close(); // the next transaction throws InvalidStateError
  expect(await db.dbGet("saved")).toBe("on disk");
  connections[1].onclose!(new Event("close"));
  await db.dbSet("saved", "again");
  expect(connections).toHaveLength(3);
  expect(db.storageMode()).toBe("indexeddb");
});
it("steps aside for another tab that needs to upgrade or delete the database", async () => {
  const connections = trackConnections(new IDBFactory());
  const db = await import("./db");
  await db.dbSet("saved", "on disk");
  connections[0].onversionchange!(new Event("versionchange") as IDBVersionChangeEvent);
  expect(await db.dbGet("saved")).toBe("on disk");
  expect(connections).toHaveLength(2);
});
it("never swaps saved data for an empty in-memory copy when reopening fails", async () => {
  const factory = new IDBFactory(), connections = trackConnections(factory);
  const db = await import("./db");
  await db.dbSet("saved", "on disk");
  const open = factory.open;
  factory.open = () => { throw new Error("disk error"); };
  connections[0].close();
  await expect(db.dbGet("saved")).rejects.toThrow("unavailable");
  await expect(db.dbSet("saved", "lost?")).rejects.toThrow("unavailable");
  expect(db.storageMode()).toBe("indexeddb");
  factory.open = open;
  expect(await db.dbGet("saved")).toBe("on disk");
});
