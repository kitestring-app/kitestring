import "fake-indexeddb/auto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useLayoutEffect: () => {} }));
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn() }));
vi.mock("../audio/companion", () => ({ armCompanionWithSpeech: vi.fn().mockResolvedValue(false), cancelCompanionSpeech: vi.fn(), companionAvailable: vi.fn().mockResolvedValue(false), companionKnownUp: vi.fn(() => false), disarmCompanion: vi.fn() }));

const MIN = 60_000;
async function setup() {
  const [t, e, s, card] = await Promise.all([import("../state/timer"), import("../state/timerEngine"), import("../state/settings"), import("./RecoveryCard")]);
  await Promise.all([t.timer.ready, s.settings.ready, s.calmFoundationReady, t.timerHydrationReady]);
  s.settings.set({ ...s.DEFAULT_SETTINGS, timer: { ...s.DEFAULT_SETTINGS.timer, autoRun: "off", takeover: false, speak: false, notify: false } });
  const block = (minutes: number) => {
    t.timer.set({ ...e.INITIAL_TIMER, context: t.timer.get().context, segId: e.newSegId(), frozen: true, frozenTotal: minutes * MIN });
    t.timerActions.start();
  };
  const text = () => renderToStaticMarkup(createElement(card.RecoveryCard, { onChooseTask: () => {} }));
  return { ...t, block, text };
}
beforeEach(() => {
  vi.resetModules(); vi.stubGlobal("navigator", {}); vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("window", { addEventListener: vi.fn(), desktop: { armAlarm: vi.fn().mockResolvedValue(true), disarmAlarm: vi.fn(), release: vi.fn(), cancelSpeech: vi.fn(), onLifecycle: vi.fn() } });
  vi.stubGlobal("document", { addEventListener: vi.fn(), visibilityState: "visible" });
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.UTC(2026, 11, 27, 9));
  vi.spyOn(performance, "now").mockImplementation(() => Date.now() - Date.UTC(2026, 11, 27, 9)); // Awake, not asleep.
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([false, true])("a finished block shows its own length, not a total over earlier blocks (missed=%s)", async missed => {
  const m = await setup();
  m.block(18); vi.setSystemTime(Date.now() + 18 * MIN); m.timerActions.complete();
  expect(m.text()).toContain("You focused 18 min.");
  m.block(1); vi.setSystemTime(Date.now() + MIN); m.timerActions.complete(undefined, missed);
  expect(m.timer.get().context?.spentMs).toBe(19 * MIN); // Still kept for the pinned action.
  expect(m.text()).toContain("Your block is finished");
  expect(m.text()).toContain("You focused 1 min.");
});

it("a paused block shows only the time in that block", async () => {
  const m = await setup();
  m.block(18); vi.setSystemTime(Date.now() + 18 * MIN); m.timerActions.complete();
  m.block(25); vi.setSystemTime(Date.now() + 3 * MIN); m.timerActions.pause();
  expect(m.text()).toContain("Ready when you are");
  expect(m.text()).toContain("You focused 3 min.");
});
