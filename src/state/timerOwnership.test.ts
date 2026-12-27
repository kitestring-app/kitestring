import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn() }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn().mockResolvedValue(false), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));
class Channel {
  static all: Channel[] = [];
  listeners: ((event: { data: unknown }) => void)[] = [];
  postMessage = vi.fn();
  constructor() { Channel.all.push(this); }
  addEventListener(_type: string, listener: (event: { data: unknown }) => void) { this.listeners.push(listener); }
  receive(data: unknown) { this.listeners.forEach(fn => fn({ data })); }
}
let grant: () => Promise<void>;
let m: Awaited<ReturnType<typeof setup>>;
async function setup() {
  const [t, a, r, p, s, e, f] = await Promise.all([import("./timer"), import("./returnActivity"), import("./parkingReview"), import("./parked"), import("./settings"), import("./timerEngine"), import("../lib/store")]);
  await Promise.all([t.timer.ready, a.returnActivity.ready, r.parkingReview.ready, p.parked.ready, s.calmFoundationReady]);
  return { ...t, ...a, ...r, ...p, ...s, ...e, ...f };
}
beforeEach(async () => {
  vi.resetModules(); Channel.all = [];
  vi.stubGlobal("indexedDB", new IDBFactory()); vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("navigator", { locks: { request: vi.fn((_name, callback) => { grant = callback; return new Promise<void>(() => {}); }) } });
  vi.stubGlobal("window", { addEventListener: vi.fn(), desktop: { armAlarm: vi.fn().mockResolvedValue(true), disarmAlarm: vi.fn(), release: vi.fn(), cancelSpeech: vi.fn() } });
  vi.stubGlobal("document", { addEventListener: vi.fn(), visibilityState: "visible" });
  m = await setup();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); vi.setSystemTime(1_800_000_000_000);
  m.settingsUpdate("timer", { ...m.STRONG_PATCH, autoRun: "always" });
  m.startTicker(); await new Promise<void>(resolve => queueMicrotask(resolve));
});
afterEach(async () => { vi.restoreAllMocks(); vi.clearAllTimers(); vi.useRealTimers(); await m.flushReadyStores(); vi.unstubAllGlobals(); });
const commandChannel = () => Channel.all[1];
it.each(["running", "paused", "paused-hard", "frozen-zero", "stats-only"])("follower restore preserves the owner's %s timer and latest credit", async mode => {
  await m.acquireTimerOwnership();
  m.settingsUpdate("timer", { hardMode: false });
  const { stats } = await import("./stats");
  const { dbGet } = await import("../lib/db");
  const owner = { ...m.INITIAL_TIMER, segId: "owner-block", startedAt: mode === "running" ? Date.now() : null,
    elapsedBefore: mode === "frozen-zero" ? 0 : 1000, frozen: true, frozenTotal: 60_000, hardLocked: mode === "paused-hard" };
  m.timer.set(owner);
  const chunk = { id: "owner-credit", segId: owner.segId, kind: "focus" as const, segment: "focus" as const, start: Date.now(), ms: 1000, completed: false };
  stats.set({ chunks: [chunk], tasksDone: [] });
  await m.flushReadyStores();
  const archive = { ...chunk, id: "archive", segId: "archive-block" };
  const entries: [string, unknown][] = [["stats", { chunks: [archive, { ...chunk, ms: 1 }], tasksDone: [] }]];
  if (mode !== "stats-only") entries.push(["timer", { ...m.INITIAL_TIMER, segId: "imported" }]);
  commandChannel().receive({ type: "timer-request", id: "follower-restore", request: { kind: "owned", action: "restore-stores", expected: m.recoveryCommand(), payload: entries } });
  await m.flushReadyStores();
  expect(m.timer.get()).toEqual(owner);
  expect(stats.get().chunks).toEqual([archive, chunk]);
  expect(await dbGet("timer")).toEqual(owner);
  expect(await dbGet("stats")).toEqual(stats.get());
  await vi.waitFor(() => expect(commandChannel().postMessage).toHaveBeenCalledWith({ type: "timer-result", id: "follower-restore", result: { ok: true, keptTimer: true } }));
});
it("round5 follower gap checks cannot overwrite an acknowledgement; purposeful edits forward only a timestamp", async () => {
  const stale = { version: 1 as const, lastPurposefulAt: Date.now() - 3 * 86_400_000, pendingGap: "gap:old", acknowledgedGap: null, acknowledgedRound: null, uncertain: false };
  Channel.all[0].receive({ type: "write", entries: [["returnActivity", stale]] });
  m.checkReturnActivity();
  expect(m.returnActivity.get()).toEqual(stale);
  m.purposefulAction();
  await m.flushReadyStores(); await Promise.resolve();
  expect(m.returnActivity.get()).toEqual(stale);
  const request = commandChannel().postMessage.mock.calls.find(([message]) => message.type === "timer-request")![0];
  expect(request.request).toEqual({ kind: "activity", at: Date.now() });
  const acknowledged = { ...stale, pendingGap: null, acknowledgedGap: "gap:old", lastPurposefulAt: Date.now() + 1 };
  Channel.all[0].receive({ type: "write", entries: [["returnActivity", acknowledged]] });
  vi.setSystemTime(Date.now() + 10); // The owner answered after the follower stamped its edit.
  await m.acquireTimerOwnership();
  commandChannel().receive(request);
  await m.flushReadyStores();
  expect(m.returnActivity.get()).toEqual(acknowledged);
  commandChannel().receive({ type: "timer-result", id: request.id, result: { ok: true } });
});
it("round5 promotion settles a received expired timer quietly, even with a healthy follower heartbeat", async () => {
  const mono = performance.now(), now = Date.now();
  vi.spyOn(performance, "now").mockImplementation(() => mono + Date.now() - now);
  Channel.all[0].receive({ type: "write", entries: [["timer", { ...m.INITIAL_TIMER, segId: "received-run", startedAt: now, frozen: true, frozenTotal: 60_000 }]] });
  vi.advanceTimersByTime(180_000);
  expect(m.storeSource("timer")).toBe("received");
  expect(m.timer.get().startedAt).toBe(now);
  vi.mocked(window.desktop!.armAlarm!).mockClear();
  await m.acquireTimerOwnership();
  expect(m.timer.get()).toMatchObject({ startedAt: null, boundary: { id: "received-run", missed: true } });
  expect(window.desktop!.armAlarm).not.toHaveBeenCalled();
  expect((await import("../ui/timer/TransitionStore")).transitionStore.get()).toBeNull();
});

it.each(["open", "session", "never"] as const)("round5 follower review control %s preserves the owner's cursor and rejects a replaced review", async choice => {
  m.parked.set([{ id: "one", text: "First", at: Date.now(), segment: "focus", status: "open" }, { id: "two", text: "Next", at: Date.now(), segment: "focus", status: "open" }]);
  const stale = { ...m.parkingReview.get(), deferred: true, review: { id: "review", itemIds: ["one", "two"], cursor: 0 } };
  Channel.all[0].receive({ type: "write", entries: [["parkingReview", stale]] });
  if (choice === "open") m.openParkingReview(); else m.chooseReviewBoundary(choice);
  await m.flushReadyStores(); await Promise.resolve();
  expect(m.parkingReview.get()).toEqual(stale);
  const request = commandChannel().postMessage.mock.calls.find(([message]) => message.type === "timer-request")![0];
  const current = { ...stale, review: { ...stale.review, cursor: 1 } };
  Channel.all[0].receive({ type: "write", entries: [["parkingReview", current]] });
  await m.acquireTimerOwnership();
  commandChannel().receive(request); await m.flushReadyStores();
  expect(m.parkingReview.get()).toMatchObject({ review: current.review, deferred: choice !== "open", boundary: choice === "open" ? stale.boundary : choice });
  const newer = { ...current, review: { ...current.review, id: "new-review" } };
  m.parkingReview.set(newer);
  commandChannel().receive(request); await m.flushReadyStores();
  expect(m.parkingReview.get()).toEqual(newer);
  commandChannel().receive({ type: "timer-result", id: request.id, result: { ok: true } });
});

it("Grok 1: loading a follower from disk never stamps or saves its stale clock", async () => {
  const db = await import("../lib/db");
  const saved = { ...m.INITIAL_TIMER, segId: "disk-run", startedAt: Date.now(), frozen: true, frozenTotal: 300_000, creditedUpTo: 750 };
  await db.dbSet("timer", saved);
  vi.resetModules(); Channel.all = [];
  m = await setup(); m.startTicker(); await m.timerHydrationReady;
  const write = vi.spyOn(await import("../lib/db"), "dbSetMany");
  await m.flushReadyStores();
  expect(m.timer.get().reentry).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
  expect(await db.dbGet("timer")).toEqual(saved);
  await m.acquireTimerOwnership();
  expect(m.timer.get().reentry).toEqual(expect.any(String));
});
it.each(["received", "disk"])("Grok 2: an expired %s run cannot auto-run when the lock arrives before hydration", async source => {
  vi.resetModules(); Channel.all = [];
  const db = await import("../lib/db");
  const expired = { ...m.INITIAL_TIMER, segId: "expired-before-load", startedAt: Date.now() - 70_000, frozen: true, frozenTotal: 60_000 };
  if (source === "disk") await db.dbSet("timer", expired);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const read = db.dbGet;
  vi.spyOn(db, "dbGet").mockImplementation(async key => { const value = await read(key); await blocked; return value; });
  const clock = await import("./timer");
  const settings = await import("./settings");
  clock.startTicker();
  if (source === "received") Channel.all[0].receive({ type: "write", entries: [["timer", expired]] });
  void grant();
  vi.mocked(window.desktop!.armAlarm!).mockClear();
  vi.advanceTimersByTime(1000);
  expect(clock.timer.get().boundary).toBeUndefined();
  expect(window.desktop!.armAlarm).not.toHaveBeenCalled();
  release(); await clock.timerHydrationReady;
  settings.settingsUpdate("timer", { ...settings.STRONG_PATCH, autoRun: "always" });
  await vi.waitFor(() => expect(clock.timer.get()).toMatchObject({ startedAt: null, boundary: { id: expired.segId, missed: true } }));
  expect(window.desktop!.armAlarm).not.toHaveBeenCalled();
  const chunks = (await import("./stats")).stats.get().chunks;
  expect(chunks.filter(c => c.kind === "focus").reduce((sum, chunk) => sum + chunk.ms, 0)).toBe(0);
  expect(chunks).toMatchObject([{ kind: "break", away: true, ms: expect.any(Number) }]);
  m = { ...m, ...clock, ...(await import("../lib/store")) };
});
it.each(["accepted", "dismissed"] as const)("Grok 3: a follower's %s offer is applied only by the owner and refuses a stale run", async choice => {
  const tiny = await import("./tinyStarts");
  const progression = { version: 1, finished: ["a", "b"], offer: "available" };
  Channel.all[0].receive({ type: "write", entries: [["tinyStarts", progression]] });
  const expected = m.recoveryCommand();
  const result = m.requestLongerOffer(expected, choice, [...progression.finished]);
  await m.flushReadyStores(); await Promise.resolve();
  expect(tiny.tinyStarts.get().offer).toBe("available");
  expect(m.timer.get().startedAt).toBeNull();
  const request = commandChannel().postMessage.mock.calls.find(([message]) => message.type === "timer-request")![0];
  await m.acquireTimerOwnership();
  commandChannel().receive(request);
  await vi.waitFor(() => expect(tiny.tinyStarts.get().offer).toBe(choice));
  expect(m.timer.get().startedAt === null).toBe(choice === "dismissed");
  commandChannel().receive({ type: "timer-result", id: request.id, result: { ok: true } }); await result;
  m.timerActions.stop();
  tiny.tinyStarts.set({ version: 1, finished: ["a", "b"], offer: "available" });
  const current = m.timer.get();
  expect(await m.requestLongerOffer(expected, "accepted", progression.finished)).toBe(false);
  expect(m.timer.get()).toBe(current);
  expect(tiny.tinyStarts.get().offer).toBe("available");
});

it("away presence is clock-owned and a follower cannot declare departure", async () => {
  const clock = m as typeof m & { clockPresence: { get(): unknown; set(value: unknown): void }; prepareTimerDeparture(): Promise<void> };
  expect(m.CLOCK_OWNED_KEYS).toContain("clockPresence");
  const presence = { segId: "present", lastAliveAt: Date.now(), ownerId: "leader" };
  Channel.all[0].receive({ type: "write", entries: [["clockPresence", presence], ["timer", { ...m.INITIAL_TIMER, segId: "present", startedAt: Date.now(), frozen: true, frozenTotal: 60_000 }]] });
  clock.clockPresence.set({ ...presence, departedAt: Date.now() });
  await clock.prepareTimerDeparture();
  expect(clock.clockPresence.get()).toEqual(presence);
});
it.each(["native", "web", "web departure"])("an already open follower continues the live run when its owner closes (%s)", async platform => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  if (platform !== "native") window.desktop = undefined;
  const at = Date.now();
  if (platform === "web departure") localStorage.setItem("custom-pomodoro:web-departure", JSON.stringify({ segId: "handoff", startedAt: at - 10_000, elapsedBefore: 0, at }));
  await (await import("../lib/db")).dbSetMany([["timer", { ...m.INITIAL_TIMER, segId: "handoff", startedAt: at - 10_000, frozen: true, frozenTotal: 60_000 }], ["clockPresence", { segId: "handoff", lastAliveAt: at, departedAt: at, ownerId: "old-owner" }]]);
  commandChannel().receive({ type: "clock-alive", segId: "handoff", ownerId: "old-owner" });
  await m.acquireTimerOwnership();
  expect(m.timer.get().startedAt).toBe(at - 10_000); expect(m.timer.get().reentry).toBeUndefined();
  expect((await import("./stats")).stats.get().chunks).toEqual([]);
  await m.flushReadyStores();
  expect(localStorage.getItem("custom-pomodoro:web-departure")).toBeNull();
});

it('promotion of a running legacy initial segment retains its cutoff before migration subscribers run', async () => {
  const now = Date.now(), db = await import('../lib/db');
  await db.dbSetMany([
    ['timer', { ...m.INITIAL_TIMER, startedAt: now - 2000, elapsedBefore: 1000, creditedUpTo: 1000 }],
    ['stats', { chunks: [{ id: 'known', segId: 'initial', kind: 'focus', segment: 'focus', start: now - 3000, ms: 1000, completed: false }], tasksDone: [] }],
  ]);
  vi.mocked(window.desktop!.armAlarm!).mockClear(); await m.acquireTimerOwnership();
  expect(m.timer.get()).toMatchObject({ startedAt: null, elapsedBefore: 1000 });
  expect(m.timer.get().segId).not.toBe('initial'); expect(window.desktop!.armAlarm).not.toHaveBeenCalled();
  const chunks = (await import('./stats')).stats.get().chunks;
  expect(chunks.filter(c=>c.kind==='focus').reduce((n,c)=>n+c.ms,0)).toBe(1000);
  expect(chunks.filter(c=>c.away)).toMatchObject([{ ms: 2000 }]);
});

it.each(["web", "desktop"])("runs an early %s Start when this renderer wins the pending leader lock", async surface => {
  const result = surface === "desktop" ? m.runTimerCommand("toggle") : m.timerActions.toggle();
  await vi.waitFor(() => expect(commandChannel().postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "timer-request" })));
  const request = commandChannel().postMessage.mock.calls.find(([message]) => message.type === "timer-request")![0];
  expect(m.timer.get().startedAt).toBeNull();
  void grant();
  await vi.waitFor(() => expect(m.timer.get().startedAt).not.toBeNull());
  const startedAt = m.timer.get().startedAt;
  if (surface === "desktop") expect(await result).toEqual({ ok: true });
  // A late delivery cannot toggle the newly started block back to paused.
  commandChannel().receive(request);
  await m.flushReadyStores();
  expect(m.timer.get().startedAt).toBe(startedAt);
});

it("does not lose Start when ownership arrives during the follower flush", async () => {
  const store = await import("../lib/store");
  const flush = store.flushReadyStores;
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const flushing = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(store, "flushReadyStores").mockImplementationOnce(async () => { await flush(); entered(); await blocked; });
  const result = m.runTimerCommand("toggle");
  await flushing;
  void grant();
  await vi.waitFor(() => expect(m.canWriteClockStore("timer")).toBe(true));
  release();
  await vi.waitFor(() => expect(m.timer.get().startedAt).not.toBeNull());
  expect(await result).toEqual({ ok: true });
});

it("finishes promotion when early native Start continues a saved completion boundary", async () => {
  Channel.all[0].receive({ type: "write", entries: [["timer", { ...m.timer.get(),
    boundary: { id: "saved-boundary", ended: "focus", at: Date.now(), missed: true } }]] });
  const result = m.runTimerCommand("toggle");
  await vi.waitFor(() => expect(commandChannel().postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "timer-request" })));
  void grant();
  await vi.waitFor(() => expect(m.timer.get().boundary).toBeUndefined());
  expect(await result).toEqual({ ok: true });
  expect(m.timer.get().startedAt).not.toBeNull();
});

it('follower label requests use the owner and survive handoff without adding time', async () => {
  const o = await import('./stopOutcomes'), stats = (await import('./stats')).stats;
  await m.acquireTimerOwnership(); m.settingsUpdate('timer', { hardMode: false, startChime: false });
  m.timerActions.start(); vi.setSystemTime(Date.now() + 5000); const id = m.timer.get().segId; m.timerActions.stop();
  await m.flushReadyStores(); const original = structuredClone(stats.get());
  let owns = false; m.registerClockOwner(() => owns);
  const saving = o.recordStopLabel(id);
  await vi.waitFor(() => expect(commandChannel().postMessage.mock.calls.some(([x]) => x.type === 'timer-request')).toBe(true));
  const message = commandChannel().postMessage.mock.calls.filter(([x]) => x.type === 'timer-request').at(-1)![0];
  expect(message.request).toMatchObject({ kind: 'owned', action: 'stop-label', payload: id }); expect(o.stopOutcomes.get()).toEqual({});
  owns = true; await m.acquireTimerOwnership(); // promotion replays the same pending request once
  await saving; expect(Object.keys(o.stopOutcomes.get())).toEqual([id]); expect(stats.get()).toEqual(original);
  commandChannel().receive(message); await m.flushReadyStores(); expect(Object.keys(o.stopOutcomes.get())).toEqual([id]); expect(stats.get()).toEqual(original);
});

it("CLI reads the owner and controls the actual timer without toggling on repeats", async () => {
  const send = (action: string) => m.runCliTimer(action, Date.now() + 1200);
  expect(await send("start")).toMatchObject({ ok: false });
  await m.acquireTimerOwnership();
  m.settingsUpdate("timer", { hardMode: false, startChime: false });
  expect(await send("status")).toMatchObject({ ok: true, timer: { status: "idle", segment: "focus" } });
  expect(await send("start")).toMatchObject({ timer: { status: "running" } });
  vi.setSystemTime(Date.now() + 3000);
  expect(await send("start")).toMatchObject({ timer: { status: "running", elapsed: 3 } });
  expect(await send("pause")).toMatchObject({ timer: { status: "paused", elapsed: 3 } });
  expect(await send("resume")).toMatchObject({ timer: { status: "running", elapsed: 3 } });
  expect(await send("skip")).toMatchObject({ timer: { status: "idle", segment: "short" } });
  expect(await send("stop")).toMatchObject({ timer: { status: "idle", segment: "focus" } });
  expect(await send("resume")).toMatchObject({ ok: false });
  expect(await m.runCliTimer("start", Date.now() - 1)).toMatchObject({ ok: false });
  expect(await send("endHardSession")).toMatchObject({ ok: false });
  m.settingsUpdate("timer", { hardMode: true });
  expect(await send("start")).toMatchObject({ timer: { hardLocked: true } });
  for (const action of ["pause", "stop", "skip"]) expect(await send(action)).toMatchObject({ ok: false, reason: "hard-mode" });
});

it("shares Undo with other windows, and a follower's Undo runs once on the owner", async () => {
  const { timerUndo } = await import("./timerUndo"), { stats } = await import("./stats");
  // As a follower: it hears the offer, and pressing Undo only sends a guarded request.
  const idle = { ...m.INITIAL_TIMER, segId: "after-reset" };
  Channel.all[0].receive({ type: "write", entries: [["timer", idle]] });
  const offer = { segId: "after-reset", message: "Focus reset.", until: Date.now() + 5000 };
  commandChannel().receive({ type: "timer-undo", offer });
  expect(timerUndo.get()).toEqual(offer);
  commandChannel().receive({ type: "timer-undo", offer: { segId: 1 } });
  expect(timerUndo.get()).toBeNull();
  m.timerActions.undo(); await m.flushReadyStores(); await Promise.resolve();
  expect(m.timer.get()).toEqual(idle);
  const stale = commandChannel().postMessage.mock.calls.find(([message]) => message.type === "timer-request")![0];
  expect(stale.request).toMatchObject({ kind: "control", action: "undo" });
  commandChannel().receive({ type: "timer-result", id: stale.id, result: { ok: true } });

  // As the owner: a new owner has nothing to undo, then two followers press Undo for the same reset.
  commandChannel().receive({ type: "timer-undo", offer });
  await m.acquireTimerOwnership();
  expect(timerUndo.get()).toBeNull();
  m.settingsUpdate("timer", { hardMode: false });
  m.timer.set({ ...m.INITIAL_TIMER, segId: "block", startedAt: Date.now() - 60_000, frozen: true, frozenTotal: 600_000 });
  m.timerActions.reset();
  expect(commandChannel().postMessage).toHaveBeenCalledWith({ type: "timer-undo", offer: { segId: m.timer.get().segId, message: "Focus reset.", until: Date.now() + 5000 } });
  const request = { kind: "control", expected: m.recoveryCommand(), action: "undo", args: [], noticeId: null };
  commandChannel().receive({ type: "timer-request", id: "first", request });
  commandChannel().receive({ type: "timer-request", id: "second", request });
  await m.flushReadyStores();
  expect(m.timer.get()).toMatchObject({ segId: "block", elapsedBefore: 60_000, creditedUpTo: 60_000, startedAt: Date.now() });
  expect(stats.get().chunks.map(chunk => chunk.ms)).toEqual([60_000]);
});
