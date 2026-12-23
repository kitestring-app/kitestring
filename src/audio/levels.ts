// Live audio levels for visuals (the Sounds panel, the island, the Mac pill).
// Real spectrum where the audio is ours to read: the ambient mix (Web Audio) and radio streams that send CORS
// headers. Provider embeds (YouTube, Spotify…) play inside their own frame, so their bars are a calm, clearly
// decorative motion instead. Nothing here changes what you hear.
import { mixAnalyser } from "./core";

export type LevelKind = "radio" | "mix" | "music";
interface Tap { analyser: AnalyserNode; /** Element volume, so quiet settings still draw full-height bars. */ gain: () => number }

let radioTap: Tap | null = null;
let radioContext: AudioContext | null = null;
let bins: Uint8Array<ArrayBuffer> | null = null;

/**
 * Routes a CORS-enabled media element through an analyser. One-way: an element can be tapped once, for life.
 * Returns false (and leaves the element untouched) wherever that is not safe, so audio always keeps playing.
 */
export function tapRadioElement(audio: HTMLAudioElement): boolean {
  try {
    if (typeof AudioContext === "undefined") return false;
    // Without a user gesture the context could stay suspended and mute the stream. Never risk that.
    const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (!window.desktop && active && !active.hasBeenActive) return false;
    const context = radioContext ??= new AudioContext({ latencyHint: "playback" });
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.8;
    context.createMediaElementSource(audio).connect(analyser).connect(context.destination);
    context.onstatechange = () => { if (context.state === "suspended" && !audio.paused) void context.resume().catch(() => {}); };
    radioTap = { analyser, gain: () => audio.volume };
    return true;
  } catch { return false; }
}
/** Wake the radio's audio graph for playback, or let the hardware rest while nothing plays. */
export function radioGraph(running: boolean) {
  const context = radioContext;
  if (!context) return;
  if (running && context.state === "suspended") void context.resume().catch(() => {});
  else if (!running && context.state === "running") void context.suspend().catch(() => {});
}
export function releaseRadioTap() { radioTap = null; }
/** True when the bars for this kind follow the real audio. */
export function hasLiveLevels(kind: LevelKind | null): boolean {
  return kind === "radio" ? radioTap !== null : kind === "mix";
}

/** Log-spaced band edges so bass, mids and highs each get a fair share of bars. */
function bandEdges(count: number, size: number): number[] {
  const edges: number[] = [];
  const top = Math.min(size, Math.round(size * 0.72));
  for (let i = 0; i <= count; i++) edges.push(Math.max(i, Math.round(1 + (top - 1) * ((Math.pow(32, i / count) - 1) / 31))));
  return edges;
}
const edgeCache = new Map<string, number[]>();

/** Decorative motion: slow overlapping waves, different per bar. Used when the audio cannot be read. */
export function syntheticLevels(out: Float32Array, seconds: number): void {
  for (let i = 0; i < out.length; i++) {
    const a = Math.sin(seconds * 1.7 + i * 0.9), b = Math.sin(seconds * 2.9 + i * 1.7 + 1.3), c = Math.sin(seconds * 0.6 + i * 0.35);
    out[i] = Math.max(0.08, Math.min(1, 0.42 + 0.2 * a + 0.16 * b + 0.14 * c));
  }
}

/**
 * Fills `out` with 0..1 band levels for what is playing. Returns true when they came from the real audio.
 * `seconds` drives the decorative fallback and may be any monotonic clock.
 */
export function sampleLevels(kind: LevelKind | null, out: Float32Array, seconds: number): boolean {
  const tap = kind === "radio" ? radioTap : null;
  const analyser = tap?.analyser ?? (kind === "mix" ? mixAnalyser() : null);
  if (!analyser) { syntheticLevels(out, seconds); return false; }
  const size = analyser.frequencyBinCount;
  if (!bins || bins.length !== size) bins = new Uint8Array(new ArrayBuffer(size));
  analyser.getByteFrequencyData(bins);
  const key = `${out.length}:${size}`;
  let edges = edgeCache.get(key);
  if (!edges) edgeCache.set(key, edges = bandEdges(out.length, size));
  // getByteFrequencyData is in dB, so undo a volume cut as an offset rather than a multiplier.
  const volume = tap ? Math.max(0.03, tap.gain()) : 1;
  const lift = tap ? Math.min(90, -20 * Math.log10(volume) * (255 / 70)) : 0;
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const from = edges[i], to = Math.max(from + 1, edges[i + 1]);
    for (let b = from; b < to && b < size; b++) sum += bins[b];
    const raw = sum / (to - from);
    // Music leans to the low end: a curve for contrast and a gentle tilt keep the highs from sitting flat.
    const level = raw <= 0 ? 0 : Math.min(1, (raw + lift) / 255);
    out[i] = Math.min(1, Math.pow(level, 1.8) * (0.8 + 0.7 * i / out.length));
  }
  return true;
}

/** One 0..1 number for glows and pulses: the low end, where the beat lives. */
export function bassOf(levels: Float32Array): number {
  const n = Math.max(1, Math.floor(levels.length / 4));
  let sum = 0;
  for (let i = 0; i < n; i++) sum += levels[i];
  return sum / n;
}

export function prefersReducedMotion(): boolean {
  if (typeof document === "undefined") return true;
  if (document.documentElement.classList.contains("reduce-motion")) return true;
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}
