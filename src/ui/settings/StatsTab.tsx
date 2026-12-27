import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../lib/store";
import { focusRecordDays, focusRecords, formatStatsDuration, stats, statsOverview } from "../../state/stats";
import type { Range } from "../../state/stats";
import { SessionLog } from "../stats/SessionLog";
import { FocusCharts } from "../stats/FocusCharts";
import { settings, settingsUpdate } from "../../state/settings";
import "./StatsTab.css";

const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" }, { id: "week", label: "Week" },
  { id: "month", label: "Month" }, { id: "3m", label: "3 Months" },
  { id: "6m", label: "6 Months" }, { id: "1y", label: "1 Year" },
  { id: "all", label: "All Time" },
];
const dateLabel = (at: number) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function StatsTab() {
  const data = useStore(stats);
  const charts = useStore(settings, s => s.extras.charts);
  const [page, setPage] = useState<"overview" | "log">("overview");
  const [range, setRange] = useState<Range>("today");
  const [weekly, setWeekly] = useState(false);
  const [clock, setClock] = useState(Date.now);
  // Refresh local date boundaries after midnight or a backgrounded tab wakes.
  useEffect(() => {
    const refresh = () => setClock(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    const unsubscribe = stats.subscribe(refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); unsubscribe(); document.removeEventListener("visibilitychange", refresh); };
  }, []);
  const view = useMemo(() => statsOverview(data, range, clock), [data, range, clock]);
  const days = useMemo(() => focusRecordDays(data, clock), [data, clock]);
  const records = useMemo(() => focusRecords(days, view.from, clock, weekly).reverse(), [days, view.from, clock, weekly]);
  const hasData = records.some(record => record.focusMs > 0 || record.tasks > 0);
  // Range and grouping choices only mean something once there is any history at all.
  const hasHistory = data.chunks.length > 0 || data.tasksDone.length > 0;
  return (
    <section className="focus-stats" aria-labelledby="focus-stats-title" onKeyDown={e => {
      if (e.key === " " && (e.target as HTMLElement).closest("button, summary")) e.stopPropagation();
    }}>
      <h1 id="focus-stats-title">Focus records</h1>
      <p className="stats-lede">{hasHistory ? "Time focused includes partial sessions. Actions finished counts recorded task and subtask completions." : "Your focus time and finished actions, day by day."}</p>
      <div className="stats-views">
        <div className="stats-pills" role="group" aria-label="Stats view">
          <button type="button" aria-pressed={page === "overview"} onClick={() => setPage("overview")}>Overview</button>
          <button type="button" aria-pressed={page === "log"} onClick={() => setPage("log")}>Log</button>
        </div>
        {hasHistory && page === "overview" && <div className="stats-pills">
          <button type="button" aria-pressed={charts} title="Bars above the records: how long, and on what" onClick={() => settingsUpdate("extras", { charts: !charts })}>Charts</button>
        </div>}
      </div>
      {page === "log" ? <SessionLog /> : <>
        {hasHistory && <div className="stats-controls">
          <div className="stats-pills stats-ranges" role="group" aria-label="Stats range">
            {RANGES.map(r => <button type="button" key={r.id} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>{r.label}</button>)}
          </div>
          {range !== "today" && <div className="stats-pills" role="group" aria-label="Record grouping">
            <button type="button" aria-pressed={!weekly} onClick={() => setWeekly(false)}>Daily</button>
            <button type="button" aria-pressed={weekly} onClick={() => setWeekly(true)}>Weekly</button>
          </div>}
        </div>}
        {charts && hasData && <FocusCharts data={data} days={days} from={view.from} to={clock} weekly={weekly} showTrend={range !== "today" && records.length > 1} />}
        <table className="stats-records">
          <caption>{weekly ? "Weekly records (Monday to Sunday, within the selected period)" : "Daily records"}</caption>
          <thead><tr><th scope="col">{weekly ? "Week" : "Day"}</th><th scope="col">Time focused</th><th scope="col">Actions finished</th></tr></thead>
          <tbody>{!hasData ? <tr className="stats-records-empty"><td colSpan={3} role="status">{hasHistory ? "No records in this period." : "No records yet. Start a block and it shows up here."}</td></tr> : records.map(record => <tr key={record.start}>
            <th scope="row">{dateLabel(record.start)}{record.end !== record.start && <> to {dateLabel(record.end)}</>}</th>
            <td>{formatStatsDuration(record.focusMs)}</td><td>{record.tasks.toLocaleString()}</td>
          </tr>)}</tbody>
        </table>
      </>}
    </section>
  );
}
