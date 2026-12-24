/**
 * Dragging the Mac's top-of-screen pill out of the way. The pill is nearly all buttons and its window never takes
 * focus, so a native drag region would swallow their clicks. Instead a press that travels more than a few points
 * becomes a drag: the pill reports the pointer in screen points and the main process moves the window. A press
 * that stays put is still an ordinary click.
 */
type Phase = "start" | "move" | "end";
type Press = { pointerId: number; button: number; buttons?: number; screenX: number; screenY: number; target: EventTarget | null; currentTarget: { setPointerCapture?: (id: number) => void; releasePointerCapture?: (id: number) => void } };
export const DRAG_SLOP = 5;

export function createIslandDrag(send: (phase: Phase, x: number, y: number) => void) {
  let press: { id: number; x: number; y: number } | null = null, dragging = false, swallowClick = false;
  const sliding = (target: EventTarget | null) => typeof Element !== "undefined" && target instanceof Element && !!target.closest('input, [role="slider"]');
  const finish = (e: Press) => {
    if (!press || e.pointerId !== press.id) return;
    if (dragging) { send("end", e.screenX, e.screenY); swallowClick = true; try { e.currentTarget.releasePointerCapture?.(press.id); } catch { /* already released */ } }
    press = null; dragging = false;
  };
  return {
    onPointerDown(e: Press) {
      swallowClick = false;
      // The volume slider is its own drag.
      if (e.button !== 0 || sliding(e.target)) return;
      press = { id: e.pointerId, x: e.screenX, y: e.screenY };
    },
    onPointerMove(e: Press) {
      if (!press || e.pointerId !== press.id) return;
      // Released outside the pill before the drag began: no pointerup ever came, so the next hover must not start one.
      if (e.buttons !== undefined && !(e.buttons & 1)) return finish(e);
      if (!dragging) {
        if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < DRAG_SLOP) return;
        dragging = true;
        // Capture keeps the moves coming while the window catches up with the pointer.
        try { e.currentTarget.setPointerCapture?.(press.id); } catch { /* capture is a nicety */ }
        send("start", press.x, press.y);
      }
      send("move", e.screenX, e.screenY);
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    /** Capture phase: the click that ends a drag must not press the button it started on. */
    onClickCapture(e: { stopPropagation(): void; preventDefault(): void }) {
      if (!swallowClick) return;
      swallowClick = false; e.stopPropagation(); e.preventDefault();
    },
  };
}
