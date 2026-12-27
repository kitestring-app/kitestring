import { expect, it } from "vitest";
import { focusSignal } from "./focusSignal";
import { INITIAL_TIMER } from "./timerEngine";

const focus = { ...INITIAL_TIMER, segId: "a", segment: "focus" as const, startedAt: 10_000, elapsedBefore: 2_000 };

it("reports the end of a running focus block, counting time from before a pause", () => {
  expect(focusSignal(focus, 60_000)).toBe("68000");
});

it("marks a stopwatch, which has no end", () => {
  expect(focusSignal(focus, null)).toBe("open");
});

it("reports nothing while idle, paused or on a break", () => {
  expect(focusSignal({ ...focus, startedAt: null }, 60_000)).toBeNull();
  expect(focusSignal({ ...focus, segment: "short" }, 60_000)).toBeNull();
  expect(focusSignal({ ...focus, segment: "long" }, 60_000)).toBeNull();
});
