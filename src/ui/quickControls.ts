import { timerActions } from "../state/timer";

/** Pause/start and skip from anywhere: the Mac floating window goes through the bridge, every other surface runs locally. */
export function quickTimer(action: "toggle" | "skip", native: boolean) {
  if (native) { void window.desktop?.timerControl?.(action); return; }
  if (action === "toggle") timerActions.toggle(); else timerActions.skip();
}

