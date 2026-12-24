/** How long a running block waits without pointer or keyboard before the screen steps back to the time alone. */
export const QUIET_AFTER_MS = 4000;
const WAKE_EVENTS = ["pointermove", "pointerdown", "keydown", "focusin"] as const;

/**
 * While installed, marks `root` once nothing has been touched for `delay` ms, and clears the mark on any pointer, key or
 * keyboard focus. `focusQuiet` is for a running block: Polish.css fades everything but the time, the task and the round
 * markers. `startQuiet` is for the screen before a block: only the quote and the footer links fade, every button stays.
 * Returns the cleanup, which also clears the mark.
 */
export function installQuietRun(root: { dataset: Record<string, string | undefined> }, target: Pick<EventTarget, "addEventListener" | "removeEventListener">, delay = QUIET_AFTER_MS, mark: "focusQuiet" | "startQuiet" = "focusQuiet"): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wake = () => {
    delete root.dataset[mark];
    clearTimeout(timer);
    timer = setTimeout(() => { root.dataset[mark] = "true"; }, delay);
  };
  wake();
  WAKE_EVENTS.forEach((name) => target.addEventListener(name, wake, { passive: true }));
  return () => {
    clearTimeout(timer);
    WAKE_EVENTS.forEach((name) => target.removeEventListener(name, wake));
    delete root.dataset[mark];
  };
}
