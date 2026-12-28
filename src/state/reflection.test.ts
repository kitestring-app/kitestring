import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.hoisted(() => { vi.stubGlobal("navigator", {}); });
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), previewChime: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn(), playTimerTick: vi.fn(), watchAudioClock: vi.fn(() => vi.fn()) }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn().mockResolvedValue(false), cancelCompanionSpeech: vi.fn(), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));
import { appendToNotes, notes } from "./notes";
import { closeReflection, reflection, reflectionCurrent, reflectionHeading, settleReflection } from "./reflection";
import { DEFAULT_SETTINGS, settings, type Settings } from "./settings";
import { focusPick, tasks } from "./tasks";
import { timer, timerActions, totalMs } from "./timer";
import { INITIAL_TIMER } from "./timerEngine";

const at = new Date(2026, 11, 27, 14, 5).getTime();
const use = (patch: Partial<Settings["timer"]>) => settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, notify: false, speak: false, interruptionPrompt: false, ...patch } });
const shown = () => reflectionCurrent(reflection.get(), timer.get());
beforeEach(async () => {
  await Promise.all([notes.ready, timer.ready, settings.ready, tasks.ready, focusPick.ready, reflection.ready]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); vi.setSystemTime(at);
  vi.spyOn(performance, "now").mockImplementation(() => Date.now()); // Both clocks move together: a jump of one alone is time away.
  vi.stubGlobal("window", {});
  notes.set(""); focusPick.set(null); reflection.set(null);
  tasks.set([{ id: "t", title: "Write the report", done: false, createdAt: at }]);
  timer.set({ ...INITIAL_TIMER, segId: "one" });
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const finishBlock = () => { timerActions.start(); vi.setSystemTime(Date.now() + totalMs()!); timerActions.complete(); };

it("offers nothing until it is turned on", () => {
  use({}); finishBlock(); timerActions.stop();
  expect(reflection.get()).toBeNull();
});
it("offers a look back after a finished block, and the next focus block ends the offer", () => {
  use({ reflect: "block" }); finishBlock();
  expect(timer.get().segment).toBe("short");
  expect(shown()).toBe(true);
  expect(reflection.get()).toMatchObject({ segId: "one", task: "Write the report" });
  timerActions.start(); expect(shown()).toBe(true);
  timerActions.goTo("focus"); expect(shown()).toBe(true);
  timerActions.start(); expect(shown()).toBe(false);
  settleReflection(timer.get()); expect(reflection.get()).toBeNull();
});
it("offers it once at Stop for a session, but not after a few seconds of focus", () => {
  use({ reflect: "session" });
  timerActions.start(); vi.setSystemTime(at + 20_000); timerActions.stop();
  expect(reflection.get()).toBeNull();
  timerActions.start(); vi.setSystemTime(at + 20 * 60_000); timerActions.stop();
  expect(shown()).toBe(true);
  closeReflection(reflection.get()!.id); expect(reflection.get()).toBeNull();
});
it("adds each entry to the end of Notes under its own heading", async () => {
  vi.useRealTimers();
  notes.set("Existing");
  await appendToNotes(reflectionHeading({ id: "x", at, segId: "one", task: "Write\nthe report" }), "Got the outline done.");
  expect(notes.get()).toMatch(/^Existing\n\n## Looking back, .*\(Write the report\)\nGot the outline done\.$/);
});
