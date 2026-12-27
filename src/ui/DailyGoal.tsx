import { useMemo } from "react";
import { useStore } from "../lib/store";
import { settings } from "../state/settings";
import { focusBetween, formatStatsDuration, startOfDay, stats } from "../state/stats";
import { useTimerView } from "../state/timer";
import "./DailyGoal.css";

const MIN = 60_000;
/** Focus today in whole minutes: what is recorded, plus the part of the current block that is not recorded yet. */
export function focusMinutesToday(recordedMs: number, unrecordedMs: number, now: number): number {
  return Math.floor((recordedMs + Math.max(0, Math.min(unrecordedMs, now - startOfDay(now)))) / MIN);
}

/** One quiet ring on Home. It fills and stays full; it never counts days, warns or celebrates. */
export function DailyGoal({ now }: { now: Date }) {
  const goal = useStore(settings, s => s.extras.dailyGoalMin);
  const hideStats = useStore(settings, s => s.extras.hideStats);
  const data = useStore(stats);
  const v = useTimerView();
  const minute = Math.floor(now.getTime() / MIN);
  const on = goal > 0 && !hideStats && !v.hiddenTime;
  const recorded = useMemo(() => on ? focusBetween(data, startOfDay(Date.now()), Date.now()) : 0, [data, minute, on]);
  if (!on) return null;
  const done = focusMinutesToday(recorded, v.state.segment === "focus" ? v.elapsed - v.state.creditedUpTo : 0, now.getTime());
  const part = Math.min(1, done / goal);
  const text = (minutes: number) => minutes ? formatStatsDuration(minutes * MIN).replace(/ 0m$/, "") : "0m";
  return <p className="daily-goal">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" pathLength="100" /><circle className="daily-goal-done" cx="12" cy="12" r="9.5" pathLength="100" strokeDasharray={`${Math.round(part * 100)} 100`} /></svg>
    <span>{text(done)} of {text(goal)} focused today</span>
  </p>;
}
