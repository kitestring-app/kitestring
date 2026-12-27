import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useStore } from "../../lib/store";
import { calendarFile, focusEvents } from "../../lib/focusEvents";
import { dayKey, rangeStart, stats, type Range } from "../../state/stats";
import { tasks, type TaskSource } from "../../state/tasks";
import { finishedElsewhere, importTasks, notImported } from "../../state/taskSources";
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
      {mac && <MacConnections />}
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

type Connection = ReturnType<typeof useConnections>;
function MacConnections() {
  const saved = useConnections(), status = useConnectionStatus();
  return <>
    {saved.error && <p className="help" role="alert">{saved.error}</p>}
    <LinksCard {...saved} />
    {window.desktop!.connectionAction && <>
      <FocusCard {...saved} last={status?.focus} />
      <CalendarCard {...saved} last={status?.calendar} />
      <SlackCard {...saved} team={status?.slackTeam ?? null} last={status?.slack} />
      <TodoistCard {...saved} connected={status?.todoist ?? false} />
      <RemindersCard {...saved} />
      <WebhookCard {...saved} host={status?.webhookHost ?? null} last={status?.webhook} />
    </>}
  </>;
}

/** What each connection did last. Comes from the Mac app, which never sends an address or token back. */
function useConnectionStatus() {
  const [status, setStatus] = useState<DesktopConnectionStatus | null>(null);
  useEffect(() => {
    let live = true;
    const off = window.desktop!.onConnectionStatus?.(setStatus);
    window.desktop!.connectionStatus?.().then(value => { if (live && value) setStatus(value); }, () => {});
    return () => { live = false; off?.(); };
  }, []);
  return status;
}
const act = async (name: DesktopConnectionAction, value?: string) =>
  await window.desktop!.connectionAction!(name, value).catch(() => null) ?? { ok: false, message: "That didn’t work. Try again." };

function LastResult({ last }: { last?: ConnectionResult | null }) {
  return <p className="help" role="status">{last ? `${last.message} (${new Date(last.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })})` : ""}</p>;
}

/** Names from another app, read only when asked for, because macOS may want permission first. */
function NamePicker({ label, value, items, none, onChange }: { label: string; value: string; items: string[]; none: string; onChange: (name: string) => void }) {
  const id = useId();
  return <div className="field-grid">
    <label htmlFor={id}>{label}</label>
    <select id={id} className="input" style={{ maxWidth: 240 }} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{none}</option>
      {[...new Set([...(value ? [value] : []), ...items])].map(name => <option key={name} value={name}>{name}</option>)}
    </select>
  </div>;
}
function useNames(action: "shortcuts" | "calendars" | "reminders-lists", shown: boolean) {
  const [items, setItems] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true); setMessage("");
    const result = await act(action);
    setBusy(false);
    setItems(result.items ?? []);
    if (!result.ok || result.message) setMessage(result.message ?? "");
    else if (!result.items?.length) setMessage({ shortcuts: "No shortcuts yet. Make one in the Shortcuts app first.", calendars: "Calendar has no calendar that can be changed.", "reminders-lists": "Reminders has no lists yet." }[action]);
  };
  useEffect(() => { if (shown) void load(); }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const again: ReactNode = <div className="row connection-list"><button type="button" className="btn small" disabled={busy} onClick={() => void load()}>{busy ? "Looking…" : "Refresh list"}</button><span className="help" role="status">{message}</span></div>;
  return { items, again };
}

function FocusCard({ value, change, last }: Connection & { last?: ConnectionResult | null }) {
  const { items, again } = useNames("shortcuts", value?.focus ?? false);
  return (
    <div className="card">
      <h2 className="card-title">Do Not Disturb</h2>
      <Toggle title="Run a shortcut when focus starts and stops" help="macOS lets only Shortcuts switch a Focus on or off, so Kitestring runs two shortcuts of yours." checked={value?.focus ?? false} disabled={!value} onChange={focus => void change({ focus })} />
      {value?.focus && <>
        <p className="help">In Shortcuts, make one with the action “Set Focus”: turn Do Not Disturb on until turned off. Make a second that turns it off. Then choose them here.</p>
        <NamePicker label="When focus starts" value={value.focusOn} items={items} none="Nothing" onChange={focusOn => void change({ focusOn })} />
        <NamePicker label="When it stops" value={value.focusOff} items={items} none="Nothing" onChange={focusOff => void change({ focusOff })} />
        {again}
        {value.focusOn && !value.focusOff && <p className="help" role="alert">Choose the second one too, or Do Not Disturb will stay on.</p>}
        <p className="help">The second also runs when you pause, take a break or quit.</p>
        <LastResult last={last} />
      </>}
    </div>
  );
}

function CalendarCard({ value, change, last }: Connection & { last?: ConnectionResult | null }) {
  const { items, again } = useNames("calendars", value?.calendar ?? false);
  return (
    <div className="card">
      <h2 className="card-title">Calendar</h2>
      <Toggle title="Add finished focus blocks to Calendar" help="Uses the Calendar app on this Mac. A Google calendar works too, once it is added there." checked={value?.calendar ?? false} disabled={!value} onChange={calendar => void change({ calendar })} />
      {value?.calendar && <>
        <NamePicker label="Add them to" value={value.calendarName} items={items} none="Choose a calendar" onChange={calendarName => void change({ calendarName })} />
        {again}
        <Toggle title="Include task names in events" checked={value.calendarNames} onChange={calendarNames => void change({ calendarNames })} />
        <p className="help">macOS asks once if Kitestring may control Calendar. A calendar that syncs or is shared passes these events on.</p>
        <LastResult last={last} />
      </>}
    </div>
  );
}

// Opens Slack's own "create an app" page with everything filled in. The permissions match desktop/slack.cjs.
const SLACK_APP = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify({
  display_information: { name: "Kitestring" }, oauth_config: { scopes: { user: ["users.profile:read", "users.profile:write", "dnd:read", "dnd:write"] } },
}))}`;

function SlackCard({ value, change, team, last }: Connection & { team: string | null; last?: ConnectionResult | null }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [text, setText] = useState<string>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (token: string) => {
    setBusy(true); setMessage("");
    const result = await act("slack-token", token);
    setBusy(false);
    if (result.ok) { setDraft(""); void change({ slack: token !== "" }); } else setMessage(result.message ?? "");
  };
  return (
    <div className="card">
      <h2 className="card-title">Slack</h2>
      {team ? <>
        <Toggle title={`Tell ${team} when you focus`} help="A status or snooze you set yourself is left alone. Ours ends with the block." checked={value?.slack ?? false} disabled={!value} onChange={slack => void change({ slack })} />
        {value && <>
          <Toggle title="Set my status" checked={value.slackStatus} onChange={slackStatus => void change({ slackStatus })} />
          <Toggle title="Pause my notifications" checked={value.slackDnd} onChange={slackDnd => void change({ slackDnd })} />
          <div className="field-grid">
            <label htmlFor={id}>Status text</label>
            <input id={id} className="input" style={{ maxWidth: 240 }} maxLength={100} value={text ?? value.slackText} onChange={e => setText(e.target.value)}
              onBlur={() => { if (text?.trim() && text.trim() !== value.slackText) void change({ slackText: text.trim() }); setText(undefined); }} />
          </div>
        </>}
        <div className="row connection-list"><button type="button" className="btn small" disabled={busy} onClick={() => void save("")}>Disconnect</button></div>
        <LastResult last={last} />
      </> : <form onSubmit={e => { e.preventDefault(); void save(draft); }}>
        <p className="help">Set your status and pause notifications while you focus. Kitestring has no server between you and Slack, so you make a small Slack app of your own:</p>
        <ol className="help connection-steps">
          <li><a href={SLACK_APP} target="_blank" rel="noreferrer">Create the app in Slack</a>, already filled in, and pick your workspace.</li>
          <li>Choose Install to Workspace. Some workspaces need an admin to agree.</li>
          <li>Under OAuth &amp; Permissions, copy the User OAuth Token and paste it here.</li>
        </ol>
        <label htmlFor={id}>User OAuth Token</label>
        <div className="row"><input id={id} className="input" type="password" required maxLength={600} placeholder="xoxp-" autoComplete="off" spellCheck={false} value={draft} onChange={e => setDraft(e.target.value)} />
          <button type="submit" className="btn" disabled={busy}>{busy ? "Checking…" : "Connect"}</button></div>
        <p className="help">Kept in your Mac’s Keychain and sent only to Slack.</p>
      </form>}
      {message && <p className="help" role="alert">{message}</p>}
    </div>
  );
}

/** Shows what is open over there and adds only what the person ticks. Tasks already here are left out. */
function TaskPicker({ app, load }: { app: TaskSource["app"]; load: () => ReturnType<typeof act> }) {
  const all = useStore(tasks), unsent = useStore(finishedElsewhere);
  const [found, setFound] = useState<{ id: string; title: string }[] | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = found ? notImported(app, found, all, unsent) : [];
  // Once a row is here it leaves the list for good: after it is ticked off over there, only a new look can offer its next turn.
  if (found && rows.length < found.length) setFound(rows);
  const chosen = rows.filter(row => picked.has(row.id));
  const look = async () => {
    setBusy(true); setMessage("");
    const before = tasks.get(), beforeUnsent = finishedElsewhere.get();
    const result = await load();
    const fresh = notImported(app, notImported(app, result.tasks ?? [], before, beforeUnsent), tasks.get()); // One may have been ticked off meanwhile.
    setBusy(false); setPicked(new Set());
    setFound(result.ok ? fresh : null);
    if (!result.ok) setMessage(result.message ?? "");
    else if (!fresh.length) setMessage("Nothing new to add.");
  };
  const add = () => { setMessage(`Added ${chosen.length.toLocaleString()} ${chosen.length === 1 ? "task" : "tasks"}.`); importTasks(app, chosen); setPicked(new Set()); };
  return <>
    <div className="row connection-list">
      <button type="button" className="btn small" disabled={busy} onClick={() => void look()}>{busy ? "Looking…" : "Find tasks"}</button>
      {rows.length > 0 && <>
        <button type="button" className="btn small" onClick={() => setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map(row => row.id)))}>{chosen.length === rows.length ? "Select none" : "Select all"}</button>
        <button type="button" className="btn small" disabled={!chosen.length} onClick={add}>{chosen.length ? `Add ${chosen.length.toLocaleString()}` : "Add"}</button>
      </>}
      <span className="help" role="status">{message}</span>
    </div>
    {rows.length > 0 && <ul className="task-picker" aria-label="Tasks to add">
      {rows.map(row => <li key={row.id}><label><input type="checkbox" checked={picked.has(row.id)}
        onChange={e => { const next = new Set(picked); if (e.target.checked) next.add(row.id); else next.delete(row.id); setPicked(next); }} />{row.title}</label></li>)}
    </ul>}
  </>;
}
const SEND_BACK = "About ten seconds after you tick one off here. Nothing else is changed there.";

function TodoistCard({ value, change, connected }: Connection & { connected: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [due, setDue] = useState("today");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (token: string) => {
    setBusy(true); setMessage("");
    const result = await act("todoist-token", token);
    setBusy(false);
    if (result.ok) setDraft(""); else setMessage(result.message ?? "");
  };
  return (
    <div className="card">
      <h2 className="card-title">Todoist</h2>
      {connected ? <>
        <div className="field-grid">
          <label htmlFor={id}>Show</label>
          <select id={id} className="input" style={{ maxWidth: 240 }} value={due} onChange={e => setDue(e.target.value)}>
            <option value="today">Due today or overdue</option><option value="all">All open tasks</option>
          </select>
        </div>
        <TaskPicker key={due} app="todoist" load={() => act("todoist-tasks", due)} />
        {value && <Toggle title="Tick finished tasks off in Todoist too" help={SEND_BACK} checked={value.todoistDone} onChange={todoistDone => void change({ todoistDone })} />}
        <div className="row"><button type="button" className="btn small" disabled={busy} onClick={() => void save("")}>Disconnect</button></div>
      </> : <form onSubmit={e => { e.preventDefault(); void save(draft); }}>
        <p className="help">Bring tasks in from Todoist. There, open Settings, then Integrations, then Developer, and copy your API token.</p>
        <label htmlFor={id}>API token</label>
        <div className="row"><input id={id} className="input" type="password" required maxLength={200} autoComplete="off" spellCheck={false} value={draft} onChange={e => setDraft(e.target.value)} />
          <button type="submit" className="btn" disabled={busy}>{busy ? "Checking…" : "Connect"}</button></div>
        <p className="help">Kept in your Mac’s Keychain and sent only to Todoist.</p>
      </form>}
      {message && <p className="help" role="alert">{message}</p>}
    </div>
  );
}

function RemindersCard({ value, change }: Connection) {
  const { items, again } = useNames("reminders-lists", value?.reminders ?? false);
  const [list, setList] = useState("");
  return (
    <div className="card">
      <h2 className="card-title">Reminders</h2>
      <Toggle title="Bring tasks in from Reminders" help="Uses the Reminders app on this Mac. macOS asks once if Kitestring may control it." checked={value?.reminders ?? false} disabled={!value} onChange={reminders => void change({ reminders })} />
      {value?.reminders && <>
        <NamePicker label="List" value={list} items={items} none="Choose a list" onChange={setList} />
        {again}
        {list && <TaskPicker key={list} app="reminders" load={() => act("reminders-tasks", list)} />}
        <Toggle title="Tick finished tasks off in Reminders too" help={SEND_BACK} checked={value.remindersDone} onChange={remindersDone => void change({ remindersDone })} />
      </>}
    </div>
  );
}

function WebhookCard({ value, change, host, last }: Connection & { host: string | null; last?: ConnectionResult | null }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (name: DesktopConnectionAction, url?: string) => {
    setBusy(true); setMessage("");
    const result = await act(name, url);
    setBusy(false);
    if (!result.ok && name === "webhook-url") setMessage(result.message ?? "");
    return result.ok;
  };
  return (
    <div className="card">
      <h2 className="card-title">Webhook</h2>
      <p className="help">Tell another service when a block ends, such as Zapier, Make or Home Assistant. Kitestring sends a small JSON message to the address you give.</p>
      {host ? <>
        <Toggle title={`Send finished blocks to ${host}`} help="Focus blocks and breaks that ran to the end." checked={value?.webhook ?? false} disabled={!value} onChange={webhook => void change({ webhook })} />
        {value && <>
          <Toggle title="Also send starts, pauses and stops" checked={value.webhookAll} onChange={webhookAll => void change({ webhookAll })} />
          <Toggle title="Include the task and pinned action" checked={value.webhookNames} onChange={webhookNames => void change({ webhookNames })} />
        </>}
        <div className="row">
          <button type="button" className="btn small" disabled={busy} onClick={() => void run("webhook-test")}>Send a test</button>
          <button type="button" className="btn small" disabled={busy} onClick={() => void run("webhook-url", "").then(ok => { if (ok) void change({ webhook: false }); })}>Remove address</button>
        </div>
        <LastResult last={last} />
      </> : <form onSubmit={e => { e.preventDefault(); void run("webhook-url", draft).then(ok => { if (ok) setDraft(""); }); }}>
        <label htmlFor={id}>Address</label>
        <div className="row"><input id={id} className="input" type="url" required maxLength={2048} placeholder="https://" autoComplete="off" spellCheck={false} value={draft} onChange={e => setDraft(e.target.value)} />
          <button type="submit" className="btn" disabled={busy}>Save</button></div>
        <p className="help">Kept in your Mac’s Keychain. Nothing is sent until you turn it on.</p>
      </form>}
      {message && <p className="help" role="alert">{message}</p>}
    </div>
  );
}

function LinksCard({ value, change }: Connection) {
  const [copied, setCopied] = useState("");
  const copy = (link: string) => navigator.clipboard.writeText(link).then(() => setCopied(link), () => setCopied("failed"));
  return (
    <div className="card">
      <h2 className="card-title">Links and Shortcuts</h2>
      <Toggle title="Let links control the timer" help="Run Kitestring from Shortcuts, Raycast, Alfred or any app that can open a link. Hard mode still holds." checked={value?.links ?? false} disabled={!value} onChange={links => void change({ links })} />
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
        <button type="button" className="btn calendar-save" disabled={!events.length} onClick={() => downloadFile(new Blob([calendarFile(events)], { type: "text/calendar;charset=utf-8" }), `kitestring-focus-${dayKey(Date.now())}.ics`)}><Icon.down />Save calendar file</button>
        <span className="help" role="status">{events.length ? `${events.length.toLocaleString()} ${events.length === 1 ? "event" : "events"}` : "No focus blocks in this period yet."}</span>
      </div>
    </div>
  );
}
