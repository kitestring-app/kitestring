/** How long a running block waits without pointer or keyboard before the screen steps back to the time alone. */
export const QUIET_AFTER_MS = 4000;
const WAKE_EVENTS = ["pointermove", "pointerdown", "keydown", "focusin"] as const;

/**
 * While installed, marks `root` with `data-focus-quiet` once nothing has been touched for `delay` ms, and clears the mark
 * on any pointer or key (Polish.css fades everything but the time, the task and the round markers). Returns the cleanup,
 * which also clears the mark.
 */
export function installQuietRun(root: { dataset: Record<string, string | undefined> }, target: Pick<EventTarget, "addEventListener" | "removeEventListener">, delay = QUIET_AFTER_MS): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const wake = () => {
    delete root.dataset.focusQuiet;
    clearTimeout(timer);
    timer = setTimeout(() => { root.dataset.focusQuiet = "true"; }, delay);
  };
  wake();
  WAKE_EVENTS.forEach((name) => target.addEventListener(name, wake, { passive: true }));
  return () => {
    clearTimeout(timer);
    WAKE_EVENTS.forEach((name) => target.removeEventListener(name, wake));
    delete root.dataset.focusQuiet;
  };
}
