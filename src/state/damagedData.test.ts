import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { elapsed, readTimer, type TimerState } from "./timerEngine";

beforeEach(() => { vi.resetModules(); vi.stubGlobal("indexedDB", new IDBFactory()); });
afterEach(() => { vi.unstubAllGlobals(); });

it("repairs damaged timer numbers without counting any time twice", () => {
  const fixed = readTimer({ segment: "focus", startedAt: "soon", elapsedBefore: 600_000, creditedUpTo: null, round: NaN, frozen: true, frozenTotal: "long", segId: 7, taskId: 3 });
  expect(fixed).toMatchObject({ segment: "focus", startedAt: null, elapsedBefore: 600_000, creditedUpTo: 600_000, round: 0, segId: expect.any(String) });
  expect(fixed.frozen).toBeUndefined(); expect(fixed.taskId).toBeUndefined();
  expect(elapsed(fixed, Date.now())).toBe(600_000);
  for (const broken of [null, "text", 4, [], { segment: "nap", elapsedBefore: 5 }]) expect(readTimer(broken)).toMatchObject({ segment: "focus", startedAt: null, elapsedBefore: 0, creditedUpTo: 0 });
});
it("leaves a healthy saved timer exactly as it was", () => {
  const running: TimerState = { segment: "short", startedAt: 1_700_000_000_000, elapsedBefore: 5, round: 2, creditedUpTo: 5, segId: "abc", frozen: true, frozenTotal: null, taskId: "t", hardLocked: true };
  expect(readTimer(running)).toEqual(running);
});
it("skips damaged history entries so Stats still opens", async () => {
  const { dbSet } = await import("../lib/db");
  const good = { id: "a", kind: "focus", segment: "focus", start: Date.now() - 60_000, ms: 60_000, completed: true };
  await dbSet("stats", { chunks: [null, good, { ...good, id: "b", ms: "x" }, { ...good, id: "c", start: Infinity }], tasksDone: [{ at: 5, taskId: "t" }, null, { taskId: "u" }] });
  const { stats, statsOverview } = await import("./stats"); await stats.ready;
  expect(stats.get()).toEqual({ chunks: [good], tasksDone: [{ at: 5, taskId: "t" }] });
  expect(statsOverview(stats.get(), "all", Date.now()).totals.focusMs).toBe(60_000);
});
it("finds the start of a history too long to spread into one call", async () => {
  const { rangeStart, startOfDay } = await import("./stats");
  const first = new Date(2020, 0, 5, 13).getTime();
  const chunks = Array.from({ length: 200_000 }, (_, i) => ({ id: String(i), kind: "focus" as const, segment: "focus" as const, start: first + i, ms: 1, completed: false }));
  expect(rangeStart("all", Date.now(), { chunks, tasksDone: [] })).toBe(startOfDay(first));
});
it("starts each day at its first minute where clocks change at midnight", async () => {
  const zone = process.env.TZ;
  process.env.TZ = "America/Santiago"; // 6 Sep 2026 begins at 01:00
  try {
    const { addDays, rangeStart, startOfDay } = await import("./stats");
    const now = new Date(2026, 8, 6, 15).getTime();
    expect(new Date(startOfDay(now)).getHours()).toBe(1);
    expect(new Date(rangeStart("week", now, { chunks: [], tasksDone: [] })).getHours()).toBe(0);
    expect(addDays(startOfDay(now), 1)).toBe(new Date(2026, 8, 7).getTime());
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});
it("shows subtasks whose parent is gone or is itself a subtask, and keeps one row per id", async () => {
  const { dbSet } = await import("../lib/db");
  const row = (id: string, parentId?: string) => ({ id, title: id, done: false, createdAt: 1, ...(parentId ? { parentId } : {}) });
  await dbSet("tasks", [row("a"), row("a1", "a"), row("a2", "a1"), row("lost", "gone"), row("self", "self"), { ...row("a"), title: "copy" }, null]);
  const { tasks, topLevel, childrenOf } = await import("./tasks"); await tasks.ready;
  expect(topLevel(tasks.get()).map(t => [t.id, t.title])).toEqual([["a", "a"], ["a2", "a2"], ["lost", "lost"], ["self", "self"]]);
  expect(childrenOf(tasks.get(), "a").map(t => t.id)).toEqual(["a1"]);
});
it("exports everything readable around odd entries, and the file imports again", async () => {
  const { dbSet } = await import("../lib/db");
  await dbSet("tasks", [{ id: "long", title: "x".repeat(20_000), done: false, createdAt: NaN, etaMin: 900, color: "red" }, { id: "ok", title: "Fine 🪁 مهمة", done: true, createdAt: 5 }]);
  await dbSet("stats", { chunks: [
    { id: "days", kind: "focus", segment: "focus", start: 1000, ms: 3 * 86_400_000, completed: false },
    { id: "why", kind: "focus", segment: "focus", start: 2000, ms: 1, completed: false, earlyEndReason: "a\nb" }, null], tasksDone: [{ at: 1000, taskId: "ok" }, {}] });
  await dbSet("timer", { segment: "focus", startedAt: null, elapsedBefore: 2 * 86_400_000, round: 0, creditedUpTo: 0, segId: "s" });
  const { createBackup, parseBackup } = await import("../lib/backup");
  const { data } = parseBackup(await createBackup({ sections: ["focus"] }));
  expect(data.tasks).toMatchObject([{ id: "long", title: "x".repeat(10_000), etaMin: 600 }, { id: "ok", title: "Fine 🪁 مهمة", done: true }]);
  expect((data.stats as { chunks: { id: string }[] }).chunks.map(c => c.id)).toEqual(["days", "why"]);
  expect((data.stats as { tasksDone: unknown[] }).tasksDone).toHaveLength(1);
  expect(data.timer).toMatchObject({ elapsedBefore: 2 * 86_400_000 });
});
