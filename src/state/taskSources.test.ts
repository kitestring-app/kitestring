import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), previewChime: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn(), watchAudioClock: vi.fn() }));
vi.mock("../audio/startChime", () => ({ playStartChime: vi.fn(), shouldStartChime: () => false }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn(), cancelCompanionSpeech: vi.fn(), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));

const act = vi.fn();
const sentIds = () => act.mock.calls.map(([name, value]) => { expect(name).toBe("todoist-done"); return value.split(" ")[1]; });
beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined); vi.stubGlobal("navigator", {});
  vi.resetModules(); vi.useFakeTimers(); act.mockReset().mockResolvedValue({ ok: true, state: "sent" });
  vi.stubGlobal("document", { addEventListener: vi.fn() });
  vi.stubGlobal("window", { addEventListener: vi.fn(), desktop: { connectionAction: act } });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });
async function setup() {
  const t = await import("./timer"), list = await import("./tasks"), sources = await import("./taskSources");
  await t.timerHydrationReady;
  t.startTicker();
  await sources.connectTaskSources();
  sources.importTasks("todoist", [{ id: "1", title: "Essay" }, { id: "2", title: "Call" }]);
  const id = (title: string) => list.tasks.get().find(x => x.title === title)!.id;
  return { ...list, ...sources, id };
}

it("imports a task once and leaves out what is already here", async () => {
  const s = await setup();
  s.importTasks("todoist", [{ id: "1", title: "Essay again" }]);
  expect(s.tasks.get().map(t => t.title)).toEqual(["Essay", "Call"]);
  expect(s.notImported("reminders", [{ id: "1", title: "Other app" }], s.tasks.get())).toHaveLength(1);
  s.duplicateTask(s.id("Essay"));
  expect(s.tasks.get().filter(t => t.source)).toHaveLength(2);
});

it("ticks a finished task off there after ten seconds, once", async () => {
  const s = await setup();
  s.toggleTask(s.id("Essay"));
  await vi.advanceTimersByTimeAsync(9_000);
  expect(act).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(sentIds()).toEqual(["1"]);
  s.updateTask(s.id("Call"), { title: "Call home" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(act).toHaveBeenCalledTimes(1);
  expect(s.notImported("todoist", [{ id: "1", title: "Essay" }], s.tasks.get()), "a repeating task can come round again").toHaveLength(1);
});

it("forgives a wrong tick, but still sends one that was cleared away", async () => {
  const s = await setup();
  s.toggleTask(s.id("Essay")); s.toggleTask(s.id("Call"));
  await vi.advanceTimersByTimeAsync(3_000);
  s.toggleTask(s.id("Essay"));
  s.clearDone();
  s.deleteTask(s.id("Essay")); // Open again when it went.
  expect(s.notImported("todoist", [{ id: "1", title: "Essay" }, { id: "2", title: "Call" }], s.tasks.get()).map(t => t.id), "not offered while its tick is on the way").toEqual(["1"]);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(sentIds()).toEqual(["2"]);
});

it("tries again later when the other app cannot be reached", async () => {
  const s = await setup();
  act.mockResolvedValueOnce({ ok: false, message: "down" });
  s.toggleTask(s.id("Essay"));
  await vi.advanceTimersByTimeAsync(11_000);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(act).toHaveBeenCalledTimes(2);
  expect(act.mock.calls[1], "the same key, so Todoist does not skip a turn").toEqual(act.mock.calls[0]);
  expect(s.tasks.get()[0].source).toMatchObject({ app: "todoist", id: "1", sent: true });
});

it("remembers an unsent tick after the task is cleared and the app restarts", async () => {
  const s = await setup();
  act.mockResolvedValue({ ok: false, message: "down" });
  s.toggleTask(s.id("Essay"));
  s.clearDone();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(act).toHaveBeenCalledTimes(1);
  const { flushAll } = await import("../lib/store"), db = await import("../lib/db");
  await flushAll();
  const saved = await db.dbGet("taskSourcesDone");
  expect(saved).toMatchObject([{ source: { app: "todoist", id: "1" } }]);

  vi.clearAllTimers(); vi.resetModules(); act.mockReset().mockResolvedValue({ ok: true, state: "sent" });
  await (await import("../lib/db")).dbSet("taskSourcesDone", saved);
  const t = await import("./timer"), sources = await import("./taskSources");
  await t.timerHydrationReady; t.startTicker();
  await sources.connectTaskSources();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(sentIds()).toEqual(["1"]);
  expect(sources.finishedElsewhere.get()).toEqual([]);
});

it("does not send twice when a cleared task is undone after it was sent, and keeps the key with the task", async () => {
  const s = await setup();
  s.toggleTask(s.id("Essay"));
  await vi.advanceTimersByTimeAsync(8_000);
  const before = s.tasks.get();
  expect(before[0].source?.key).toMatch(/^[\da-f-]{36}$/);
  s.clearDone();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(act.mock.calls).toEqual([["todoist-done", `${before[0].source!.key} 1`]]);
  s.tasks.set(before);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(act).toHaveBeenCalledTimes(1);
  expect(s.tasks.get()[0].source?.sent).toBe(true);
});
