import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QUIET_AFTER_MS, installQuietRun } from "./quietRun";

const idle = () => false;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("goes quiet only after the wait, and any pointer or key brings the screen back and restarts the wait", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  const target = new EventTarget();
  const stop = installQuietRun(root, target, undefined, undefined, idle);
  vi.advanceTimersByTime(QUIET_AFTER_MS - 1);
  expect(root.dataset.focusQuiet).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(root.dataset.focusQuiet).toBe("true");
  for (const name of ["pointermove", "pointerdown", "keydown", "focusin", "wheel", "touchmove"]) {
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
  const stop = installQuietRun(root, target, 100, undefined, idle);
  vi.advanceTimersByTime(100);
  stop();
  expect(root.dataset.focusQuiet).toBeUndefined();
  target.dispatchEvent(new Event("pointermove"));
  vi.advanceTimersByTime(1000);
  expect(root.dataset.focusQuiet).toBeUndefined();
});

it("marks the start screen separately, so only the quote and footer fade there", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  const target = new EventTarget();
  const stop = installQuietRun(root, target, 100, "startQuiet", idle);
  vi.advanceTimersByTime(100);
  expect(root.dataset).toEqual({ startQuiet: "true" });
  target.dispatchEvent(new Event("focusin"));
  expect(root.dataset.startQuiet).toBeUndefined();
  vi.advanceTimersByTime(100);
  stop();
  expect(root.dataset).toEqual({});
});

it("waits while something is in use, then goes quiet once it is not", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  let busy = true;
  const stop = installQuietRun(root, new EventTarget(), 100, "focusQuiet", () => busy);
  vi.advanceTimersByTime(500);
  expect(root.dataset.focusQuiet).toBeUndefined();
  busy = false;
  vi.advanceTimersByTime(100);
  expect(root.dataset.focusQuiet).toBe("true");
  stop();
});

it("drops the click of a finger that lands on something faded, once, and never a mouse click", () => {
  const root = { dataset: {} as Record<string, string | undefined> };
  // A target that says it is inside a faded group, or not.
  const target = Object.assign(new EventTarget(), { closest: () => (faded ? {} : null) });
  let faded = true, opacity = "0";
  vi.stubGlobal("getComputedStyle", () => ({ opacity }));
  const stop = installQuietRun(root, target, 100, "focusQuiet", idle);
  const press = (pointerType: string) => {
    target.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerType }));
    return target.dispatchEvent(new Event("click", { cancelable: true }));
  };
  vi.advanceTimersByTime(100);
  expect(press("touch")).toBe(false);
  expect(press("touch"), "the screen is back, so this one counts").toBe(true);
  vi.advanceTimersByTime(100);
  expect(press("mouse")).toBe(true);
  vi.advanceTimersByTime(100);
  opacity = "1";
  expect(press("touch"), "marked, but still in view: a footer link on a tablet").toBe(true);
  opacity = "0";
  vi.advanceTimersByTime(100);
  target.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerType: "touch" }));
  target.dispatchEvent(new Event("pointercancel"));
  expect(target.dispatchEvent(new Event("click", { cancelable: true })), "a scroll does not take a later click").toBe(true);
  vi.advanceTimersByTime(100);
  target.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerType: "touch" }));
  target.dispatchEvent(new Event("pointerup"));
  vi.advanceTimersByTime(500);
  expect(target.dispatchEvent(new Event("click", { cancelable: true })), "nor does a touch that never clicked").toBe(true);
  vi.advanceTimersByTime(100);
  faded = false;
  expect(press("touch"), "Pause and the time are not faded").toBe(true);
  stop();
});
