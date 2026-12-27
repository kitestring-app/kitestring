import { useEffect, useRef, useState } from "react";
import { useTimerView } from "../state/timer";
import { useTimerUndo } from "../state/timerUndo";
import { floatingGlass, settings } from "../state/settings";
import { useStore } from "../lib/store";
import { SEGMENT_LABEL } from "../state/timerEngine";
import { Glyph, type GlyphName } from "./Glyph";
import { Icon } from "./icons";
import "./MiniTimer.css";
import { quickTimer } from "./quickControls";
import { audioCommand, audioRemote } from "../audio/floatingControls";
import { AudioBars, RemoteBars, hueStyle } from "./AudioBars";
import { PAPER_LOOKS, useLook } from "./Look";
import { useSystemDark } from "./Background";
import { floatingIsDark, floatingSurfaceAlpha } from "./floatingScheme";

/** Each segment gets its own icon; its colour comes from the look (--state-*). */
const STATE_GLYPH: Record<"focus" | "short" | "long", GlyphName> = { focus: "target", short: "coffee", long: "moon" };

/**
 * The floating timer is a glance and a small remote: time, which segment you are in, pause or start, skip, and the
 * music. Hard mode is honoured exactly as on Focus (no pause or skip while a locked block runs). Ending a session
 * still happens in the main window.
 */
export function MiniTimer({ native = false }: { native?: boolean }) {
  const v = useTimerView();
  const undo = useTimerUndo(v.state);
  const reduceMotion = useStore(settings, s => s.extras.reduceMotion);
  const glass = useStore(floatingGlass);
  const [audio, setAudio] = useState<FloatingAudioState>({ volume: 0.7, muted: false, playing: false, available: false });
  const [volume, setVolume] = useState(0.7);
  const dragging = useRef(false);
  const pendingVolume = useRef<number | null>(null);
  useEffect(() => {
    if (!native) return;
    const off = window.desktop?.onAudioState?.(value => {
      setAudio(value);
      if (!dragging.current && (pendingVolume.current === null || value.volume === pendingVolume.current)) {
        pendingVolume.current = null;
        setVolume(value.volume);
      }
    });
    window.desktop?.requestAudioState?.();
    return off;
  }, [native]);
  useLook();
  useEffect(() => {
    if (!native) return;
    document.documentElement.classList.add("native-mini");
    return () => document.documentElement.classList.remove("native-mini");
  }, [native]);
  useEffect(() => {
    if (!native) return;
    document.documentElement.classList.toggle("reduce-motion", reduceMotion);
    return () => document.documentElement.classList.remove("reduce-motion");
  }, [native, reduceMotion]);
  const alpha = useFloatingScheme(native, glass.opacity);
  const local = useStore(audioRemote);
  const music = native ? audio : local;
  const track = music.available ? music.label ?? "" : "";
  // The song when the station names it, then who is playing it.
  const song = music.available ? [music.title, music.detail].filter(Boolean).join(" · ") || track : "";
  const started = v.running || v.elapsed > 0 || !!v.state.boundary;
  const stopwatch = v.mode === "stopwatch";
  const segment = v.state.segment as "focus" | "short" | "long";
  const label = v.hiddenTime ? SEGMENT_LABEL[segment] : v.mode === "animedoro" && segment === "long" ? "Watch time" : SEGMENT_LABEL[segment];
  return (
    <main className={`mini-timer is-${segment}${v.running ? " is-running" : ""}`} style={{ ["--mini-alpha" as string]: String(alpha) }} aria-label={`Floating timer, ${label}`}>
      {native && <button className="mini-close" aria-label="Close floating timer" onClick={() => void window.desktop?.floatTimer?.(false)}><span aria-hidden="true">×</span></button>}
      <div className="mini-state">
        <span className="mini-state-icon"><Glyph name={STATE_GLYPH[segment] ?? "target"} size={14} /></span>
        <span>{label}</span>
        {v.hardLocked && <span className="mini-lock" title="Hard mode: this block runs to the end"><Glyph name="lock" size={12} title="Hard mode" /></span>}
        {!v.running && !v.hiddenTime && <span className="mini-paused">{v.elapsed > 0 ? "Paused" : "Ready"}</span>}
      </div>
      {v.hiddenTime && (native ? <button className="btn small" aria-label={`${v.running ? "Running" : "Paused"}. Open Kitestring`} onClick={() => window.desktop?.showMain?.()}>{v.running ? "Running" : "Paused"}</button> : <span>{v.running ? "Running" : "Paused"}</span>)}
      {v.hiddenTime && <span className="sr-only" role="timer" aria-live="off">{label}: {v.timeDescription}</span>}
      {!v.hiddenTime && (native
        ? <button className="mini-digits" aria-label={`${v.display}. Open Kitestring`} onClick={() => window.desktop?.showMain?.()}>{v.display}</button>
        : <div className="mini-digits">{v.display}</div>)}
      {!v.hiddenTime && <div className="mini-progress" aria-hidden="true"><i style={{ width: `${v.progress * 100}%` }} /></div>}
      {song && <div className={`mini-track has-hue${music.playing ? " is-playing" : ""}`} style={hueStyle(music.hue ?? -1)} aria-hidden="true">
        {music.playing && (native ? <RemoteBars className="mini-live" count={4} playing /> : <AudioBars className="mini-live" count={4} kind={music.kind ?? null} playing />)}
        <span>{song}</span>
      </div>}
      <div className="mini-bar">
      <div className="mini-controls" role="group" aria-label="Timer controls">
        <button className="mini-btn primary" disabled={v.hardLocked && v.running} title={v.hardLocked && v.running ? "Hard mode: this block runs to the end" : undefined}
          aria-label={v.running ? "Pause timer" : started ? "Resume timer" : "Start timer"} onClick={() => quickTimer("toggle", native)}>
          {v.running ? <Icon.pause /> : <Icon.play />}
        </button>
        {/* Hard mode locks bounded blocks; an open-ended stopwatch can still be finished, as on Focus. */}
        {started && <button className="mini-btn" disabled={v.hardLocked && v.total !== null} title={v.hardLocked && v.total !== null ? "Hard mode: this block runs to the end" : undefined}
          aria-label={stopwatch ? "Finish session" : "Skip to next"} onClick={() => quickTimer("skip", native)}>
          {stopwatch ? <Icon.stop /> : <Icon.skip />}
        </button>}
        {/* It appears where Skip was, so the second half of a double click must not press it. */}
        {undo && <button className="mini-btn mini-undo" aria-label={`Undo. ${undo.message}`} title={undo.message}
          onClick={event => { if (event.detail < 2) quickTimer("undo", native); }}>Undo</button>}
        {music.available && <button className="mini-btn" aria-pressed={music.playing} title={track || undefined} aria-label={`${music.playing ? "Pause" : "Play"} ${track || "music and sounds"}`}
          onClick={() => native ? window.desktop?.audioControl?.({ action: "toggle" }) : audioCommand({ action: "toggle" })}>
          <Icon.music />
        </button>}
      </div>
      {native && <div className="mini-volume" role="group" aria-label="Volume">
        <button className="mini-mute" aria-label={audio.muted ? "Unmute audio" : "Mute audio"} aria-pressed={audio.muted} onClick={() => window.desktop?.audioControl?.({ action: "mute" })}>
          {audio.muted ? <Icon.muted /> : <Icon.volume />}
        </button>
        <input className="range" type="range" min="0" max="1" step="0.01" value={volume} aria-label="Master volume" aria-description="Ambient sounds and radio. Embedded music uses its own volume control." aria-valuetext={`${Math.round(volume * 100)} percent`} onPointerDown={event => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerUp={() => { dragging.current = false; window.desktop?.requestAudioState?.(); }} onPointerCancel={() => { dragging.current = false; window.desktop?.requestAudioState?.(); }} onChange={event => {
          const value = Number(event.target.value);
          setVolume(value); pendingVolume.current = value;
          window.desktop?.audioControl?.({ action: "volume", value });
        }} />
      </div>}
      </div>
    </main>
  );
}

/**
 * Light or dark for the native floating window, and how solid its surface must be. The window has no wallpaper:
 * it sits on the Mac's glass, which follows the OS appearance. Auto and System match that glass; Light and Dark
 * are honoured and the surface is raised until the text passes WCAG AA on the opposite glass.
 */
export function useFloatingScheme(native: boolean, chosen: number): number {
  const scheme = useStore(settings, s => s.appearance.scheme);
  const look = useStore(settings, s => s.appearance.look);
  const osDark = useSystemDark(native);
  const dark = floatingIsDark(scheme, osDark);
  const [alpha, setAlpha] = useState(chosen);
  useEffect(() => {
    if (!native || typeof document === "undefined") return;
    const root = document.documentElement;
    root.classList.toggle("theme-light", !dark);
    root.classList.toggle("paper-dark", dark && PAPER_LOOKS.includes(look));
    const css = getComputedStyle(root);
    const read = (name: string) => css.getPropertyValue(name).trim();
    setAlpha(floatingSurfaceAlpha({ chosen, osDark, surface: read("--surface-solid"), inks: [read("--fg"), read("--fg-dim")] }));
  }, [native, dark, look, osDark, chosen]);
  return native ? alpha : chosen;
}
