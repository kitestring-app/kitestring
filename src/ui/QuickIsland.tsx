import { useStore } from "../lib/store";
import { audioCommand, audioRemote } from "../audio/floatingControls";
import { settings, settingsUpdate } from "../state/settings";
import { useTimerView } from "../state/timer";
import { SEGMENT_LABEL } from "../state/timerEngine";
import { AudioBars, SourceTile, hueStyle } from "./AudioBars";
import { Glyph, type GlyphName } from "./Glyph";
import { Icon } from "./icons";
import { quickTimer } from "./quickControls";
import { currentTask, tasks } from "../state/tasks";
import "./QuickIsland.css";

const STATE_GLYPH: Record<"focus" | "short" | "long", GlyphName> = { focus: "target", short: "coffee", long: "moon" };
const HARD = "Hard mode: this block runs to the end";

/**
 * The quick-controls island at the top of every dashboard: the running timer and whatever is playing, each one tap
 * from pause, without opening Focus or the Sounds panel. It grows from a small pill (time + play/pause) to show skip
 * and the task on hover or keyboard focus. It shows on every dashboard, Focus included.
 */
export function QuickIsland({ onOpenSounds, onOpenTasks = () => {} }: { onOpenSounds: () => void; onOpenTasks?: () => void }) {
  const v = useTimerView();
  const mode = useStore(settings, s => s.timer.mode);
  const onFocus = useStore(settings, s => s.dash === "focus");
  const audio = useStore(audioRemote);
  const task = useStore(tasks, all => currentTask(all)?.title ?? "");
  const segment = v.state.segment as "focus" | "short" | "long";
  const started = v.running || v.state.elapsedBefore > 0 || !!v.state.boundary;
  const showAudio = audio.available;
  const label = mode === "animedoro" && segment === "long" ? "Watch time" : mode === "stopwatch" && segment === "focus" ? "Stopwatch" : SEGMENT_LABEL[segment];
  const time = v.hiddenTime ? (v.running ? "Running" : started ? "Paused" : "Ready") : v.display;
  return (
    <div className={`island${onFocus ? " island-on-focus" : ""} is-${segment}${v.running ? " is-running" : ""}${audio.playing ? " is-playing" : ""}`} role="group" aria-label="Quick controls">
      <div className="island-part island-timer">
        <button type="button" className="island-time" onClick={() => settingsUpdate("dash", "focus")} aria-label={`${label}, ${v.hiddenTime ? time : v.timeDescription}${v.running ? "" : started ? ", paused" : ""}. Open Focus`} title="Open Focus">
          <span className="island-dot" aria-hidden="true"><Glyph name={STATE_GLYPH[segment] ?? "target"} size={12} /></span>
          <span className="island-digits">{time}</span>
          {!v.hiddenTime && v.total !== null && <span className="island-ring" aria-hidden="true" style={{ ["--p" as string]: String(v.progress) }} />}
        </button>
        <button type="button" className="island-btn primary" disabled={v.hardLocked && v.running} title={v.hardLocked && v.running ? HARD : undefined}
          aria-label={v.running ? "Pause timer · Space" : started ? "Resume timer · Space" : "Start timer · Space"} onClick={() => quickTimer("toggle", false)}>
          {v.running ? <Icon.pause /> : <Icon.play />}
        </button>
        {started && <button type="button" className="island-btn island-extra" disabled={v.hardLocked && v.total !== null} title={v.hardLocked && v.total !== null ? HARD : undefined}
          aria-label={mode === "stopwatch" ? "Finish session · N" : "Skip to next · N"} onClick={() => quickTimer("skip", false)}>
          {mode === "stopwatch" ? <Icon.stop /> : <Icon.skip />}
        </button>}
        {/* The task is one tap away too. On a break it stays visible as what comes next. */}
        <button type="button" className={`island-task${segment === "focus" ? " island-extra" : ""}`} onClick={onOpenTasks}
          aria-label={task ? `${segment === "focus" ? "Current task" : "Up next"}: ${task}. Open Tasks` : "Choose a task. Open Tasks"} title="Open Tasks · T">
          {task ? `${segment === "focus" ? "" : "Next: "}${task}` : "Choose a task"}
        </button>
      </div>
      {showAudio && <span className="island-sep" aria-hidden="true" />}
      {showAudio && <div className="island-part island-audio has-hue" style={hueStyle(audio.hue ?? -1)}>
        {/* What is playing, at a glance: its tile (cover art when there is some) and bars that follow the sound. */}
        <button type="button" className="island-btn island-now" aria-pressed={audio.playing} aria-label={audio.playing ? `Pause ${audio.label || "sounds"}` : `Play ${audio.label || "sounds"}`} onClick={() => audioCommand({ action: "toggle" })}>
          <SourceTile glyph={audio.glyph ?? "music"} art={audio.art} size={24} />
          {audio.playing ? <AudioBars className="island-live" count={4} kind={audio.kind ?? null} playing /> : <Icon.play />}
        </button>
        <button type="button" className="island-track island-extra" onClick={onOpenSounds} aria-label={`${audio.title || audio.label || "Sounds"}${audio.detail ? `, ${audio.detail}` : ""}. Open Sounds & music`} title="Open Sounds & music">
          <b>{audio.title || audio.label || "Sounds"}</b>
          {audio.detail && <span>{audio.detail}</span>}
        </button>
        {audio.next && <button type="button" className="island-btn island-extra" aria-label="Next radio station" title="Next station" onClick={() => audioCommand({ action: "next" })}><Icon.skip /></button>}
      </div>}
    </div>
  );
}
