import { useEffect, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { bassOf, prefersReducedMotion, sampleLevels } from "../audio/levels";
import type { LevelKind } from "../audio/levels";
import { Glyph, isGlyphName } from "./Glyph";
import "./AudioBars.css";

const FRAME_MS = 1000 / 30;
/** The shape bars rest in when nothing plays or motion is off: a quiet, uneven skyline rather than a flat line. */
const rest = (i: number, count: number) => 0.14 + 0.1 * Math.abs(Math.sin((i + 1) * 12.9898 + count));
const still = (i: number, count: number) => 0.3 + 0.45 * Math.abs(Math.sin((i + 1) * 0.9 + count * 0.37));

/**
 * Drives the children of `ref` (one per bar) from the live audio, writing transforms straight to the DOM so React
 * never re-renders per frame. It runs at 30 frames a second, only while `playing`, only while the bars are on
 * screen in a visible tab, and not at all when motion is reduced. `beat` receives a `--beat` custom property
 * (0..1, the low end) for glows.
 */
export function useAudioBars(ref: RefObject<HTMLElement | null>, { kind, playing, beat }: { kind: LevelKind | null; playing: boolean; beat?: RefObject<HTMLElement | null> }) {
  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    const bars = Array.from(host.children) as HTMLElement[];
    const paint = (fn: (i: number) => number) => bars.forEach((bar, i) => { bar.style.transform = `scaleY(${fn(i).toFixed(3)})`; });
    const glow = beat?.current;
    if (!playing) { paint(i => rest(i, bars.length)); glow?.style.setProperty("--beat", "0"); return; }
    if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") { paint(i => still(i, bars.length)); glow?.style.setProperty("--beat", "0.35"); return; }
    const levels = new Float32Array(bars.length), shown = new Float32Array(bars.length);
    let frame = 0, last = 0, pulse = 0;
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      if (time - last < FRAME_MS - 2) return;
      last = time;
      if (!host.offsetParent) return; // hidden panel or tab: keep the loop cheap
      sampleLevels(kind, levels, time / 1000);
      for (let i = 0; i < bars.length; i++) {
        // Rise fast, fall slowly: it reads as music rather than noise.
        shown[i] = levels[i] > shown[i] ? levels[i] : shown[i] * 0.86 + levels[i] * 0.14;
        bars[i].style.transform = `scaleY(${Math.max(0.06, shown[i]).toFixed(3)})`;
      }
      if (glow) { pulse = pulse * 0.8 + bassOf(shown) * 0.2; glow.style.setProperty("--beat", pulse.toFixed(3)); }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [ref, beat, kind, playing]);
}

/** A row of bars that follows the audio. Decorative: hidden from assistive tech. */
export function AudioBars({ count, kind, playing, className = "", beat, style }: { count: number; kind: LevelKind | null; playing: boolean; className?: string; beat?: RefObject<HTMLElement | null>; style?: CSSProperties }) {
  const ref = useRef<HTMLSpanElement>(null);
  useAudioBars(ref, { kind, playing, beat });
  return (
    <span ref={ref} className={`audio-bars${playing ? " is-playing" : ""} ${className}`.trim()} style={style} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => <i key={i} />)}
    </span>
  );
}

/** Identity colour as CSS custom properties; a negative hue keeps the look's own accent. */
export function hueStyle(hue: number): CSSProperties {
  return hue >= 0 ? { "--h": String(Math.round(hue) % 360) } as CSSProperties : {};
}

/**
 * Bars for the Mac's other windows (top pill, floating timer), which cannot read the audio themselves: the
 * dashboard sends a few levels ten times a second. Until any arrive, and for sources that cannot be read, a
 * gentle CSS loop plays instead (and holds still when motion is reduced).
 */
export function RemoteBars({ count, playing, className = "" }: { count: number; playing: boolean; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const host = ref.current;
    const subscribe = window.desktop?.onAudioLevels;
    if (!host || !subscribe || !playing) return;
    const bars = Array.from(host.children) as HTMLElement[];
    let idle: ReturnType<typeof setTimeout> | undefined;
    const off = subscribe(values => {
      if (!Array.isArray(values) || !values.length) return;
      host.classList.add("is-fed");
      bars.forEach((bar, i) => { bar.style.transform = `scaleY(${Math.max(0.1, Math.min(1, (values[i % values.length] ?? 0) / 100)).toFixed(2)})`; });
      clearTimeout(idle);
      // The feed stops when the main window is throttled or the source changes: fall back rather than freeze.
      idle = setTimeout(() => { host.classList.remove("is-fed"); bars.forEach(bar => { bar.style.transform = ""; }); }, 600);
    });
    return () => { off?.(); clearTimeout(idle); host.classList.remove("is-fed"); bars.forEach(bar => { bar.style.transform = ""; }); };
  }, [playing]);
  return (
    <span ref={ref} className={`audio-bars remote-bars${playing ? " is-playing" : ""} ${className}`.trim()} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => <i key={i} />)}
    </span>
  );
}

/** Square identity tile for whatever is loaded: its icon on its colour, with cover art on top when there is some. */
export function SourceTile({ glyph, art, size }: { glyph: string; art?: string; size: number }) {
  const [failed, setFailed] = useState("");
  return (
    <span className="tone-tile" style={{ width: size, height: size }} aria-hidden="true">
      <Glyph name={isGlyphName(glyph) ? glyph : "music"} size={Math.round(size * 0.5)} />
      {art && failed !== art && <img src={art} alt="" width={size} height={size} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(art)} />}
    </span>
  );
}

