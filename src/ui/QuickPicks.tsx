import { useState } from "react";
import { useStore } from "../lib/store";
import { settings } from "../state/settings";
import { quickBreakSegment } from "../state/timerEngine";
import { recoveryCommand, requestQuickPick, useTimerView, type QuickPickKind } from "../state/timer";
import { useRecoveryOffer } from "./RecoveryCard";
import { focusPause } from "./focusPause";
import "./QuickPicks.css";

/** Opt-in one-tap lengths. Each pick runs one block at that length and leaves the saved lengths alone. */
export function QuickPicks() {
  const picks = useStore(settings, s => s.timer.quickPicks), mode = useStore(settings, s => s.timer.mode);
  const view = useTimerView(), recovery = useRecoveryOffer();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const idle = !view.hardLocked && !view.running && view.elapsed === 0;
  // Countdown and Stopwatch have no breaks, so their break row stays hidden.
  const breaks = quickBreakSegment(mode, view.state.segment) ? picks.breaks : [];
  if (!picks.enabled || recovery || (picks.focus.length === 0 && breaks.length === 0)) return null;
  const pick = async (kind: QuickPickKind, minutes: number) => {
    setBusy(true);
    try {
      const started = await requestQuickPick(recoveryCommand(), kind, minutes);
      setError(started ? "" : "The timer changed. Try again from an idle block.");
      if (started) focusPause();
    }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  const row = (kind: QuickPickKind, label: string, list: number[]) => list.length > 0 &&
    <div className="quick-start-row" role="group" aria-label={`Start ${label.toLowerCase()} for`}>
      <span className="quick-start-label small">{label}</span>
      {list.map(minutes => <button key={minutes} type="button" className="btn small" disabled={busy}
        aria-label={`Start ${label.toLowerCase()} for ${minutes} minutes`} onClick={() => void pick(kind, minutes)}>{minutes} min</button>)}
    </div>;
  // Once a block has started the rows only keep their place, so the time does not move. Hidden this way, they are
  // out of the tab order and silent to a screen reader.
  return <div className={`quick-start chrome${idle ? "" : " is-kept"}`}>
    {row("focus", "Focus", picks.focus)}
    {row("break", mode === "animedoro" ? "Watch time" : "Break", breaks)}
    {error && <p className="small" role="alert">{error}</p>}
  </div>;
}
