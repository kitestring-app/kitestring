import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../lib/store";
import { settings } from "../state/settings";
import { useTimerView } from "../state/timer";
import { useTimerUndo } from "../state/timerUndo";
import { SEGMENT_LABEL } from "../state/timerEngine";
import { currentTask, tasks } from "../state/tasks";
import { RemoteBars, SourceTile, hueStyle } from "./AudioBars";
import { Glyph, type GlyphName } from "./Glyph";
import { Icon } from "./icons";
import { IslandPlayer } from "./IslandPlayer";
import { createIslandDrag } from "./islandDrag";
import { useLook } from "./Look";
import { useFloatingScheme } from "./MiniTimer";
import { extraWidth } from "./islandGrowth";
import { quickTimer, ringProgress } from "./quickControls";
import "./QuickIsland.css";

const STATE_GLYPH: Record<"focus" | "short" | "long", GlyphName> = { focus: "target", short: "coffee", long: "moon" };
const HARD = "Hard mode: this block runs to the end";

/**
 * Mac only: the island at the top of the screen, in its own always-on-top window under the menu bar. It is the
 * in-window island's twin, driven through the floating-timer bridge: time (opens Kitestring), Start/Pause, the music's own play/pause, and on
 * hover Skip, the task and the full player. The main process opens it only while something is live, and sizes the window
 * to whatever this pill measures.
 */
// One pill per window, so one drag tracker for the module.
const drag = createIslandDrag((phase, x, y) => window.desktop?.dragIsland?.(phase, x, y));
export function TopIsland() {
  const v = useTimerView();
  const undo = useTimerUndo(v.state);
  const mode = useStore(settings, s => s.timer.mode);
  const reduceMotion = useStore(settings, s => s.extras.reduceMotion);
  const task = useStore(tasks, all => currentTask(all)?.title ?? "");
  const [audio, setAudio] = useState<FloatingAudioState>({ volume: 0.7, muted: false, playing: false, available: false });
  const pill = useRef<HTMLDivElement>(null);
  const player = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLDivElement>(null);
  useLook();
  useFloatingScheme(true, 0.9);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("native-mini", "native-island");
    return () => root.classList.remove("native-mini", "native-island");
  }, []);
  useEffect(() => { document.documentElement.classList.toggle("reduce-motion", reduceMotion); }, [reduceMotion]);
  useEffect(() => {
    const off = window.desktop?.onAudioState?.(setAudio);
    window.desktop?.requestAudioState?.();
    return off;
  }, []);
  // Parked near an edge, the pill keeps its place and the player opens away from that edge.
  useEffect(() => window.desktop?.onIslandSide?.(side => {
    const { dataset } = document.documentElement;
    dataset.islandOpens = side.up ? "up" : "down"; dataset.islandAlign = side.align;
  }), []);
  const segment = v.state.segment as "focus" | "short" | "long";
  const started = v.running || v.elapsed > 0 || !!v.state.boundary;
  // The window follows the pill: report its size whenever it grows or shrinks (hover, a longer track name),
  // and the size it has at rest, which is what keeps it in place on the screen.
  useLayoutEffect(() => {
    const el = pill.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // The opened player hangs under the pill; while it shows, the window covers both.
    const report = () => {
      const r = el.getBoundingClientRect(), p = player.current?.getBoundingClientRect();
      const open = !!p && p.width > 0 && p.height > 0;
      window.desktop?.resizeIsland?.(Math.max(r.width, open ? p.width : 0) + 16, (open ? Math.max(r.bottom, p.bottom) - Math.min(r.top, p.top) : r.height) + 12,
        { width: r.width - extraWidth(el, more.current) + 16, height: r.height + 12 });
    };
    const observer = new ResizeObserver(report);
    observer.observe(el); if (player.current) observer.observe(player.current); if (more.current) observer.observe(more.current); report();
    return () => observer.disconnect();
  }, [audio.available, started, task, segment, undo]);

  const label = mode === "animedoro" && segment === "long" ? "Watch time" : mode === "stopwatch" && segment === "focus" ? "Stopwatch" : SEGMENT_LABEL[segment];
  const time = v.hiddenTime ? (v.running ? "Running" : started ? "Paused" : "Ready") : v.display;
  const locked = v.hardLocked && v.total !== null;
  const open = () => window.desktop?.showMain?.();
  return (
    <main className="top-island-root">
      <div ref={pill} className={`island top-island is-${segment}${v.running ? " is-running" : ""}${audio.playing ? " is-playing" : ""}`} role="group" aria-label="Kitestring island"
        onPointerDown={drag.onPointerDown} onPointerMove={drag.onPointerMove} onPointerUp={drag.onPointerUp} onPointerCancel={drag.onPointerCancel} onClickCapture={drag.onClickCapture}>
        <div className="island-part island-timer">
          <button type="button" className="island-time" onClick={open} aria-label={`${label}, ${v.hiddenTime ? time : v.timeDescription}${v.running ? "" : started ? ", paused" : ""}. Open Kitestring`}>
            <span className="island-dot" aria-hidden="true"><Glyph name={STATE_GLYPH[segment] ?? "target"} size={12} /></span>
            <span className="island-digits">{time}</span>
            {!v.hiddenTime && v.total !== null && <span className="island-ring" aria-hidden="true" style={{ ["--p" as string]: ringProgress(v.progress) }} />}
          </button>
          <button type="button" className="island-btn primary" disabled={v.hardLocked && v.running} title={v.hardLocked && v.running ? HARD : undefined}
            aria-label={v.running ? "Pause timer" : started ? "Resume timer" : "Start timer"} onClick={() => quickTimer("toggle", true)}>
            {v.running ? <Icon.pause /> : <Icon.play />}
          </button>
          {/* On a break the task is what comes next, and it stays visible. */}
          {task && segment !== "focus" && <button type="button" className="island-task" onClick={open} aria-label={`Up next: ${task}. Open Kitestring`}>{`Next: ${task}`}</button>}
        </div>
        {audio.available && <>
          <span className="island-sep" aria-hidden="true" />
          <div className="island-part island-audio has-hue" style={hueStyle(audio.hue ?? -1)}>
            <button type="button" className="island-btn island-now" aria-label={`Now playing: ${audio.title || audio.label || "music and sounds"}. Open Kitestring`} onClick={open}>
              <SourceTile glyph={audio.glyph ?? "music"} art={audio.art} size={24} />
              <RemoteBars className="island-live" count={4} playing={audio.playing} />
              <span className="island-song">{audio.title || audio.label || "Sounds"}</span>
            </button>
            <button type="button" className="island-btn island-music" aria-pressed={audio.playing} aria-label={`${audio.playing ? "Pause" : "Play"} ${audio.label || "music and sounds"}`}
              onClick={() => window.desktop?.audioControl?.({ action: "toggle" })}>
              {audio.playing ? <Icon.pause /> : <Icon.play />}
            </button>
            <div ref={player} className="island-player-host">
              <IslandPlayer sound={audio} volume={audio.volume} muted={audio.muted} openLabel="Open Kitestring" bars={<RemoteBars count={9} playing={audio.playing} />}
                onToggle={() => window.desktop?.audioControl?.({ action: "toggle" })} onNext={() => window.desktop?.audioControl?.({ action: "next" })} onPrev={() => window.desktop?.audioControl?.({ action: "prev" })}
                onMute={() => window.desktop?.audioControl?.({ action: "mute" })} onVolume={value => window.desktop?.audioControl?.({ action: "volume", value })} onOpen={open} />
            </div>
          </div>
        </>}
        {/* What hover adds sits at the pill's growing end, so Pause never slides out from under the pointer. */}
        {(started || undo || (task && segment === "focus")) && <div ref={more} className="island-part island-timer island-more">
          {started && <button type="button" className="island-btn island-extra" disabled={locked} title={locked ? HARD : undefined}
            aria-label={mode === "stopwatch" ? "Finish session" : "Skip to next"} onClick={() => quickTimer("skip", true)}>
            {mode === "stopwatch" ? <Icon.stop /> : <Icon.skip />}
          </button>}
          {/* Shown without hover for its five seconds. It takes Skip's place, so a double click's second half is ignored. */}
          {undo && <button type="button" className="island-undo" aria-label={`Undo. ${undo.message}`} title={undo.message}
            onClick={event => { if (event.detail < 2) quickTimer("undo", true); }}>Undo</button>}
          {task && segment === "focus" && <button type="button" className="island-task island-extra" onClick={open} aria-label={`Current task: ${task}. Open Kitestring`}>{task}</button>}
        </div>}
      </div>
    </main>
  );
}
