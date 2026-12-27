import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), previewChime: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn(), watchAudioClock: vi.fn() }));
vi.mock("../audio/startChime", () => ({ playStartChime: vi.fn(), shouldStartChime: () => false }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn(), cancelCompanionSpeech: vi.fn(), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));
const MIN = 60_000, T0 = 1_800_000_000_000;
const published: DesktopControlSession[] = [];
const setPixelSync = vi.fn<(on: boolean | null) => Promise<PixelSyncStatus | null>>();
let request: ((command: DesktopControlCommand | DesktopCliRequest) => Promise<DesktopControlResult | DesktopCliResult>) | undefined;

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.resetModules();
  vi.useFakeTimers(); vi.setSystemTime(T0); vi.clearAllMocks();
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - T0);
  published.length = 0; request = undefined;
  setPixelSync.mockImplementation(async on => on ? "waiting" : "off");
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("document", { addEventListener: vi.fn() });
  vi.stubGlobal("window", { addEventListener: vi.fn(), desktop: { armAlarm: vi.fn().mockResolvedValue(true), disarmAlarm: vi.fn(), setPixelSync,
    publishControlSession: (s: DesktopControlSession) => published.push(s),
    onControlRequest: (fn: typeof request) => { request = fn; return () => { request = undefined; }; } } });
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup(patch: Partial<import("./settings").Settings["timer"]> = {}) {
  const t = await import("./timer");
  const { settings, DEFAULT_SETTINGS } = await import("./settings");
  const { tasks } = await import("./tasks");
  const { stats } = await import("./stats");
  const control = await import("./control");
  await Promise.all([t.timerHydrationReady, stats.ready]);
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, interruptionPrompt: false, ...patch } });
  t.startTicker();
  await control.connectControl();
  const focusMs = () => stats.get().chunks.filter(c => c.kind === "focus").reduce((sum, c) => sum + c.ms, 0);
  return { ...t, settings, tasks, stats, focusMs, control, run: (command: DesktopControlCommand) => request!(command) };
}

it("publishes the block once per change, not once per write or tick", async () => {
  const { timerActions } = await setup();
  expect(published.map(s => s.state)).toEqual(["idle"]);
  timerActions.start();
  await Promise.resolve();
  expect(published).toHaveLength(2);
  expect(published[1]).toMatchObject({ state: "running", kind: "focus", totalMs: 25 * MIN, startedAt: T0, endsAt: T0 + 25 * MIN, bankedMs: 0, hardLocked: false, task: null });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(published).toHaveLength(2);
  timerActions.pause();
  await Promise.resolve();
  expect(published.at(-1)).toMatchObject({ state: "paused", endsAt: null, bankedMs: 10_000 });
});

it("starts, pauses, resumes, resets and stops through the timer's own actions", async () => {
  const { run, focusMs } = await setup();
  expect(await run({ command: "pause" })).toMatchObject({ ok: false, reason: "not-running" });
  expect(await run({ command: "resume" })).toMatchObject({ ok: false, reason: "not-paused" });
  expect(await run({ command: "stop" })).toMatchObject({ ok: false, reason: "not-running" });
  expect(await run({ command: "start" })).toMatchObject({ ok: true, session: { state: "running", totalMs: 25 * MIN } });
  expect(await run({ command: "start" })).toMatchObject({ ok: false, reason: "already-running" });
  await vi.advanceTimersByTimeAsync(MIN);
  expect(await run({ command: "pause" })).toMatchObject({ ok: true, session: { state: "paused", bankedMs: MIN } });
  expect(await run({ command: "resume" })).toMatchObject({ ok: true, session: { state: "running", bankedMs: MIN } });
  await vi.advanceTimersByTimeAsync(MIN);
  expect(await run({ command: "reset" })).toMatchObject({ ok: true, session: { state: "idle", bankedMs: 0 } });
  expect(focusMs()).toBe(2 * MIN); // Partial credit holds.
  await run({ command: "start" });
  expect(await run({ command: "skip" })).toMatchObject({ ok: true, session: { state: "idle", kind: "break" } });
});

it("names the block that last ran out, and never one that was reset, stopped or skipped", async () => {
  const { run } = await setup();
  await run({ command: "start" });
  const first = published.at(-1)!.segId;
  await vi.advanceTimersByTimeAsync(3 * MIN);
  for (const command of ["reset", "start", "stop", "start", "skip"] as const) {
    if (command !== "start") await vi.advanceTimersByTimeAsync(MIN);
    expect(await run({ command })).toMatchObject({ ok: true, session: { finished: [] } });
  }
  await run({ command: "start", kind: "focus", minutes: 25 });
  const second = published.at(-1)!.segId;
  expect(second).not.toBe(first);
  await vi.advanceTimersByTimeAsync(25 * MIN + 500);
  expect(published.at(-1)).toMatchObject({ state: "idle", finished: [second] });
});

it("Hard mode refuses everything that would end or replace the block", async () => {
  const { run, timer } = await setup({ hardMode: true });
  expect(await run({ command: "start", kind: "focus", minutes: 25 })).toMatchObject({ ok: true, session: { hardLocked: true } });
  await vi.advanceTimersByTimeAsync(MIN);
  const before = timer.get();
  for (const command of [{ command: "pause" }, { command: "reset" }, { command: "stop" }, { command: "skip" }, { command: "start", kind: "focus", minutes: 50, replace: true }] as DesktopControlCommand[]) {
    expect(await run(command)).toMatchObject({ ok: false, reason: "hard-mode", session: { state: "running" } });
  }
  expect(timer.get()).toEqual(before);
});

it("runs one block of an asked length without changing the saved lengths", async () => {
  const { run, settings } = await setup();
  const lengths = settings.get().timer.lengths;
  expect(await run({ command: "start", kind: "break", minutes: 7 })).toMatchObject({ ok: true, session: { kind: "break", segment: "short", totalMs: 7 * MIN } });
  expect(await run({ command: "start", kind: "focus", minutes: 50 })).toMatchObject({ ok: false, reason: "busy" });
  expect(await run({ command: "start", kind: "focus", minutes: 50, replace: true })).toMatchObject({ ok: true, session: { kind: "focus", totalMs: 50 * MIN } });
  expect(settings.get().timer.lengths).toEqual(lengths);
});

it("a mode without breaks refuses one and keeps the block in progress", async () => {
  const { run } = await setup({ mode: "countdown" });
  await run({ command: "start" });
  expect(await run({ command: "start", kind: "break", minutes: 5, replace: true })).toMatchObject({ ok: false, reason: "no-breaks", session: { state: "running", kind: "focus" } });
});

it("joins a block from the desk with the same end, and a late one with only the time left", async () => {
  const { run, focusMs } = await setup();
  expect(await run({ command: "start", kind: "focus", minutes: 25, endsAt: T0 - 400 + 25 * MIN })).toMatchObject({ ok: true, session: { totalMs: 25 * MIN, endsAt: T0 - 400 + 25 * MIN } });
  await run({ command: "reset" });
  const counted = focusMs();
  expect(await run({ command: "start", kind: "focus", minutes: 25, endsAt: T0 + 10 * MIN })).toMatchObject({ ok: true, session: { totalMs: 10 * MIN, endsAt: T0 + 10 * MIN } });
  await vi.advanceTimersByTimeAsync(10 * MIN + 500);
  expect(focusMs() - counted).toBe(10 * MIN); // Never credits minutes this app did not see.
  expect(await run({ command: "start", kind: "focus", minutes: 25, endsAt: Date.now() - 1 })).toMatchObject({ ok: false, reason: "stale-segment" });
});

it.each([true, false])("a desk block can follow a finished one while its notice shows (takeover %s)", async takeover => {
  const { run } = await setup({ takeover });
  await run({ command: "start" });
  await vi.advanceTimersByTimeAsync(25 * MIN + 500);
  expect(published.at(-1)).toMatchObject({ state: "idle" });
  expect(await run({ command: "start", kind: "break", minutes: 5 })).toMatchObject({ ok: true, session: { state: "running", kind: "break", totalMs: 5 * MIN } });
});

it("adds and completes tasks", async () => {
  const { run, tasks, stats } = await setup();
  expect(await run({ command: "complete-task" })).toMatchObject({ ok: false, reason: "no-task" });
  const added = await run({ command: "add-task", title: " Read\nchapter 2 " });
  expect(added).toMatchObject({ ok: true, session: { task: { title: "Read chapter 2" } } });
  await run({ command: "add-task", title: "Twice" }); await run({ command: "add-task", title: "Twice" });
  expect(await run({ command: "complete-task", task: "Twice" })).toMatchObject({ ok: false, reason: "no-task" });
  expect(await run({ command: "complete-task" })).toMatchObject({ ok: true, session: { task: { title: "Twice" } } });
  expect(await run({ command: "complete-task", task: (added as { taskId: string }).taskId })).toMatchObject({ ok: true }); // Already done: stays done.
  expect(tasks.get().map(t => t.done)).toEqual([true, false, false]);
  expect(stats.get().tasksDone).toHaveLength(1);
});

it("the Quillperch sync follows the default until chosen, and stays out of account sync and backups", async () => {
  const { control } = await setup();
  await control.connectPixelSync();
  expect(setPixelSync.mock.calls).toEqual([[null]]);
  control.pixelSync.set({ enabled: true });
  await Promise.resolve(); await Promise.resolve();
  expect(setPixelSync).toHaveBeenLastCalledWith(true);
  expect(control.pixelSyncStatus.get()).toBe("waiting");
  expect((await import("../lib/sync")).SYNC_KEYS).not.toContain("pixelSync");
  expect((await import("../lib/backup")).BACKUP_KEYS).not.toContain("pixelSync");
});

it("the command line reads and switches the sync, and the choice is kept", async () => {
  const { control, run } = await setup();
  setPixelSync.mockImplementation(async on => on === false ? "off" : "connected");
  await control.connectPixelSync();
  expect(await run({ command: "kindle" })).toMatchObject({ ok: true, kindle: { on: true, status: "connected" } });
  expect(control.pixelSync.get()).toEqual({ enabled: null });
  expect(await run({ command: "kindle", on: false })).toMatchObject({ kindle: { on: false, status: "off" } });
  expect(control.pixelSync.get()).toEqual({ enabled: false });
  setPixelSync.mockResolvedValue("waiting");
  const reply = run({ command: "kindle", on: true });
  await vi.advanceTimersByTimeAsync(1000);
  expect(await reply).toMatchObject({ kindle: { on: true, status: "waiting" } });
});

it("the loopback timer API comes in the same way", async () => {
  const { control } = await setup();
  expect(await control.runControlCommand({ cli: "start", expires: Date.now() + 1000 })).toMatchObject({ ok: true, timer: { status: "running", segment: "focus" } });
  expect(await control.runControlCommand({ cli: "pause", expires: Date.now() - 1 })).toEqual({ ok: false, reason: "unavailable" });
});

it("changes saved lengths together and keeps the frozen block and countdown intact", async () => {
  const { run, settings } = await setup();
  expect(await run({ command: "lengths" })).toMatchObject({ lengths: { focus: 25, break: 5, longBreak: 15, rounds: 4 } });
  await run({ command: "start" });
  const before = settings.get(), changes = vi.fn();
  settings.subscribe(changes);
  for (const patch of [{}, { focus: 30, break: 0 }, { longBreak: 601 }, { rounds: 13 }, { rounds: 1.5 }, { focus: 20, mode: "5217" }]) {
    expect(await run({ command: "set-lengths", ...patch })).toMatchObject({ ok: false, reason: "invalid-command" });
  }
  expect(settings.get()).toBe(before);
  const lengths = { focus: 600, break: 1, longBreak: 25, rounds: 12 };
  expect(await run({ command: "set-lengths", ...lengths })).toMatchObject({ ok: true, lengths, session: { totalMs: 25 * MIN, endsAt: T0 + 25 * MIN } });
  expect(changes).toHaveBeenCalledTimes(1);
  expect(settings.get().timer.lengths.countdown).toBe(60);
  await run({ command: "reset" });
  expect(await run({ command: "set-lengths", rounds: 1 })).toMatchObject({ lengths: { ...lengths, rounds: 1 }, session: { totalMs: 600 * MIN } });
});

it("lists, reads and writes only the timer controls, using the stored types and Hard mode latch", async () => {
  const { run, settings } = await setup();
  const choices = { autoRun: "cycle", countdownRepeat: true, display: "hidden", ticking: "breaks", tickStyle: "wood", alertVolume: 0, tickVolume: 0.4, hardMode: true };
  for (const [name, value] of Object.entries(choices)) {
    expect(await run({ command: "settings", name, value })).toMatchObject({ ok: true, settings: { [name]: value } });
    expect(await run({ command: "settings", name })).toMatchObject({ ok: true, settings: { [name]: value } });
  }
  expect((await run({ command: "settings" }) as { settings: unknown }).settings).toEqual(choices);
  const before = settings.get();
  for (const fields of [{ name: "mode" }, { name: "__proto__" }, { name: "constructor" }, { name: "hardMode", value: "false" },
    { name: "autoRun", value: "sometimes" }, { name: "alertVolume", value: 1.1 }, { value: true }, { name: "display", value: "elapsed", other: 1 }]) {
    expect(await run({ command: "settings", ...fields })).toMatchObject({ ok: false, reason: "invalid-command" });
  }
  await run({ command: "start" });
  expect(await run({ command: "settings", name: "hardMode", value: false })).toMatchObject({ ok: false, reason: "hard-mode", session: { hardLocked: true } });
  expect(settings.get()).toBe(before);
});

it("marks the effective open subtask and picks by open row or unambiguous title", async () => {
  const { run, tasks } = await setup();
  expect(await run({ command: "list-tasks" })).toMatchObject({ tasks: [] });
  tasks.set(["Closed", "Parent", "Child", "Other", "Other"].map((title, i) => ({
    id: String(i), title, done: i === 0, createdAt: T0, parentId: i === 2 ? "1" : undefined,
  })));
  expect(await run({ command: "list-tasks" })).toMatchObject({ tasks: [
    { id: "1", current: false }, { id: "2", current: true }, { id: "3", current: false }, { id: "4", current: false },
  ] });
  expect(await run({ command: "pick-task", task: "3" })).toMatchObject({ ok: true, taskId: "3", session: { task: { id: "3" } } });
  for (const task of ["Other", "Closed", "5", "0", " "]) {
    expect(await run({ command: "pick-task", task })).toMatchObject({ ok: false, session: { task: { id: "3" } } });
  }
  expect(await run({ command: "pick-task", task: "Parent" })).toMatchObject({ ok: true, session: { task: { id: "2" } } });
});

it("reports today's saved focus across midnight and counts only finished focus blocks without writes", async () => {
  const { run, stats, timer } = await setup();
  expect(await run({ command: "stats-today" })).toMatchObject({ stats: { minutes: 0, blocks: 0 } });
  const midnight = new Date(T0).setHours(0, 0, 0, 0);
  vi.setSystemTime(midnight + 60 * MIN);
  const focus = { kind: "focus", segment: "focus", completed: true, ms: 10 * MIN } as const;
  stats.set({ tasksDone: [], chunks: [
    { ...focus, id: "old", start: midnight - 20 * MIN },
    { ...focus, id: "overnight", start: midnight - 5 * MIN },
    { ...focus, id: "partial", start: midnight + 10 * MIN, completed: false },
    { ...focus, id: "break", start: midnight + 20 * MIN, kind: "break", segment: "short" },
  ] });
  const history = stats.get(), block = timer.get();
  expect(await run({ command: "stats-today" })).toMatchObject({ ok: true, stats: { minutes: 15, blocks: 1 } });
  expect(stats.get()).toBe(history);
  expect(timer.get()).toBe(block);
});

it("rejects extra fields and leaves quit accounting to the normal departure guard", async () => {
  const { run, focusMs, prepareTimerDeparture } = await setup();
  for (const command of ["open", "quit", "stats-today", "lengths", "list-tasks"] as const) {
    expect(await run({ command, extra: true } as DesktopControlCommand)).toMatchObject({ ok: false, reason: "invalid-command" });
  }
  expect(await run({ command: "open" })).toMatchObject({ ok: true });
  await run({ command: "start" });
  await vi.advanceTimersByTimeAsync(2 * MIN);
  expect(await run({ command: "quit" })).toMatchObject({ ok: true, session: { state: "running" } });
  expect(focusMs()).toBe(0);
  await prepareTimerDeparture();
  expect(focusMs()).toBe(2 * MIN);
});

it("plain start is refused while an ended block waits for its answer; a block with a length still starts", async () => {
  const { run, timer, timerActions } = await setup({ takeover: false, autoRun: "off" });
  timerActions.start();
  await vi.advanceTimersByTimeAsync(25 * MIN + 500);
  expect(timer.get().boundary).toBeTruthy();
  const reply = await run({ command: "start" });
  expect(reply).toMatchObject({ ok: false, reason: "unavailable" });
  expect(timer.get().startedAt).toBeNull();
  expect(await run({ command: "start", kind: "break", minutes: 5 })).toMatchObject({ ok: true, session: { kind: "break", state: "running", totalMs: 5 * MIN } });
});

it("reads and sets lengths when a saved length holds part of a minute", async () => {
  const { run, settings } = await setup();
  settings.set({ ...settings.get(), timer: { ...settings.get().timer, lengths: { ...settings.get().timer.lengths, short: 7.5 } } });
  expect(await run({ command: "lengths" })).toMatchObject({ ok: true, lengths: { focus: 25, break: 7.5 } });
  expect(await run({ command: "set-lengths", focus: 30 })).toMatchObject({ ok: true, lengths: { focus: 30, break: 7.5 } });
});

it("pins a next action from outside, once, and never as an empty change", async () => {
  const { run } = await setup();
  const { intent } = await import("./intent");
  expect(await run({ command: "set-action", action: " Outline\nthe intro " })).toMatchObject({ ok: true });
  expect(intent.get()).toMatchObject({ action: "Outline the intro", rev: 1 });
  expect(await run({ command: "set-action", action: "Outline the intro" })).toMatchObject({ ok: true });
  expect(intent.get().rev).toBe(1);
  expect(await run({ command: "set-action", action: "x".repeat(501) })).toMatchObject({ ok: false });
});
