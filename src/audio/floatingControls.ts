import { useEffect, useRef } from "react";
import { localPreferences, localPreferencesUpdate, settings, settingsUpdate } from "../state/settings";
import { RADIO_STATIONS } from "../data/radio";
import type { Store } from "../lib/store";
import { radioPlayer } from "./radio";

interface MixControls { playing: boolean; available: boolean; toggle: () => void; /** What the mix or embed is, for the quick controls. */ label?: string }

/** What the quick controls (island, floating timer, tray) show for audio. The bridge carries the label only when one exists. */
export interface AudioRemoteState { playing: boolean; available: boolean; label: string }
const IDLE: AudioRemoteState = { playing: false, available: false, label: "" };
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

/** Runs in the audio-owning dashboard, including when its Sounds panel is hidden. */
export function useFloatingAudio(mix: MixControls) {
  const current = useRef(mix);
  current.current = mix;
  const resume = useRef({ mix: false, radio: false });
  useEffect(() => {
    const bridge = window.desktop;
    const snapshot = () => {
      const radio = radioPlayer.state.get();
      const radioPlaying = radio.status === "playing" || radio.status === "loading";
      const station = radio.stationId ? RADIO_STATIONS.find(s => s.id === radio.stationId)?.name ?? "Radio" : "";
      const playing = current.current.playing || radioPlaying;
      const available = current.current.available || radio.stationId !== null;
      // Name what is (or would resume) playing: the radio while it plays, else the mix or embed, else the paused station.
      const label = radioPlaying ? station : current.current.label || station;
      return { playing, available, label };
    };
    const publish = () => {
      const { playing, available, label } = snapshot();
      const prev = audioRemote.get();
      if (prev.playing !== playing || prev.available !== available || prev.label !== label) audioRemote.set({ playing, available, label });
      bridge?.publishAudioState?.({ volume: settings.get().sounds.master, muted: localPreferences.get().muted, playing, available, ...label ? { label: label.slice(0, 80) } : {} });
    };
    const command = (value: FloatingAudioCommand) => {
      if (value.action === "volume") { settingsUpdate("sounds", { master: value.value }); localPreferencesUpdate({ muted: false }); }
      else if (value.action === "mute") localPreferencesUpdate({ muted: !localPreferences.get().muted });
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
    const off = [settings.subscribe(publish), localPreferences.subscribe(publish), radioPlayer.state.subscribe(publish), bridge?.onAudioAction?.(command), bridge?.onAudioRequest?.(publish)];
    publish();
    return () => { off.forEach(fn => fn?.()); if (runCommand === command) runCommand = null; audioRemote.set(IDLE); };
  }, []);
  useEffect(() => {
    const radio = radioPlayer.state.get();
    const playing = mix.playing || radio.status === "playing" || radio.status === "loading";
    const available = mix.available || radio.stationId !== null;
    const station = radio.stationId ? RADIO_STATIONS.find(s => s.id === radio.stationId)?.name ?? "Radio" : "";
    const label = radio.status === "playing" || radio.status === "loading" ? station : mix.label || station;
    audioRemote.set({ playing, available, label });
    window.desktop?.publishAudioState?.({ volume: settings.get().sounds.master, muted: localPreferences.get().muted, playing, available, ...label ? { label: label.slice(0, 80) } : {} });
  }, [mix.playing, mix.available, mix.label]);
}
