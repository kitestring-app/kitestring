import { INITIAL_RADIO, RADIO_STATIONS, nightrideTrack, polledTrack, radioVolume, restoreRadio, selectRadioStations, trackLabel } from "../data/radio";
import type { RadioPreferences, RadioStation, RadioTrack } from "../data/radio";
import { radioGraph, releaseRadioTap, tapRadioElement } from "./levels";
import { createStore } from "../lib/store";
import type { Store } from "../lib/store";

// Transport state is deliberately volatile: hydration / another tab must never autoplay.
function liveStore<T>(key: string, initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    key, ready: Promise.resolve(), get: () => value,
    set(next) {
      value = typeof next === "function" ? (next as (prev: T) => T)(value) : next;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  };
}

export const radioStore = createStore<RadioPreferences>("radio", INITIAL_RADIO, restoreRadio);
export const nowPlaying = liveStore<"radio" | "embed" | null>("nowPlaying", null);
export interface RadioPlayback {
  stationId: string | null;
  status: "idle" | "loading" | "playing" | "paused" | "error";
  /** "Artist — Title" while the station reports one. */
  track: string | null;
  /** The same song in parts, with cover art and listener count where the station publishes them. */
  info: RadioTrack | null;
  /** Songs heard since this station started, newest first. Kept in memory only. */
  history: readonly { label: string; at: number }[];
  /** When the current connection went live (ms), for "on air for…". */
  since: number | null;
  error: string;
}
const INITIAL_PLAYBACK: RadioPlayback = { stationId: null, status: "idle", track: null, info: null, history: [], since: null, error: "" };
const HISTORY = 4;
/** Waits between attempts to pick a dropped station back up: about four minutes in all, then it asks. */
const RECONNECT_MS = [1_000, 3_000, 8_000, 15_000, 30_000, 60_000, 60_000, 60_000];
const STEADY_MS = 60_000;
const STALL_MS = 20_000;

interface RadioDependencies {
  audio: () => HTMLAudioElement;
  events: (url: string) => EventSource;
  fetch: typeof fetch;
  /** Routes the element through an analyser for visuals. False means "left untouched". */
  tap: (audio: HTMLAudioElement) => boolean;
  now: () => number;
}

export class RadioPlayer {
  readonly state = liveStore<RadioPlayback>("radioPlayback", INITIAL_PLAYBACK);
  private audio: HTMLAudioElement | null = null;
  private tapped = false;
  private masterVolume = 1;
  private generation = 0;
  private attempts = 0;
  /** True once this choice of station has been heard, so a later failure is a drop rather than a bad station. */
  private heard = false;
  private cleanup = () => {};
  private unsubscribeOwner: () => void;
  private unsubscribeVolume: () => void;
  private deps: RadioDependencies;

  constructor(deps: Partial<RadioDependencies> = {}) {
    this.deps = {
      audio: () => new Audio(), events: (url) => new EventSource(url),
      fetch: (...args) => fetch(...args), tap: tapRadioElement, now: () => Date.now(), ...deps,
    };
    this.unsubscribeOwner = nowPlaying.subscribe(() => {
      if (nowPlaying.get() !== "radio") this.pause();
    });
    this.unsubscribeVolume = radioStore.subscribe(() => {
      if (this.audio) this.audio.volume = radioVolume(radioStore.get().volume) * this.masterVolume;
    });
  }

  setMasterVolume(volume: number) {
    this.masterVolume = radioVolume(volume);
    if (this.audio) this.audio.volume = radioVolume(radioStore.get().volume) * this.masterVolume;
  }

  async play(id: string) {
    const station = RADIO_STATIONS.find((s) => s.id === id);
    if (!station) return;
    this.attempts = 0;
    this.heard = false;
    await this.connect(station);
  }

  private async connect(station: RadioStation) {
    const id = station.id;
    this.stopTransport();
    const generation = this.generation;
    const current = () => generation === this.generation;
    this.state.set((s) => ({ stationId: id, status: "loading", track: null, info: null, history: s.stationId === id ? s.history : [], since: null, error: "" }));
    radioStore.set((s) => ({ ...s, lastStation: id }));
    nowPlaying.set("radio");
    try {
      // A tapped element plays silence for a stream without CORS headers, so such a station gets a fresh one.
      if (this.audio && this.tapped && !station.cors) { this.audio = null; this.tapped = false; releaseRadioTap(); }
      const audio = this.audio ??= this.deps.audio();
      audio.preload = "none";
      if (station.cors) audio.crossOrigin = "anonymous";
      else audio.removeAttribute("crossorigin");
      if (station.cors && !this.tapped) this.tapped = this.deps.tap(audio);
      if (this.tapped) radioGraph(true);
      audio.volume = radioVolume(radioStore.get().volume) * this.masterVolume;
      let metadataCleanup: (() => void) | null = null;
      const update = (patch: Partial<RadioPlayback>) => {
        if (current()) this.state.set((s) => ({ ...s, ...patch }));
      };
      const playing = () => {
        if (!current()) return;
        clearTimeout(timeout);
        clearTimeout(stall); stall = undefined;
        this.heard = true;
        steady ??= setTimeout(() => { this.attempts = 0; }, STEADY_MS);
        if (this.tapped) radioGraph(true); // a tapped element is only audible while its graph runs
        if (this.state.get().since === null) update({ since: this.deps.now() });
        update({ status: "playing", error: "" });
        metadataCleanup ??= this.metadata(station, (info) => {
          if (!current()) return;
          const track = trackLabel(info);
          this.state.set((s) => ({
            ...s, track, info,
            history: track && s.track && s.track !== track ? [{ label: s.track, at: this.deps.now() }, ...s.history.filter((h) => h.label !== s.track)].slice(0, HISTORY) : s.history,
          }));
        });
      };
      let stall: ReturnType<typeof setTimeout> | undefined, steady: ReturnType<typeof setTimeout> | undefined;
      // A lost network often ends in silence rather than an error event.
      const stalled = () => { if (current() && this.heard) stall ??= setTimeout(failed, STALL_MS); };
      const waiting = () => { update({ status: "loading" }); stalled(); };
      // "stalled" only means no new data: buffered sound may still be playing, and "playing" won't fire again.
      let position = audio.currentTime;
      const advanced = () => {
        if (audio.currentTime === position) return;
        position = audio.currentTime;
        if (stall) playing();
      };
      const failed = () => this.fail(generation);
      const paused = () => { clearTimeout(stall); stall = undefined; update({ status: "paused", track: null, info: null, since: null }); };
      const events: [string, () => void][] = [
        ["playing", playing], ["waiting", waiting], ["stalled", stalled], ["timeupdate", advanced],
        ["pause", paused], ["error", failed], ["ended", failed],
      ];
      events.forEach(([name, fn]) => audio.addEventListener(name, fn));
      const timeout = setTimeout(failed, 20_000);
      this.cleanup = () => {
        clearTimeout(timeout); clearTimeout(stall); clearTimeout(steady);
        metadataCleanup?.();
        events.forEach(([name, fn]) => audio.removeEventListener(name, fn));
      };
      audio.src = station.stream;
      // play() resolves only once playback starts; rejection must not overwrite a newer choice.
      // https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/play
      await audio.play();
      if (current()) playing();
    } catch (error) {
      if ((error as DOMException)?.name === "NotAllowedError") this.heard = false; // only a click can start it again
      this.fail(generation);
    }
  }

  pause() {
    this.stopTransport();
    this.state.set((s) => ({ ...s, status: s.stationId ? "paused" : "idle", track: null, info: null, since: null, error: "" }));
    if (nowPlaying.get() === "radio") nowPlaying.set(null);
  }

  toggle(id = radioStore.get().lastStation) {
    const state = this.state.get();
    if (state.stationId === id && (state.status === "playing" || state.status === "loading")) this.pause();
    else void this.play(id);
  }

  /** Steps through the stations in list order (pinned first), wrapping at either end. */
  next(step: 1 | -1 = 1) {
    const stations = selectRadioStations("", radioStore.get().pinned);
    const id = this.state.get().stationId ?? radioStore.get().lastStation;
    void this.play(stations[(stations.findIndex((s) => s.id === id) + step + stations.length) % stations.length].id);
  }

  dispose() {
    this.pause();
    this.unsubscribeOwner();
    this.unsubscribeVolume();
    this.audio = null;
    if (this.tapped) releaseRadioTap();
    this.tapped = false;
  }

  private stopTransport() {
    this.generation++;
    this.cleanup();
    this.cleanup = () => {};
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load(); // release the never-ending connection, resume at the live edge
    }
    if (this.tapped) radioGraph(false);
  }

  private fail(generation: number) {
    if (generation !== this.generation) return;
    this.stopTransport();
    const station = RADIO_STATIONS.find((s) => s.id === this.state.get().stationId);
    if (station && this.heard && this.attempts < RECONNECT_MS.length) {
      this.state.set((s) => ({ ...s, status: "loading", track: null, info: null, since: null, error: "" }));
      const waiting = this.generation;
      const again = () => { if (waiting === this.generation) void this.connect(station); };
      const timer = setTimeout(again, RECONNECT_MS[this.attempts++]);
      globalThis.addEventListener?.("online", again);
      this.cleanup = () => { clearTimeout(timer); globalThis.removeEventListener?.("online", again); };
      return;
    }
    if (nowPlaying.get() === "radio") nowPlaying.set(null);
    this.state.set((s) => ({ ...s, status: "error", track: null, info: null, since: null, error: "Station could not play. Check your connection, then retry or choose another station." }));
  }

  private metadata(station: RadioStation, update: (value: RadioTrack | null) => void): () => void {
    const metadata = station.metadata;
    if (!metadata) return () => {};
    if (metadata.kind === "nightride") {
      // The feed names every Nightride station's song. A dropped connection keeps the last song on screen and
      // reconnects (the browser retries by itself; if it gives up, we open a fresh one after a pause).
      let events: EventSource | null = null, retry: ReturnType<typeof setTimeout> | undefined, closed = false;
      const open = () => {
        try {
          const source = events = this.deps.events(metadata.url);
          source.onmessage = (event) => {
            const track = nightrideTrack(event.data, station.id);
            if (track) update(track); // updates for other stations must not clear this one
          };
          source.onerror = () => {
            if (closed || source.readyState !== 2) return;
            source.onmessage = null; source.onerror = null;
            retry = setTimeout(open, 15_000);
          };
        } catch { /* no feed: the stream still plays */ }
      };
      open();
      return () => { closed = true; clearTimeout(retry); if (events) { events.onmessage = null; events.onerror = null; events.close(); } };
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    const poll = async () => {
      request = new AbortController();
      const timeout = setTimeout(() => request?.abort(), 8_000);
      try {
        const response = await this.deps.fetch(metadata.url, { signal: request.signal, credentials: "omit" });
        const track = response.ok ? polledTrack(station, await response.json()) : null;
        if (!stopped) update(track);
      } catch { if (!stopped) update(null); }
      finally {
        clearTimeout(timeout);
        if (!stopped) timer = setTimeout(() => void poll(), 20_000);
      }
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); request?.abort(); };
  }
}

// A single module-owned element survives panel closure and tab changes. Created only on Play.
export const radioPlayer = new RadioPlayer();
export function pinRadio(id: string) {
  if (!RADIO_STATIONS.some((s) => s.id === id)) return;
  radioStore.set((s) => ({ ...s, pinned: s.pinned.includes(id) ? s.pinned.filter((v) => v !== id) : [...s.pinned, id] }));
}
export function setRadioVolume(volume: number) {
  radioStore.set((s) => ({ ...s, volume: radioVolume(volume) }));
}
