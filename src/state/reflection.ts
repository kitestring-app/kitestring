import { createStore } from "../lib/store";
import { settings } from "./settings";
import { elapsed, type TimerState } from "./timerEngine";

export type ReflectAt = "never" | "block" | "session";
/** The offer to look back after a block or session. It belongs to this device and is replaced by the next one. */
export interface ReflectionOffer { id: string; at: number; segId: string; task?: string }

export const reflection = createStore<ReflectionOffer | null>("reflection", null, value => {
  const v = value as ReflectionOffer | null;
  return v && typeof v.id === "string" && v.id.length <= 120 && typeof v.segId === "string" && v.segId.length <= 100 &&
    Number.isFinite(v.at) && (v.task === undefined || typeof v.task === "string") ? v : null;
});

/** Opt-in. Called where the timer already decides that a block or a session has ended. */
export function queueReflection(boundary: Exclude<ReflectAt, "never">, segId: string, block: TimerState, task?: string, now = Date.now()) {
  if (settings.get().timer.reflect !== boundary) return;
  // A focus block stopped within its first minute leaves nothing to look back on.
  if (block.segment === "focus" && !block.boundary && elapsed(block, now) < 60_000) return;
  const id = `${boundary}:${segId}`;
  if (reflection.get()?.id !== id) reflection.set({ id, at: now, segId, ...(task ? { task: task.slice(0, 200) } : {}) });
}

/** Undo can bring the block back, and starting focus moves on: in both cases there is nothing to look back on yet. */
export const reflectionCurrent = (offer: ReflectionOffer | null, s: TimerState): offer is ReflectionOffer =>
  !!offer && offer.segId !== s.segId && !(s.segment === "focus" && (s.startedAt !== null || s.elapsedBefore > 0));

/** Once new focus starts the old offer is over, so it cannot reappear at a later break. */
export function settleReflection(s: TimerState) {
  const offer = reflection.get();
  if (offer && !reflectionCurrent(offer, s)) reflection.set(null);
}
export function closeReflection(id: string) {
  if (reflection.get()?.id === id) reflection.set(null);
}

/** "## Looking back, 27 Dec 14:05" and the task, so entries stay readable in one long note. */
export function reflectionHeading(offer: ReflectionOffer): string {
  const when = new Date(offer.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `Looking back, ${when}${offer.task ? ` (${offer.task.replace(/\s+/g, " ").trim()})` : ""}`;
}
