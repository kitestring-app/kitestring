import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QUIET_AFTER_MS, installQuietRun } from "./quietRun";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("goes quiet only after the wait, and any pointer or key brings the screen back and restarts the wait", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  const target = new EventTarget();
  const stop = installQuietRun(root, target);
  vi.advanceTimersByTime(QUIET_AFTER_MS - 1);
  expect(root.dataset.focusQuiet).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(root.dataset.focusQuiet).toBe("true");
  for (const name of ["pointermove", "pointerdown", "keydown", "focusin"]) {
    target.dispatchEvent(new Event(name));
    expect(root.dataset.focusQuiet).toBeUndefined();
    vi.advanceTimersByTime(QUIET_AFTER_MS);
    expect(root.dataset.focusQuiet).toBe("true");
  }
  stop();
});

it("cleanup clears the mark, cancels the pending wait and stops listening", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  const target = new EventTarget();
  const stop = installQuietRun(root, target, 100);
  vi.advanceTimersByTime(100);
  stop();
  expect(root.dataset.focusQuiet).toBeUndefined();
  target.dispatchEvent(new Event("pointermove"));
  vi.advanceTimersByTime(1000);
  expect(root.dataset.focusQuiet).toBeUndefined();
});
