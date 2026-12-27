import { useSyncExternalStore } from "react";
import type { TimerState } from "./timerEngine";

/** Matches the five seconds other Undo messages stay up. */
export const UNDO_MS = 5000;
/** What every window may know about the last Reset or Skip. The discarded block itself stays with the clock owner. */
export interface UndoOffer { segId: string; message: string; until: number }

let offer: UndoOffer | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
export const timerUndo = {
  get: () => offer,
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  set(next: UndoOffer | null) {
    clearTimeout(expiry);
    const left = next ? Math.min(UNDO_MS, next.until - Date.now()) : 0;
    offer = left > 0 ? next : null;
    if (offer) expiry = setTimeout(() => timerUndo.set(null), left);
    listeners.forEach(fn => fn());
  },
};

export function readUndoOffer(value: unknown): UndoOffer | null {
  const v = value as UndoOffer | null;
  return v && typeof v.segId === "string" && typeof v.message === "string" && Number.isFinite(v.until) ? v : null;
}

/** Undo belongs to the untouched block that Reset or Skip left behind. Starting it, or moving on, ends the offer. */
export const undoFits = (o: UndoOffer | null, s: TimerState): o is UndoOffer =>
  !!o && s.segId === o.segId && s.startedAt === null && s.elapsedBefore === 0;

/** The offer to show beside this timer state, or null. */
export function useTimerUndo(s: TimerState): UndoOffer | null {
  const current = useSyncExternalStore(timerUndo.subscribe, timerUndo.get, timerUndo.get);
  return undoFits(current, s) ? current : null;
}
