import { useEffect, useRef } from "react";
import { localPreferences, localPreferencesUpdate, settings, settingsUpdate } from "../state/settings";
import { RADIO_STATIONS } from "../data/radio";
import type { Store } from "../lib/store";
import { radioPlayer } from "./radio";

import { hasLiveLevels, prefersReducedMotion, sampleLevels } from "./levels";
import type { LevelKind } from "./levels";

interface MixControls {
  playing: boolean; available: boolean; toggle: () => void;
  /** What the mix or embed is, for the quick controls. */ label?: string;
  /** "mix" for ambient sounds, "music" for a provider embed. */ kind?: "mix" | "music";
  /** A second line: the provider, or how many layers. */ detail?: string;
  hue?: number; glyph?: string;
}

/** What the quick controls (island, floating timer, tray) show for audio. The bridge carries the extras only when they exist. */
export interface AudioRemoteState {
  playing: boolean; available: boolean; label: string;
  /** Which source this describes; null when nothing is loaded. */ kind: LevelKind | null;
  /** Track, mix or station name. */ title: string;
  /** Artist and station, provider, or layer count. */ detail: string;
  /** Cover art, only from a station's own named hosts. */ art: string;
  /** Identity colour 0-359, or -1 for the look's own accent. */ hue: number;
  glyph: string;
  /** True when Next changes station. */ next: boolean;
  /** When this started sounding (ms since epoch), for "on air" time; 0 while nothing plays. */ since: number;
}
const IDLE: AudioRemoteState = { playing: false, available: false, label: "", kind: null, title: "", detail: "", art: "", hue: -1, glyph: "", next: false, since: 0 };
function liveStore<T>(key: string, initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    key, ready: Promise.resolve(), get: () => value,
    set(next) { value = typeof next === "function" ? (next as (prev: T) => T)(value) : next; listeners.forEach(fn => fn()); },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}
export const audioRemote = liveStore<AudioRemoteState>("audioRemote", IDLE);

/** Sends a play/pause, mute or volume change to the audio-owning dashboard. Null until the dashboard mounts. */
let runCommand: ((value: FloatingAudioCommand) => void) | null = null;
export function audioCommand(value: FloatingAudioCommand) { runCommand?.(value); }

function describe(mix: MixControls, prev: AudioRemoteState = IDLE, now = Date.now()): AudioRemoteState {
  const radio = radioPlayer.state.get();
  const radioPlaying = radio.status === "playing" || radio.status === "loading";
  const station = radio.stationId ? RADIO_STATIONS.find(s => s.id === radio.stationId) : undefined;
  const playing = mix.playing || radioPlaying;
  const available = mix.available || radio.stationId !== null;
  // Name what is (or would resume) playing: the radio while it plays, else the mix or embed, else the paused station.
  const useRadio = !!station && (radioPlaying || !mix.available || !mix.label);
  if (!available) return IDLE;
  if (useRadio) {
    const info = radioPlaying ? radio.info : null;
    return {
      playing, available, kind: "radio", label: station.name, title: info?.title || station.name,
      detail: info ? [info.artist, station.name].filter(Boolean).join(" · ") : radio.status === "loading" ? "Connecting…" : `${station.description} · ${station.network}`,
      art: info?.art ?? "", hue: station.hue, glyph: station.glyph, next: true,
      // A station counts from when its sound arrived, so the clock survives song changes.
      since: radioPlaying ? radio.since ?? 0 : 0,
    };
  }
  const label = mix.label ?? "";
  return { playing, available, kind: mix.kind ?? "mix", label, title: label, detail: mix.detail ?? "", art: "", hue: mix.hue ?? -1, glyph: mix.glyph ?? "", next: false,
    since: !playing ? 0 : prev.playing && prev.kind !== "radio" && prev.label === label && prev.since ? prev.since : now };
}
const same = (a: AudioRemoteState, b: AudioRemoteState) => (Object.keys(a) as (keyof AudioRemoteState)[]).every(key => a[key] === b[key]);
/** The bridge payload: the four base fields always, everything else only when it says something. */
function payload(state: AudioRemoteState): FloatingAudioState {
  return {
    volume: settings.get().sounds.master, muted: localPreferences.get().muted, playing: state.playing, available: state.available,
    ...state.label ? { label: state.label.slice(0, 80) } : {},
    ...state.available && state.kind ? {
      kind: state.kind,
      ...state.title && state.title !== state.label ? { title: state.title.slice(0, 120) } : {},
      ...state.detail ? { detail: state.detail.slice(0, 120) } : {},
      ...state.art ? { art: state.art } : {},
      ...state.hue >= 0 ? { hue: Math.round(state.hue) % 360 } : {},
      ...state.glyph ? { glyph: state.glyph } : {},
      ...state.next ? { next: true } : {},
      ...state.since > 0 ? { since: Math.round(state.since) } : {},
    } : {},
  };
}
function publishState(mix: MixControls) {
  const next = describe(mix, audioRemote.get());
  if (!same(audioRemote.get(), next)) audioRemote.set(next);
  window.desktop?.publishAudioState?.(payload(next));
}

/** How often the Mac's other windows (top pill, floating timer) hear the levels. A few small numbers, ten times a second. */
const LEVEL_MS = 100;
const REMOTE_BANDS = 4;

/** Runs in the audio-owning dashboard, including when its Sounds panel is hidden. */
export function useFloatingAudio(mix: MixControls) {
  const current = useRef(mix);
  current.current = mix;
  const resume = useRef({ mix: false, radio: false });
  useEffect(() => {
    const bridge = window.desktop;
    const publish = () => publishState(current.current);
    const command = (value: FloatingAudioCommand) => {
      if (value.action === "volume") { settingsUpdate("sounds", { master: value.value }); localPreferencesUpdate({ muted: false }); }
      else if (value.action === "mute") localPreferencesUpdate({ muted: !localPreferences.get().muted });
      else if (value.action === "next" || value.action === "prev") { if (audioRemote.get().next) radioPlayer.next(value.action === "next" ? 1 : -1); }
      else {
        const radio = radioPlayer.state.get();
        const radioPlaying = radio.status === "playing" || radio.status === "loading";
        if (radioPlaying || current.current.playing) {
          resume.current = { mix: current.current.playing, radio: radioPlaying };
          if (radioPlaying) radioPlayer.pause();
          if (current.current.playing) current.current.toggle();
        } else {
          if (resume.current.radio && radio.stationId) radioPlayer.toggle(radio.stationId);
          if (current.current.available && (resume.current.mix || !radio.stationId)) current.current.toggle();
          else if (!resume.current.radio && radio.stationId) radioPlayer.toggle(radio.stationId);
        }
      }
      publish();
    };
    runCommand = command;
    // Levels for the Mac's other windows, only while real audio plays and motion is welcome.
    const bands = new Float32Array(REMOTE_BANDS);
    let levels: ReturnType<typeof setInterval> | undefined;
    const feed = () => {
      const state = audioRemote.get();
      const wanted = !!bridge?.publishAudioLevels && state.playing && hasLiveLevels(state.kind) && !prefersReducedMotion();
      if (wanted && !levels) levels = setInterval(() => {
        const now = audioRemote.get();
        if (!now.playing || !sampleLevels(now.kind, bands, 0)) return;
        bridge!.publishAudioLevels!(Array.from(bands, v => Math.round(v * 100)));
      }, LEVEL_MS);
      else if (!wanted && levels) { clearInterval(levels); levels = undefined; }
    };
    const off = [settings.subscribe(() => { publish(); feed(); }), localPreferences.subscribe(publish), radioPlayer.state.subscribe(publish), audioRemote.subscribe(feed), bridge?.onAudioAction?.(command), bridge?.onAudioRequest?.(publish)];
    publish();
    feed();
    return () => { off.forEach(fn => fn?.()); clearInterval(levels); if (runCommand === command) runCommand = null; audioRemote.set(IDLE); };
  }, []);
  useEffect(() => { publishState(mix); }, [mix.playing, mix.available, mix.label, mix.kind, mix.detail, mix.hue, mix.glyph]); // eslint-disable-line react-hooks/exhaustive-deps
}
