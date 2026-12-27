import { timerActions } from "../state/timer";

/** Pause/start, skip and undo from anywhere: the Mac floating window goes through the bridge, every other surface runs locally. */
export function quickTimer(action: "toggle" | "skip" | "undo", native: boolean) {
  if (native) { void window.desktop?.timerControl?.(action); return; }
  timerActions[action]();
}


/**
 * The island's progress line as a CSS number. The timer view refreshes four times a second, but the line is about a
 * hundred pixels wide, so steps of 1/400 are under half a device pixel: the style only changes when the line would
 * actually move, and nothing is drawn in between.
 */
export function ringProgress(progress: number): string {
  return String(Math.round(Math.min(1, Math.max(0, progress)) * 400) / 400);
}
