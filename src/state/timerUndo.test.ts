import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn(), watchAudioClock: vi.fn() }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn().mockResolvedValue(false), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));
import { dbGet } from "../lib/db";
import { flushAll } from "../lib/store";
import { parked } from "./parked";
import { EMPTY_PARKING_REVIEW, parkingReview } from "./parkingReview";
import { calmFoundationReady, settings, settingsUpdate } from "./settings";
import { sessionLog, stats, statsOverview } from "./stats";
import { focusPick, tasks } from "./tasks";
import { runTimerCommand, timer, timerActions, timerHydrationReady } from "./timer";
import { INITIAL_TIMER } from "./timerEngine";
import { timerUndo, undoFits } from "./timerUndo";

const MIN = 60_000;
const NOW = new Date(2026, 11, 20, 10).getTime();
const focusMs = () => stats.get().chunks.filter(c => c.kind === "focus").reduce((sum, c) => sum + c.ms, 0);
const finished = () => stats.get().chunks.filter(c => c.kind === "focus" && c.completed).length;
const offered = () => undoFits(timerUndo.get(), timer.get());
const pass = (ms: number) => vi.advanceTimersByTime(ms);
beforeEach(async () => {
  vi.stubGlobal("window", {});
  await Promise.all([timer.ready, stats.ready, tasks.ready, parked.ready, parkingReview.ready, calmFoundationReady, timerHydrationReady]);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "performance"] }); vi.setSystemTime(NOW);
  settingsUpdate("timer", { mode: "pomodoro", hardMode: false, autoRun: "off", takeover: false, taskEta: false, lengths: { ...settings.get().timer.lengths, pomodoro: 25, short: 5, long: 15 } });
  tasks.set([]); focusPick.set(null); parked.set([]); parkingReview.set(EMPTY_PARKING_REVIEW); stats.set({ chunks: [], tasksDone: [] });
  timer.set({ ...INITIAL_TIMER, segId: `idle-${Math.random()}` }); timerUndo.set(null);
});
afterEach(async () => { vi.clearAllTimers(); vi.useRealTimers(); await flushAll(); vi.unstubAllGlobals(); });

it.each(["reset", "skip"] as const)("%s then undo carries the running block on without counting the gap or any time twice", action => {
  timerActions.start(); pass(10 * MIN);
  const { segId, round } = timer.get();
  timerActions[action]();
  expect(focusMs()).toBe(10 * MIN);
  expect(offered()).toBe(true);
  pass(3000); timerActions.undo();
  expect(timer.get()).toMatchObject({ segId, round, segment: "focus", startedAt: Date.now(), elapsedBefore: 10 * MIN, creditedUpTo: 10 * MIN, frozenTotal: 25 * MIN });
  expect(focusMs()).toBe(10 * MIN);
  pass(15 * MIN); timerActions.complete(segId);
  expect(focusMs()).toBe(25 * MIN);
  expect(finished()).toBe(1);
  expect(sessionLog(stats.get(), [])[0].sessions).toHaveLength(1);
  expect(timer.get()).toMatchObject({ segment: "short", round: round + 1 });
});

it("restores a paused block exactly as paused, with its earlier credit", () => {
  timerActions.start(); pass(4 * MIN); timerActions.pause(); pass(MIN);
  const before = timer.get();
  timerActions.reset(); pass(1000); timerActions.undo();
  expect(timer.get()).toEqual(before);
  expect(focusMs()).toBe(4 * MIN);
});

it("puts a skipped break back", () => {
  timer.set({ ...INITIAL_TIMER, segId: "break", segment: "long", round: 4, startedAt: Date.now(), frozen: true, frozenTotal: 15 * MIN });
  pass(MIN); timerActions.skip();
  expect(timer.get().round).toBe(0);
  timerActions.undo();
  expect(timer.get()).toMatchObject({ segId: "break", segment: "long", round: 4, elapsedBefore: MIN });
  expect(stats.get().chunks.reduce((sum, c) => sum + c.ms, 0)).toBe(MIN);
});

it("undoes a switch to another tab of a block in progress, but offers nothing for an idle one", () => {
  timerActions.goTo("short");
  expect(offered()).toBe(false);
  timerActions.goTo("focus"); timerActions.start(); pass(2 * MIN); timerActions.goTo("short");
  expect(timerUndo.get()?.message).toBe("Switched to Short break.");
  timerActions.undo();
  expect(timer.get()).toMatchObject({ segment: "focus", elapsedBefore: 2 * MIN });
});

it("takes back a finished stopwatch: the session is open again, and finishing it later counts one session", async () => {
  settingsUpdate("timer", { mode: "stopwatch" });
  parked.set([{ id: "thought", at: NOW, text: "Later", segment: "focus", status: "open" }]);
  parkingReview.set({ ...EMPTY_PARKING_REVIEW, boundary: "session" });
  const quiet = parkingReview.get();
  timerActions.start(); pass(30 * MIN);
  const { segId, round } = timer.get();
  timerActions.skip();
  expect(finished()).toBe(1);
  expect(parkingReview.get().review).not.toBeNull();
  timerActions.undo();
  expect(finished()).toBe(0);
  expect(focusMs()).toBe(30 * MIN);
  expect(parkingReview.get()).toEqual(quiet);
  expect(timer.get()).toMatchObject({ segId, round, elapsedBefore: 30 * MIN });
  await flushAll();
  expect(await dbGet("stats")).toEqual(stats.get());
  expect(await dbGet("timer")).toEqual(timer.get());
  pass(5 * MIN); timerActions.skip();
  expect(focusMs()).toBe(35 * MIN);
  expect(finished()).toBe(1);
  expect(parkingReview.get().review).not.toBeNull();
  expect(statsOverview(stats.get(), "all", Date.now()).totals.focusMs).toBe(35 * MIN);
});

it("works once, and a second undo changes nothing", () => {
  timerActions.start(); pass(MIN); timerActions.reset(); timerActions.undo();
  const { chunks } = stats.get(), restored = timer.get();
  expect(timerActions.undo()).toMatchObject({ ok: false });
  expect(timer.get()).toBe(restored);
  expect(stats.get().chunks).toBe(chunks);
});

it("only the newest of two quick skips can be undone", () => {
  timerActions.start(); pass(MIN); timerActions.skip();
  timerActions.start(); pass(1000); timerActions.skip(); timerActions.undo();
  expect(timer.get()).toMatchObject({ segment: "short", elapsedBefore: 1000 });
  expect(timerActions.undo()).toMatchObject({ ok: false });
});

it.each([
  ["five seconds pass", () => pass(5000)],
  ["the next block starts", () => timerActions.start()],
  ["the clock moves back", () => vi.setSystemTime(Date.now() - MIN)],
  ["the timer mode changes", () => settingsUpdate("timer", { mode: "countdown" })],
  ["another block replaces it", () => timer.set({ ...INITIAL_TIMER, segId: "imported" })],
])("refuses once %s", (_name, change) => {
  timerActions.start(); pass(MIN); timerActions.skip(); change();
  const state = timer.get(), chunks = stats.get().chunks;
  expect(timerActions.undo()).toMatchObject({ ok: false, reason: "stale-segment" });
  expect(timer.get()).toBe(state);
  expect(stats.get().chunks).toBe(chunks);
});

it("offers nothing when nothing was in progress, or when Hard mode refused", () => {
  timerActions.reset(); expect(timerUndo.get()).toBeNull();
  timerActions.skip(); expect(timerUndo.get()).toBeNull();
  timerActions.goTo("focus");
  settingsUpdate("timer", { hardMode: true });
  timerActions.start(); pass(MIN);
  expect(timerActions.reset()).toMatchObject({ ok: false, reason: "hard-mode" });
  expect(timerUndo.get()).toBeNull();
});

it("locks the restored block when Hard mode was switched on in between", () => {
  timerActions.start(); pass(MIN); timerActions.reset();
  settingsUpdate("timer", { hardMode: true }); timerActions.undo();
  expect(timer.get()).toMatchObject({ hardLocked: true, elapsedBefore: MIN });
});

it("gives the rest of the block to a task picked in between, and leaves its earlier time where it was", () => {
  tasks.set([{ id: "one", title: "One", done: false, parentId: null, estMin: null }, { id: "two", title: "Two", done: false, parentId: null, estMin: null }] as unknown as ReturnType<typeof tasks.get>);
  focusPick.set("one"); timerActions.start(); pass(MIN); timerActions.reset();
  focusPick.set("two"); timerActions.undo(); pass(2 * MIN); timerActions.pause();
  expect(stats.get().chunks.map(c => [c.taskId, c.ms])).toEqual([["one", MIN], ["two", 2 * MIN]]);
});

it("answers the Mac pill and floating timer's bridge command", async () => {
  timerActions.start(); pass(MIN); await runTimerCommand("skip");
  expect(await runTimerCommand("undo")).toEqual({ ok: true });
  expect(timer.get()).toMatchObject({ segment: "focus", elapsedBefore: MIN });
  expect(await runTimerCommand("undo")).toMatchObject({ ok: false, reason: "stale-segment" });
});

it("clears its own offer after five seconds", () => {
  timerActions.start(); pass(MIN); timerActions.reset();
  vi.advanceTimersByTime(4999); expect(timerUndo.get()).not.toBeNull();
  vi.advanceTimersByTime(1); expect(timerUndo.get()).toBeNull();
});
