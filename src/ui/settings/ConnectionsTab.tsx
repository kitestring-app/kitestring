import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../lib/store";
import { calendarFile, focusEvents } from "../../lib/focusEvents";
import { dayKey, rangeStart, stats, type Range } from "../../state/stats";
import { tasks } from "../../state/tasks";
import { downloadFile } from "../stats/csv";
import { Icon } from "../icons";
import { Toggle } from "./SettingsControls";
import "./ConnectionsTab.css";

export function ConnectionsTab() {
  const mac = !!window.desktop?.getConnections && !!window.desktop.setConnections;
  return (
    <>
      <h1>Connections</h1>
      <p className="lede">Link Kitestring to your other apps. Everything here is off until you turn it on.</p>
      {mac && <LinksCard />}
      <CalendarFileCard />
      <div className="card">
        <h2 className="card-title">Block websites during focus</h2>
        <p className="help">The Site Blocker extension for Chrome follows this timer. While a focus block runs, it blocks the sites you choose. They open again in breaks and when you pause. Your list stays in Chrome.</p>
        <a className="btn small" href="https://github.com/kitestring-app/kitestring/tree/main/extension#readme" target="_blank" rel="noreferrer">Set up in Chrome</a>
      </div>
    </>
  );
}

/** The Mac app's saved choices. `change` keeps the old value and explains itself when saving fails. */
function useConnections() {
  const [value, setValue] = useState<DesktopConnections | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    window.desktop!.getConnections!().then(saved => { if (live) { if (saved) setValue(saved); else setError("Couldn’t read your connections. Reopen Settings to try again."); } },
      () => { if (live) setError("Couldn’t read your connections. Reopen Settings to try again."); });
    return () => { live = false; };
  }, []);
  const change = async (patch: Partial<DesktopConnections>) => {
    const saved = await window.desktop!.setConnections!(patch).catch(() => null);
    if (saved) setValue(saved);
    setError(saved ? "" : "Couldn’t save that. Try again.");
  };
  return { value, error, change };
}

const LINKS = [
  ["kitestring://start", "Start, or carry on after a pause"],
  ["kitestring://start?minutes=25&task=Essay", "Start 25 minutes on a task, adding it if it’s new"],
  ["kitestring://start?kind=break", "Start a break"],
  ["kitestring://toggle", "Start or pause"],
  ["kitestring://stop", "Stop the block"],
  ["kitestring://add-task?title=Call%20the%20bank", "Add a task"],
  ["kitestring://open?view=tasks", "Show Kitestring"],
] as const;

function LinksCard() {
  const { value, error, change } = useConnections();
  const [copied, setCopied] = useState("");
  const copy = (link: string) => navigator.clipboard.writeText(link).then(() => setCopied(link), () => setCopied("failed"));
  return (
    <div className="card">
      <h2 className="card-title">Links and Shortcuts</h2>
      <Toggle title="Let links control the timer" help="Run Kitestring from Shortcuts, Raycast, Alfred or any app that can open a link. Hard mode still holds." checked={value?.links ?? false} disabled={!value} onChange={links => void change({ links })} />
      {error && <p className="help" role="alert">{error}</p>}
      {value?.links && <>
        <p className="help">In Shortcuts, add the “Open URLs” action and paste a link. A web page can also offer these links; your browser asks before opening one.</p>
        <ul className="link-list">
          {LINKS.map(([link, what]) => <li key={link}>
            <span><b>{what}</b><code>{link}</code></span>
            <button type="button" className="btn small" aria-label={`Copy link: ${what}`} onClick={() => void copy(link)}>{copied === link ? "Copied" : "Copy"}</button>
          </li>)}
        </ul>
        <p className="help" role="status">{copied === "failed" ? "Couldn’t copy. Select the link and copy it yourself." : ""}</p>
      </>}
    </div>
  );
}

const RANGES: { id: Range; label: string }[] = [
  { id: "today", label: "Today" }, { id: "week", label: "Last 7 days" }, { id: "month", label: "Last 30 days" }, { id: "1y", label: "Last year" }, { id: "all", label: "Everything" },
];

function CalendarFileCard() {
  const data = useStore(stats), all = useStore(tasks);
  const [range, setRange] = useState<Range>("week");
  const [finishedOnly, setFinishedOnly] = useState(true);
  const [names, setNames] = useState(true);
  const events = useMemo(() => focusEvents(data.chunks, all, { from: rangeStart(range, Date.now(), data), finishedOnly, names }), [data, all, range, finishedOnly, names]);
  return (
    <div className="card">
      <h2 className="card-title">Calendar file</h2>
      <p className="help">Save your focus blocks as a file that Apple Calendar, Google Calendar and Outlook can import. Nothing is sent anywhere.</p>
      <div className="field-grid">
        <label htmlFor="calendar-range">Blocks from</label>
        <select id="calendar-range" className="input" style={{ maxWidth: 200 }} value={range} onChange={e => setRange(e.target.value as Range)}>
          {RANGES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
      </div>
      <Toggle title="Finished blocks only" help="Off also includes blocks you stopped, skipped or reset." checked={finishedOnly} onChange={setFinishedOnly} />
      <Toggle title="Include task names" checked={names} onChange={setNames} />
      <div className="row">
        <button type="button" className="btn" disabled={!events.length} onClick={() => downloadFile(new Blob([calendarFile(events)], { type: "text/calendar;charset=utf-8" }), `kitestring-focus-${dayKey(Date.now())}.ics`)}><Icon.down />Save calendar file</button>
        <span className="help" role="status">{events.length ? `${events.length.toLocaleString()} ${events.length === 1 ? "event" : "events"}` : "No focus blocks in this period yet."}</span>
      </div>
    </div>
  );
}
