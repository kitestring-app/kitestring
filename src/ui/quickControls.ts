import { timerActions } from "../state/timer";

/** Pause/start and skip from anywhere: the Mac floating window goes through the bridge, every other surface runs locally. */
export function quickTimer(action: "toggle" | "skip", native: boolean) {
  if (native) { void window.desktop?.timerControl?.(action); return; }
  if (action === "toggle") timerActions.toggle(); else timerActions.skip();
}


/**
 * The island's progress line as a CSS number. The timer view refreshes four times a second, but the line is about a
 * hundred pixels wide, so steps of 1/400 are under half a device pixel: the style only changes when the line would
 * actually move, and nothing is drawn in between.
 */
export function ringProgress(progress: number): string {
  return String(Math.round(Math.min(1, Math.max(0, progress)) * 400) / 400);
}
