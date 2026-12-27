import { useEffect } from "react";
import { useStore } from "../../lib/store";
import { timer, timerActions } from "../../state/timer";
import { useTimerUndo } from "../../state/timerUndo";
import { showDeleteUndo } from "../stats/DeleteUndo";

/** Shows the five-second Undo after Reset, Skip or a tab switch, and takes it away once the timer moves on. */
export function TimerUndoToast() {
  const offer = useTimerUndo(useStore(timer));
  useEffect(() => offer ? showDeleteUndo(offer.message, () => { timerActions.undo(); }) : undefined, [offer]);
  return null;
}
