import { timer, timerHydrationReady, totalMs } from "./timer";
import type { TimerState } from "./timerEngine";

/** When the running focus block ends, as text: a time in ms, "open" for a stopwatch, or null outside running focus. */
export function focusSignal(s: TimerState, total: number | null) {
  if (s.segment !== "focus" || s.startedAt === null) return null;
  return total === null ? "open" : String(Math.round(s.startedAt + total - s.elapsedBefore));
}

/**
 * Web only: the Site Blocker extension (extension/) reads this attribute on Kitestring's own page.
 * It never leaves the browser. The Mac app answers the extension through its loopback timer API instead.
 */
export async function publishFocusSignal(root: HTMLElement = document.documentElement) {
  await timerHydrationReady;
  const publish = () => {
    const s = timer.get(), value = focusSignal(s, totalMs(s));
    if (value === null) delete root.dataset.focusUntil;
    else if (root.dataset.focusUntil !== value) root.dataset.focusUntil = value;
  };
  publish();
  return timer.subscribe(publish);
}
