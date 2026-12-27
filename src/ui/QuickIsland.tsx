import { useRef } from "react";
import { useStore } from "../lib/store";
import { audioCommand, audioRemote } from "../audio/floatingControls";
import { localPreferences, settings, settingsUpdate } from "../state/settings";
import { useTimerView } from "../state/timer";
import { SEGMENT_LABEL } from "../state/timerEngine";
import { AudioBars, SourceTile, hueStyle } from "./AudioBars";
import { Glyph, type GlyphName } from "./Glyph";
import { IslandPlayer, PinGuard, togglePin } from "./IslandPlayer";
import { Icon } from "./icons";
import { useSteadyIsland } from "./islandGrowth";
import { quickTimer, ringProgress } from "./quickControls";
import { currentTask, tasks } from "../state/tasks";
import "./QuickIsland.css";

const STATE_GLYPH: Record<"focus" | "short" | "long", GlyphName> = { focus: "target", short: "coffee", long: "moon" };
const HARD = "Hard mode: this block runs to the end";

/**
 * The quick-controls island at the top of every dashboard: the running timer and whatever is playing, each one tap
 * from pause, without opening Focus or the Sounds panel. It grows from a small pill (time + play/pause, artwork + bars + music
 * play/pause) to show skip and the task on hover or keyboard focus, and opens a full player under the music side. It shows on every dashboard, Focus included.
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
  const taskHere = !!task || !showAudio;
  const pill = useRef<HTMLDivElement>(null);
  useSteadyIsland(pill);
  const label = mode === "animedoro" && segment === "long" ? "Watch time" : mode === "stopwatch" && segment === "focus" ? "Stopwatch" : SEGMENT_LABEL[segment];
  const time = v.hiddenTime ? (v.running ? "Running" : started ? "Paused" : "Ready") : v.display;
  return (
    <div ref={pill} className={`island${onFocus ? " island-on-focus" : ""} is-${segment}${v.running ? " is-running" : ""}${audio.playing ? " is-playing" : ""}`} role="group" aria-label="Quick controls">
      <div className="island-part island-timer">
        <button type="button" className="island-time" onClick={() => settingsUpdate("dash", "focus")} aria-label={`${label}, ${v.hiddenTime ? time : v.timeDescription}${v.running ? "" : started ? ", paused" : ""}. Open Focus`} title="Open Focus">
          <span className="island-dot" aria-hidden="true"><Glyph name={STATE_GLYPH[segment] ?? "target"} size={12} /></span>
          <span className="island-digits">{time}</span>
          {!v.hiddenTime && v.total !== null && <span className="island-ring" aria-hidden="true" style={{ ["--p" as string]: ringProgress(v.progress) }} />}
        </button>
        <button type="button" className="island-btn primary" disabled={v.hardLocked && v.running} title={v.hardLocked && v.running ? HARD : undefined}
          aria-label={v.running ? "Pause timer · Space" : started ? "Resume timer · Space" : "Start timer · Space"} onClick={() => quickTimer("toggle", false)}>
          {v.running ? <Icon.pause /> : <Icon.play />}
        </button>
        {/* On a break the task stays visible as what comes next. */}
        {taskHere && segment !== "focus" && <button type="button" className="island-task" onClick={onOpenTasks}
          aria-label={task ? `Up next: ${task}. Open Tasks` : "Choose a task. Open Tasks"} title="Open Tasks · T">{task ? `Next: ${task}` : "Choose a task"}</button>}
      </div>
      {showAudio && <span className="island-sep" aria-hidden="true" />}
      {showAudio && <div className="island-part island-audio has-hue" style={hueStyle(audio.hue ?? -1)}>
        {/* At rest: what is playing (its tile, and bars that follow the sound) and the music's own play/pause. */}
        <button type="button" className="island-btn island-now" aria-haspopup="true" aria-label={`Now playing: ${audio.title || audio.label || "sounds"}. Show player`} title="Show player" onClick={event => togglePin(event.currentTarget)}>
          <SourceTile glyph={audio.glyph ?? "music"} art={audio.art} size={24} />
          <AudioBars className="island-live" count={4} kind={audio.kind ?? null} playing={audio.playing} />
          <span className="island-song">{audio.title || audio.label || "Sounds"}</span>
        </button>
        <button type="button" className="island-btn island-music" aria-pressed={audio.playing} aria-label={audio.playing ? `Pause ${audio.label || "sounds"}` : `Play ${audio.label || "sounds"}`} title={audio.playing ? "Pause music" : "Play music"} onClick={() => audioCommand({ action: "toggle" })}>
          {audio.playing ? <Icon.pause /> : <Icon.play />}
        </button>
        <WebPlayer onOpenSounds={onOpenSounds} />
      </div>}
      {/* What hover adds sits at the pill's growing end, so Pause never slides out from under the pointer.
          The task is one tap away too. With music on and no task chosen, the prompt steps aside so the song has the room. */}
      {(started || (taskHere && segment === "focus")) && <div className="island-part island-timer island-more">
        {started && <button type="button" className="island-btn island-extra" disabled={v.hardLocked && v.total !== null} title={v.hardLocked && v.total !== null ? HARD : undefined}
          aria-label={mode === "stopwatch" ? "Finish session · N" : "Skip to next · N"} onClick={() => quickTimer("skip", false)}>
          {mode === "stopwatch" ? <Icon.stop /> : <Icon.skip />}
        </button>}
        {taskHere && segment === "focus" && <button type="button" className="island-task island-extra" onClick={onOpenTasks}
          aria-label={task ? `Current task: ${task}. Open Tasks` : "Choose a task. Open Tasks"} title="Open Tasks · T">{task || "Choose a task"}</button>}
      </div>}
    </div>
  );
}

/** The opened player, wired to this window's own audio. */
function WebPlayer({ onOpenSounds }: { onOpenSounds: () => void }) {
  const audio = useStore(audioRemote);
  const volume = useStore(settings, s => s.sounds.master);
  const muted = useStore(localPreferences, p => p.muted);
  return <>
    <PinGuard />
    <IslandPlayer sound={audio} volume={volume} muted={muted} openLabel="Open Sounds & music"
      bars={<AudioBars count={9} kind={audio.kind} playing={audio.playing} />}
      onToggle={() => audioCommand({ action: "toggle" })} onNext={() => audioCommand({ action: "next" })} onPrev={() => audioCommand({ action: "prev" })}
      onMute={() => audioCommand({ action: "mute" })} onVolume={value => audioCommand({ action: "volume", value })} onOpen={onOpenSounds} />
  </>;
}
