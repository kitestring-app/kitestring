import { useMemo, useState, type KeyboardEvent } from "react";
import { useStore } from "../../lib/store";
import { chartBuckets, focusSplit, formatStatsDuration, type DayTotals, type SplitBy, type StatsData, type TrendBucket } from "../../state/stats";
import { COLOR_NAMES, TASK_COLORS, tasks } from "../../state/tasks";
import "./FocusCharts.css";

const MIN = 60_000;
/** Three or four gridlines on round numbers: minutes for a light day, hours after that. */
export function axisTicks(maxMs: number): number[] {
  const max = Math.max(1, maxMs / MIN);
  const steps = [5, 10, 15, 30, 60, 120, 180, 300, 600];
  const step = steps.find(s => max / s <= 4) ?? Math.ceil(max / 4 / 600) * 600;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step * MIN);
}
const tickLabel = (ms: number) => ms === 0 ? "0" : ms % (60 * MIN) === 0 ? `${ms / 60 / MIN}h` : ms > 60 * MIN ? `${Math.floor(ms / 60 / MIN)}h ${ms / MIN % 60}m` : `${ms / MIN}m`;
const colourName = (hex: string) => COLOR_NAMES[TASK_COLORS.findIndex(c => c.toLowerCase() === hex.toLowerCase())] ?? hex;
const date = (at: number, options: Intl.DateTimeFormatOptions) => new Date(at).toLocaleDateString("en-GB", options);

function bucketName(bucket: TrendBucket, unit: "day" | "week" | "month") {
  if (unit === "month") return date(bucket.start, { month: "long", year: "numeric" });
  const day = (at: number) => date(at, { weekday: unit === "day" ? "short" : undefined, day: "numeric", month: "short" });
  return bucket.end === bucket.start ? day(bucket.start) : `${day(bucket.start)} to ${day(bucket.end)}`;
}

/** Plain bars in one colour: how long, and on what. Nothing is ranked, graded or compared with another period. */
export function FocusCharts({ data, days, from, to, weekly, showTrend }: { data: StatsData; days: Map<string, DayTotals>; from: number; to: number; weekly: boolean; showTrend: boolean }) {
  return <div className="focus-charts">
    {showTrend && <TrendChart key={`${from}:${weekly}`} days={days} from={from} to={to} weekly={weekly} />}
    <SplitChart data={data} from={from} to={to} />
  </div>;
}

function TrendChart({ days, from, to, weekly }: { days: Map<string, DayTotals>; from: number; to: number; weekly: boolean }) {
  const { unit, buckets } = useMemo(() => chartBuckets(days, from, to, weekly), [days, from, to, weekly]);
  const [active, setActive] = useState<number | null>(null);
  const total = buckets.reduce((sum, b) => sum + b.focusMs, 0);
  const ticks = axisTicks(Math.max(...buckets.map(b => b.focusMs)));
  const top = ticks.at(-1)!;
  const shown = active === null ? undefined : buckets[active];
  const keys = (e: KeyboardEvent) => {
    const at = active ?? buckets.length;
    const next = { ArrowLeft: at - 1, ArrowRight: active === null ? 0 : at + 1, Home: 0, End: buckets.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setActive(Math.max(0, Math.min(buckets.length - 1, next)));
  };
  const short = (b: TrendBucket) => unit === "month" ? date(b.start, { month: "short", year: "2-digit" }) : date(b.start, { day: "numeric", month: "short" });
  return <figure className="card focus-chart">
    <figcaption>
      <h2 className="card-title">Time focused per {unit}</h2>
      {/* One fixed place for the reading, so nothing floats over the bars. */}
      <p className="focus-chart-reading" aria-live="polite"><b>{formatStatsDuration(shown ? shown.focusMs : total)}</b> <span>{shown ? bucketName(shown, unit) : "in this period"}</span></p>
    </figcaption>
    <div className="focus-chart-plot" tabIndex={0} role="group" aria-label={`Bar chart, one bar per ${unit}. Use the arrow keys to read each bar. The table below holds the records.`}
      onKeyDown={keys} onBlur={() => setActive(null)} onPointerLeave={() => setActive(null)}>
      <div className="focus-chart-grid" aria-hidden="true">{ticks.map(t => <span key={t} style={{ bottom: `${t / top * 100}%` }}><i>{tickLabel(t)}</i></span>)}</div>
      <div className="focus-chart-bars" aria-hidden="true">{buckets.map((b, i) => <span key={b.start} data-active={active === i || undefined} onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)}>
        <i style={{ height: `${b.focusMs / top * 100}%` }} />
      </span>)}</div>
    </div>
    <div className="focus-chart-dates" aria-hidden="true"><span>{short(buckets[0])}</span>{buckets.length > 1 && <span>{short(buckets.at(-1)!)}</span>}</div>
  </figure>;
}

const SPLITS: { id: SplitBy; label: string }[] = [{ id: "list", label: "List" }, { id: "colour", label: "Colour tag" }, { id: "task", label: "Task" }];
function SplitChart({ data, from, to }: { data: StatsData; from: number; to: number }) {
  const all = useStore(tasks);
  const [by, setBy] = useState<SplitBy>("list");
  const rows = useMemo(() => focusSplit(data, all, from, to, by, colourName), [data, all, from, to, by]);
  const max = Math.max(1, ...rows.map(r => r.ms));
  return <section className="card focus-chart" aria-labelledby="focus-split-title">
    <div className="focus-split-head">
      <h2 className="card-title" id="focus-split-title">Where the time went</h2>
      <div className="stats-pills" role="group" aria-label="Split by">
        {SPLITS.map(s => <button key={s.id} type="button" aria-pressed={by === s.id} onClick={() => setBy(s.id)}>{s.label}</button>)}
      </div>
    </div>
    {rows.length === 0 ? <p className="help">No focus time in this period.</p> : <ul className="focus-split">
      {rows.map(row => <li key={row.key}>
        <span className="focus-split-name" title={row.label}>{row.color && <i style={{ background: row.color }} aria-hidden="true" />}<span>{row.label}</span></span>
        <span className="focus-split-bar" aria-hidden="true"><i style={{ width: `${row.ms / max * 100}%` }} /></span>
        <span className="focus-split-time">{formatStatsDuration(row.ms)}</span>
      </li>)}
    </ul>}
  </section>;
}
