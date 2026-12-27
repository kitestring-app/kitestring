import { playStartChime } from "../../audio/startChime";
import { chooseReviewBoundary, parkingReview, type ReviewBoundary } from "../../state/parkingReview";
import { useTimerView } from "../../state/timer";
import { useStore } from "../../lib/store";
import { applySupportPreset, DAILY_GOAL_MAX, localPreferences, presetState, QUICK_PICK_MAX, QUICK_PICK_MAX_MINUTES, quietTimer, sanitizeQuickPickList, supportPresetLabel, settings, settingsUpdate, WARN_BEFORE, type QuickPicks, type WarnBefore, type Settings, type TimerMode, type TimerStyle, type TallyId } from "../../state/settings";
import { previewChime, type AlertSound } from "../../audio/core";
import { ALERT_TEXT_MAX, alertNotice, cleanAlertText, customAlertText, spokenReminder } from "../../audio/alertText";
import { FlipPalettePicker } from "../timer/FlipPalettePicker";
import { FACES } from "../timer/faces";
import { Choices, Toggle } from "./SettingsDrawer";
import { NumberInput } from "./SettingsControls";
import { useEffect, useState } from "react";
import { companionAvailable, testCompanion } from "../../audio/companion";
import { CHESS_PRESET_ID, matchPreset, PRESETS } from "../../state/presets";
import { TallyPreview } from "../FocusView";
import { CustomSoundRow, soundChoices, SOUND_LABEL } from "./CustomSoundRow";
import { customAlert } from "../../audio/customAlert";
import { IdleNudgeCard } from "./IdleNudgeCard";
import { PixelSyncCard } from "./PixelSyncCard";
import "./TimerTab.css";

/** Shows whether the macOS companion is running (alerts even with Chrome closed) and lets you test it. */
function CompanionStatus({ volume, alertSound }: { volume: number; alertSound: AlertSound }) {
  const t = useStore(settings, s => s.timer);
  const [up, setUp] = useState<boolean | null>(null);
  const [msg, setMsg] = useState("");
  const [notifications, setNotifications] = useState<{ supported: boolean; failed: boolean } | null>(null);
  useEffect(() => void companionAvailable().then(setUp), []);
  useEffect(() => { void window.desktop?.notificationStatus?.().then(setNotifications); }, []);
  if (quietTimer(t)) return <p className="help">Timer reminders are off. You can change individual choices below.</p>;
  if (typeof window !== "undefined" && window.desktop?.armAlarm) return <p className="help" style={{ marginTop: 6 }}>
    Mac app alarms: on (rings even when the window is closed)
    {notifications && <span>{notifications.supported && !notifications.failed ? ". Native notifications available; delivery follows macOS notification settings." : ". Native notifications are unavailable; check macOS notification settings."}</span>}
  </p>;
  if (up === null) return null;
  return (
    <p className="help" style={{ marginTop: 6 }}>
      {up ? (
        <>
          macOS alerts are on: notifications and sound fire even if Chrome is closed.{alertSound === "custom" && " Your own sound rings as Signature here."}{" "}
          <button className="btn small" onClick={() => void testCompanion("break-over", volume, alertSound, customAlertText(t, "break-over") || undefined).then((ok) => setMsg(ok ? "Sent a test alert." : "Test failed."))}>Test macOS alert</button>{" "}
          {msg}
        </>
      ) : (
        "Mac notifications: off in this tab (they need the Mac app or the local companion). This tab still chimes and notifies while it's open."
      )}
    </p>
  );
}

/** One editable list of quick-pick lengths: remove a chip, or add a length until the list holds five. */
function QuickPickList({ kind, label, list, onChange }: { kind: keyof Omit<QuickPicks, "enabled">; label: string; list: number[]; onChange: (next: number[]) => void }) {
  const [draft, setDraft] = useState("");
  const minutes = Number(draft);
  const valid = Number.isInteger(minutes) && minutes >= 1 && minutes <= QUICK_PICK_MAX_MINUTES && !list.includes(minutes);
  const full = list.length >= QUICK_PICK_MAX;
  const add = () => { if (valid && !full) { onChange(sanitizeQuickPickList([...list, minutes], list)); setDraft(""); } };
  return <div className="length-field">
    <span className="length-label" id={`quick-${kind}-label`}>{label}</span>
    <div className="quick-picks" role="group" aria-labelledby={`quick-${kind}-label`}>
      {list.map(n => <button key={n} type="button" aria-label={`Remove ${n} minutes`} title="Remove" onClick={() => onChange(list.filter(m => m !== n))}>{n} ×</button>)}
      {list.length === 0 && <span className="help">None</span>}
    </div>
    {!full && <span className="num-field">
      <input type="number" min={1} max={QUICK_PICK_MAX_MINUTES} step={1} placeholder="min" aria-label={`Add a ${label.toLowerCase()} length in minutes`} value={draft}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === "Enter") add(); }} />
      <button type="button" className="btn small" disabled={!valid} onClick={add}>Add</button>
    </span>}
  </div>;
}

const GOALS = [60, 120, 180, 240];
function DailyGoalCard() {
  const { dailyGoalMin: goal, hideStats } = useStore(settings, s => s.extras);
  const set = (dailyGoalMin: number) => settingsUpdate("extras", { dailyGoalMin });
  return <div className="card">
    <h2 className="card-title">Daily focus goal</h2>
    <Toggle title="Show a daily goal on Home" help="A small ring that fills as you focus. No streaks, reminders or penalties." checked={goal > 0} onChange={on => set(on ? 120 : 0)} />
    {goal > 0 && <div className="length-field">
      <label className="length-label" htmlFor="daily-goal">Focus per day</label>
      <span className="num-field"><NumberInput id="daily-goal" min={5} max={DAILY_GOAL_MAX} value={goal} onChange={set} /><span aria-hidden="true">min</span></span>
      <div className="quick-picks" role="group" aria-label="Daily goal quick lengths">{GOALS.map(n => <button key={n} type="button" aria-pressed={goal === n} onClick={() => set(n)}>{n / 60}h</button>)}</div>
    </div>}
    {goal > 0 && hideStats && <p className="help" role="status">The ring stays hidden while Hide stats is on in Extras.</p>}
  </div>;
}

const MODES: { id: TimerMode; label: string; help: string }[] = [
  { id: "pomodoro", label: "Pomodoro", help: "Focus, short break, and a long break every few sessions." },
  { id: "countdown", label: "Countdown", help: "One session, no built-in breaks." },
  { id: "stopwatch", label: "Stopwatch (count-up)", help: "Counts up until you finish. Good for open-ended flow." },
  { id: "animedoro", label: "Animedoro", help: "Longer focus, then watch an episode. Uses the Pomodoro length and Long Break as watch time." },
  { id: "5217", label: "52/17", help: "52 minutes of focus, 17 minutes of rest." },
];

export function TimerTab() {
  const muted = useStore(localPreferences, s => s.muted);
  const reminderGlass = useStore(settings, (st) => st.appearance.reminderGlass);
  const v = useTimerView();
  const nativeAlarms = typeof window !== "undefined" && !!window.desktop?.armAlarm;
  const t = useStore(settings, (s) => s.timer);
  const ownSound = useStore(customAlert);
  const support = useStore(presetState);
  const review = useStore(parkingReview);
  const [presetMessage, setPresetMessage] = useState("");
  const [presetBusy, setPresetBusy] = useState(false);
  const chooseSupport = async (mode: "Calm" | "Strong" | "Restore") => {
    setPresetBusy(true); setPresetMessage("");
    try { await applySupportPreset(mode); }
    catch (error) { setPresetMessage((error as Error).message); }
    finally { setPresetBusy(false); }
  };
  const [custom, setCustom] = useState(false);
  const preset = custom ? "custom" : matchPreset(t.lengths, t.mode === "pomodoro" ? t.longEvery : undefined);
  const set = (patch: Partial<Settings["timer"]>) => settingsUpdate("timer", {
    ...patch,
    ...(patch.focusDoneSound !== undefined || patch.breakOverSound !== undefined ? { alertSound: patch.focusDoneSound ?? t.focusDoneSound } : {}),
  });
  const len = (k: keyof Settings["timer"]["lengths"], n: number) => {
    setCustom(true);
    set({ lengths: { ...t.lengths, [k]: n } });
  };
  const mode = MODES.find((m) => m.id === t.mode)!;
  const field = (k: keyof Settings["timer"]["lengths"], label: string) => (
    <div className="length-field">
      <label className="length-label" htmlFor={`len-${k}`}>{label}</label>
      <span className="num-field">
        <NumberInput id={`len-${k}`} min={1} max={600} value={t.lengths[k]} onChange={(n) => len(k, n)} />
        <span aria-hidden="true">min</span>
      </span>
      {k !== "countdown" && (
        <div className="quick-picks" role="group" aria-label={`${label} quick lengths`}>
          {(k === "short" ? [5, 10] : k === "long" ? [10, 15, 20, 30] : [25, 45, 50, 90]).map((n) => (
            <button key={n} type="button" aria-pressed={t.lengths[k] === n} onClick={() => len(k, n)}>{n}</button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <>
      <h1>Focus Timer</h1>
      <p className="lede">Customize your timer to match your workflow.</p>

      <div className="card preset-card">
        <div className="preset-row">
          <div className="preset-text">
            <h2 className="card-title" id="reminders-label">Reminders</h2>
            <p className="help">{supportPresetLabel() === "Calm" ? "No chimes, notifications, ticking or auto-start. New installs start here."
              : supportPresetLabel() === "Strong" ? "Chimes, notifications, spoken alerts, a two-minute heads-up and auto-start, to pull you back on time."
              : <><b>{supportPresetLabel()}</b>: your own mix. Pick Calm or Strong to reset it.</>}</p>
          </div>
          <div className="segmented" role="group" aria-labelledby="reminders-label">
            {(["Calm", "Strong"] as const).map(mode => (
              <button key={mode} type="button" aria-pressed={supportPresetLabel() === mode} disabled={presetBusy}
                onClick={() => { if (supportPresetLabel() !== mode) void chooseSupport(mode); }}>{mode}</button>
            ))}
          </div>
        </div>
        {support.snapshot && <div className="row"><button className="btn small" disabled={presetBusy} title="Puts back the reminder choices saved on this device before the last preset change" onClick={() => void chooseSupport("Restore")}>Restore</button></div>}
        {presetMessage && <p className="help" role="status">{presetMessage}</p>}
      </div>
      {typeof window !== "undefined" && window.desktop?.setPixelSync && <PixelSyncCard />}
      <div className="card">
        <h2 className="card-title">Timer mode</h2>
        <select className="input" aria-label="Timer mode" style={{ maxWidth: 320 }} value={t.mode} onChange={(e) => set({ mode: e.target.value as TimerMode })}>
          {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <p className="help" style={{ marginTop: 10 }}>{mode.help}</p>
        <Toggle title="Hard mode" help="Running blocks can’t be paused, skipped or reset. To end early, hold for 10 seconds and note what came up." checked={t.hardMode} onChange={hardMode => set({ hardMode })} />
        {v.hardModePendingOff && <p role="status" className="help">Hard mode turns off after this block</p>}
        {(t.mode === "pomodoro" || t.mode === "animedoro") && (
          <Toggle title="Match focus to the task estimate" help="Each focus block lasts as long as your current task’s estimate." checked={t.taskEta} onChange={(v) => set({ taskEta: v })} />
        )}
        <div className="field-stack">
          <label htmlFor="review-parked">Review parked thoughts</label>
          <select id="review-parked" className="input" style={{ maxWidth: 320 }} aria-label="Review parked thoughts" value={review.boundary} onChange={e => chooseReviewBoundary(e.target.value as ReviewBoundary)}>
            <option value="never">Never automatically</option><option value="block">End of block</option><option value="session">End of session</option>
          </select>
          <label htmlFor="reflect">Look back in Notes</label>
          <select id="reflect" className="input" style={{ maxWidth: 320 }} value={t.reflect} aria-describedby="reflect-help" onChange={e => set({ reflect: e.target.value as Settings["timer"]["reflect"] })}>
            <option value="never">Never</option><option value="block">After each focus block</option><option value="session">End of session</option>
          </select>
          <p className="help" id="reflect-help">A small card on Focus asks how it went, saves your words to Notes, then asks for your next step. You can close it at any point.</p>
        </div>
        <h2 className="card-title" style={{ marginTop: 24 }}>Timer lengths</h2>
        {(t.mode === "pomodoro" || t.mode === "animedoro") && (
          <div id="chess-rhythm" role="group" aria-label="Chess rhythm preset">
            <p className="card-kicker">Chess rhythm</p>
            <h3 className="card-subtitle">45 · 12</h3>
            <p className="help">45 min focus · 12 min break · 25 min long break — a steady board pace.</p>
            <button type="button" className="btn small primary" aria-pressed={preset === CHESS_PRESET_ID} onClick={() => {
              const row = PRESETS.find((p) => p.id === CHESS_PRESET_ID)!;
              setCustom(false);
              if (row.lengths) set({ lengths: { ...t.lengths, ...row.lengths }, longEvery: row.longEvery });
            }}>Use 45 · 12</button>
          </div>
        )}
        {(t.mode === "pomodoro" || t.mode === "animedoro") && (
          <div className="row" role="group" aria-label="Pomodoro presets" style={{ flexWrap: "wrap" }}>
            {PRESETS.map((p) => (
              <button key={p.id} className={`btn small ${preset === p.id ? "primary" : ""}`} aria-pressed={preset === p.id} onClick={() => {
                setCustom(p.id === "custom");
                if (p.lengths) set({ lengths: { ...t.lengths, ...p.lengths }, longEvery: p.longEvery });
              }}>{p.label}</button>
            ))}
          </div>
        )}
        {/* The presets answer this for most people. The separate fields open with Custom, or when no preset matches. */}
        <div className="length-grid" hidden={(t.mode === "pomodoro" || t.mode === "animedoro") && preset !== "custom"}>
          {t.mode === "5217" ? (
            <span className="muted">Fixed at 52 minutes of focus and 17 of rest.</span>
          ) : (
            <>
              {t.mode === "countdown" ? field("countdown", "Countdown") : t.mode !== "stopwatch" && field("pomodoro", "Focus")}
              {field("short", "Short break")}
              {field("long", t.mode === "animedoro" ? "Watch time" : "Long break")}
              {t.mode === "pomodoro" && (
                <div className="length-field">
                  <label className="length-label" htmlFor="len-every">Long break every</label>
                  <span className="num-field">
                    <NumberInput id="len-every" min={1} max={12} value={t.longEvery} onChange={(longEvery) => set({ longEvery })} />
                    <span aria-hidden="true">sessions</span>
                  </span>
                </div>
              )}
            </>
          )}
        </div>
        {t.mode === "countdown" && <Toggle title="Repeat countdown" help="Start a fresh countdown automatically when this one finishes. No breaks." checked={t.countdownRepeat} onChange={(countdownRepeat) => set({ countdownRepeat })} />}
        <Toggle title="Quick-pick lengths" help={`One tap on the focus screen starts a single block at that length. Your saved lengths don’t change. Up to ${QUICK_PICK_MAX} focus and ${QUICK_PICK_MAX} break lengths.`}
          checked={t.quickPicks.enabled} onChange={enabled => set({ quickPicks: { ...t.quickPicks, enabled } })} />
        {t.quickPicks.enabled && <div className="length-grid" style={{ marginBottom: 16 }}>
          <QuickPickList kind="focus" label="Focus" list={t.quickPicks.focus} onChange={focus => set({ quickPicks: { ...t.quickPicks, focus } })} />
          <QuickPickList kind="breaks" label="Break" list={t.quickPicks.breaks} onChange={breaks => set({ quickPicks: { ...t.quickPicks, breaks } })} />
        </div>}
        <h2 className="card-title">Auto-run</h2>
        <Choices<Settings["timer"]["autoRun"]>
          value={t.autoRun}
          onChange={(autoRun) => set({ autoRun })}
          options={[
            { id: "off", label: "Off: wait for me" },
            { id: "cycle", label: "Run one full cycle" },
            { id: "always", label: "Keep going" },
          ]}
        />
        <p className="help choice-help">{{ off: "Waits for you to start each focus session and break.", cycle: "Continues through the long break, then waits before the next focus session.", always: "Starts every next focus session and break on its own." }[t.autoRun]}</p>
        {(t.mode === "countdown" || t.mode === "stopwatch") && <p className="help">Auto-run has no effect on Countdown or Stopwatch.</p>}
      </div>

      <div className="card">
        <h2 className="card-title">Timer style</h2>
        <p className="help">Choose how the time remaining is displayed.</p>
        <Choices<TimerStyle>
          value={t.style}
          onChange={(v) => set({ style: v })}
          options={(["default", "flip", "bar", "gauge", "dots", "pie", "clock", "tape"] as TimerStyle[]).map((id) => {
            const F = FACES[id];
            return { id, label: { default: "Default", flip: "Flip Clock", bar: "Progress Bar", gauge: "Gauge", dots: "Dot Matrix", pie: "Pie", clock: "Chess Clock", tape: "Tape Roll" }[id], preview: <div style={{ fontSize: 22, minHeight: 64, display: "grid", placeItems: "center" }}><F display="25:00" progress={0.4} showNumbers big={false} /></div> };
          })}
        />
        {t.style === "flip" && <FlipPalettePicker />}
        <Toggle title="Show numbers" help="Hide them for a calmer, visual-only timer." checked={t.showNumbers} onChange={(v) => set({ showNumbers: v })} />
        <Toggle title="Show timer progress bar" help="A thin bar under the timer." checked={t.progressBar} onChange={(v) => set({ progressBar: v })} />
      </div>

      <div className="card">
        <h2 className="card-title">Alerts</h2>
        <Toggle title="Start chime" help="A soft cue when a focus block starts." checked={t.startChime} onChange={startChime => set({ startChime })} />
        <div className="row" style={{ marginBottom: 10 }}>
          <label className="row"><span>Start sound</span>
            <select className="input" aria-label="Start sound" value={t.startChimeSound} onChange={e => set({ startChimeSound: e.target.value as Settings["timer"]["startChimeSound"] })}>
              <option value="bubble">Bubble</option><option value="music-box">Music box</option><option value="bell">Soft bell</option>
            </select>
          </label>
          <button className="btn small" aria-label="Preview start chime" disabled={!t.startChime || t.alertVolume <= 0 || muted || (t.focusDoneSound === "none" && t.breakOverSound === "none")} onClick={() => { if (!localPreferences.get().muted) playStartChime(t.startChimeSound, t.alertVolume); }}>Preview</button>
        </div>
        <div className="row" style={{ marginBottom: 4 }}>
          <label className="row"><span>Heads-up before focus ends</span>
            <select className="input" aria-label="Heads-up before focus ends" value={t.warnBefore} onChange={e => set({ warnBefore: Number(e.target.value) as WarnBefore })}>
              {WARN_BEFORE.map(minutes => <option key={minutes} value={minutes}>{minutes === 0 ? "Off" : `${minutes} ${minutes === 1 ? "minute" : "minutes"} before`}</option>)}
            </select>
          </label>
        </div>
        <p className="help">{t.warnBefore === 0 ? "No cue before a focus block ends." :
          `Plays the start sound ${t.warnBefore === 1 ? "a minute" : `${t.warnBefore} minutes`} before a focus block ends${t.speak ? ", then says how long is left" : ""}. Skipped for blocks of ${t.warnBefore * 2} minutes or less${t.focusDoneSound === "none" && t.breakOverSound === "none" ? ". No sound plays while both end sounds are None" : ""}.`}</p>
        <p className="help">Each sound pack has its own focus-done and break-over cues.</p>
        {([['focusDoneSound', 'Focus done', 'focus-done'], ['breakOverSound', 'Break over', 'break-over']] as const).map(([field, label, kind]) => (
          <div className="row" key={field} style={{ marginBottom: 10 }}>
            <label className="row"><span>{label}</span>
              <select className="input" aria-label={label} value={t[field]} onChange={e => set({ [field]: e.target.value as AlertSound })}>
                {soundChoices(ownSound !== null || t[field] === "custom").map(sound => <option key={sound} value={sound}>{SOUND_LABEL[sound]}</option>)}
              </select>
            </label>
            <button className="btn small" aria-label={`Preview ${label.toLowerCase()}`} disabled={t[field] === "none"} onClick={() => previewChime(t[field], t.alertVolume, kind)}>Preview</button>
          </div>
        ))}
        <CustomSoundRow />
        {t.focusDoneSound === "none" && t.breakOverSound === "none" && <p className="help" role="status">
          No sound will play when a segment ends.
          {window.desktop && <> macOS notifications follow System Settings &gt; Notifications &gt; Kitestring.</>}
        </p>}
        <CompanionStatus volume={t.alertVolume} alertSound={t.breakOverSound} />
        <label className="row"><span className="muted" style={{ width: 70 }}>Volume</span>
          <input className="range" aria-label="Alert volume" type="range" min={0} max={1} step={0.05} value={t.alertVolume} onChange={(e) => set({ alertVolume: Number(e.target.value) })} onPointerUp={() => previewChime(t.focusDoneSound, t.alertVolume)} />
        </label>
        <Toggle title="Show notification" help={nativeAlarms ? "A native Mac notification when a segment ends." : "A browser notification when a segment ends."} checked={t.notify} onChange={(v) => { set({ notify: v }); if (v && !nativeAlarms && "Notification" in window) void Notification.requestPermission(); }} />
        {typeof window !== "undefined" && window.desktop?.testReminder && <ReminderTest />}
        {typeof window !== "undefined" && !window.desktop && <WebNotificationTest />}
        <div className="field-grid">
          <label>Reminder glass</label>
          <Choices<Settings["appearance"]["reminderGlass"]> value={reminderGlass} onChange={(v) => settingsUpdate("appearance", { reminderGlass: v })} options={[{ id: "frosted", label: "Frosted" }, { id: "clear", label: "Clear glass" }]} />
        </div>
        <Toggle title="Full-screen break/focus reminder" help="Keep the next step on screen until you choose it." checked={t.takeover} onChange={(v) => set({ takeover: v })} />
        <Toggle title="Say it out loud" help="Speak a short reminder after the alert sound." checked={t.speak} onChange={(v) => set({ speak: v })} />
        <Toggle title="Bring the app to the front (Mac app)" help="Bring the reminder forward when a segment ends." checked={t.bringToFront} onChange={(v) => set({ bringToFront: v })} />
        <div className="field-grid" aria-disabled={!t.notify && !t.speak}>
          <label htmlFor="focus-done-text">Focus done text</label>
          <input id="focus-done-text" className="input" maxLength={ALERT_TEXT_MAX} placeholder={spokenReminder(t, "focus-done")} value={t.focusDoneText} onChange={e => set({ focusDoneText: e.target.value })} onBlur={e => set({ focusDoneText: cleanAlertText(e.target.value) })} aria-describedby="alert-text-help" />
          <label htmlFor="break-over-text">Break over text</label>
          <input id="break-over-text" className="input" maxLength={ALERT_TEXT_MAX} placeholder={spokenReminder(t, "break-over")} value={t.breakOverText} onChange={e => set({ breakOverText: e.target.value })} onBlur={e => set({ breakOverText: cleanAlertText(e.target.value) })} aria-describedby="alert-text-help" />
        </div>
        <p id="alert-text-help" className="help">Your own words for the notification and the spoken reminder. Leave blank for the default.</p>
      </div>

      <IdleNudgeCard />
      <DailyGoalCard />

      <div className="card">
        <h2 className="card-title">Ticking</h2>
        <Choices<Settings["timer"]["ticking"]> value={t.ticking} onChange={ticking => set({ ticking })} options={[
          { id: "off", label: "Off" }, { id: "breaks", label: "Breaks only" }, { id: "focus", label: "Focus only" }, { id: "both", label: "Both" },
        ]} />
        <div className="field-grid" aria-disabled={t.ticking === "off"}>
          <label htmlFor="tick-style">Style</label>
          <select id="tick-style" className="input" disabled={t.ticking === "off"} value={t.tickStyle} onChange={e => set({ tickStyle: e.target.value as Settings["timer"]["tickStyle"] })}>
            <option value="soft">Soft clock</option><option value="wood">Wood</option><option value="digital">Digital</option>
          </select>
          <label htmlFor="tick-volume">Volume</label>
          <input id="tick-volume" className="range" type="range" min="0" max="1" step="0.05" disabled={t.ticking === "off"} value={t.tickVolume} onChange={e => set({ tickVolume: Number(e.target.value) })} />
        </div>
        <p className="help">Ticks pause with the timer and stay quiet while an alarm is sounding.</p>
      </div>

      <div className="card">
        <h2 className="card-title">Session tallies</h2>
        <p className="help">The icons above the timer. Story sets change as your round progresses.</p>
        <Choices<TallyId>
          value={t.tally}
          onChange={(v) => set({ tally: v })}
          options={[
            { id: "dots", label: "Dots", preview: <TallyPreview id="dots" /> },
            { id: "tomato", label: "Tomato", preview: <TallyPreview id="tomato" /> },
            { id: "check", label: "Checks", preview: <TallyPreview id="check" /> },
            { id: "star", label: "Stars", preview: <TallyPreview id="star" /> },
            { id: "tree", label: "Growing tree", preview: <TallyPreview id="tree" /> },
            { id: "tokyo", label: "Trip to Tokyo", preview: <TallyPreview id="tokyo" /> },
            { id: "stem", label: "STEM", preview: <TallyPreview id="stem" /> },
            { id: "chess", label: "Chess", preview: <TallyPreview id="chess" /> },
          ]}
        />
      </div>
      <div className="card" role="group" aria-label="Time display">
        <h2 className="card-title">Time display</h2>
        <Choices<Settings["timer"]["display"]> value={t.display} onChange={(display) => set({ display })}
          options={[{ id: "remaining", label: "Remaining" }, { id: "elapsed", label: "Elapsed" }, { id: "hidden", label: "Hidden" }]} />
        <p className="help">Tap the timer face to switch these choices. Hidden keeps time and progress out of view everywhere. You can still ask a screen reader for the time.</p>
      </div>
    </>
  );
}

/** Web counterpart of the Mac test: shows the same page notification a segment end would, asking for permission first if needed. */
function WebNotificationTest() {
  const [msg, setMsg] = useState("");
  const [companion, setCompanion] = useState(false);
  useEffect(() => void companionAvailable().then(setCompanion), []);
  // With the local companion running, its own "Test macOS alert" covers this and the page stays quiet.
  if (companion) return null;
  const supported = typeof Notification !== "undefined";
  return (
    <div className="opt reminder-test">
      <span><b>Test notification</b><span role="status">{msg || (supported ? "Shows the notification a focus block end would show, now." : "This browser can’t show notifications.")}</span></span>
      <button type="button" className="btn small" disabled={!supported} onClick={async () => {
        let permission = Notification.permission;
        if (permission === "default") permission = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
        if (permission !== "granted") return setMsg("Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.");
        const t = settings.get().timer;
        const notice = alertNotice(t, "focus-done");
        try {
          new Notification(notice.title, { body: customAlertText(t, "focus-done") || notice.body, silent: true, tag: "kitestring-test" });
          setMsg(t.notify ? "Sent. Look for the notification." : "Sent. Turn on Show notification above to get one when a segment ends.");
        } catch {
          setMsg("This browser only shows notifications from an installed app.");
        }
      }}>Send a test notification</button>
    </div>
  );
}

/** Fires the real Mac notification and the banners on other displays, so the owner can see they work. */
function ReminderTest() {
  const [msg, setMsg] = useState("");
  return (
    <div className="opt reminder-test">
      <span><b>Test reminders</b><span>{msg || "Shows the notification now and the banner on each other display for 6 seconds."}</span></span>
      <button type="button" className="btn small" onClick={async () => {
        const t = settings.get().timer;
        const r = await window.desktop?.testReminder?.(customAlertText(t, "focus-done") || undefined, alertNotice(t, "focus-done"));
        if (!r) return setMsg("The test could not run.");
        if (!r.supported) return setMsg("macOS reports notifications are unavailable for this app. Allow them in System Settings > Notifications > Kitestring.");
        setMsg(r.displays > 1 ? `Sent. Look for the notification, and a banner on your other ${r.displays - 1 === 1 ? "display" : `${r.displays - 1} displays`}. Not seeing the notification? Allow it in System Settings > Notifications > Kitestring.` : "Sent. Look for the notification. Banners appear on other displays when one is connected.");
      }}>Send a test reminder</button>
    </div>
  );
}
