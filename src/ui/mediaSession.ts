import { useEffect, useRef } from "react";
import { useStore } from "../lib/store";
import { audioCommand, audioRemote } from "../audio/floatingControls";
import { createKeyHolder } from "../audio/keyHolder";
import { timer, timerActions, useTimerView } from "../state/timer";
import { SEGMENT_LABEL } from "../state/timerEngine";

/**
 * Media keys, headphone buttons and the system's Now Playing (macOS Control Center, Chrome's media hub).
 * Play/pause acts on the music when something is loaded, otherwise on the timer; Next skips the timer block.
 * Browsers only surface a media session while the page holds a player, so with nothing loaded it stays quiet, and
 * keyHolder keeps one paused beside our own sound so the second press resumes it.
 * Hard mode is honoured: a locked block refuses pause and skip in timerActions itself, and Next is not offered.
 */
const keys = createKeyHolder();
/** A leaf so the per-second timer view re-renders only this, never the dashboard. */
export function MediaSessionSync() { useMediaSession(); return null; }

export function useMediaSession() {
  const v = useTimerView();
  const audio = useStore(audioRemote);
  const latest = useRef({ audio, hardLocked: v.hardLocked });
  latest.current = { audio, hardLocked: v.hardLocked };
  const session = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
  const segment = SEGMENT_LABEL[v.state.segment as "focus" | "short" | "long"] ?? "Focus";
  const time = v.hiddenTime ? (v.running ? "Running" : "Paused") : v.display;

  useEffect(() => {
    if (!session) return;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => { try { session.setActionHandler(action, handler); } catch { /* unsupported action */ } };
    // Play and pause ask for a state, not a toggle: a second Pause from headphones must never resume.
    const request = (play: boolean) => () => {
      const audio = latest.current.audio;
      if (audio.available) { if (audio.playing !== play) audioCommand({ action: "toggle" }); return; }
      const running = timer.get().startedAt !== null;
      if (play && !running) timerActions.start();
      else if (!play && running) timerActions.pause();
    };
    set("play", request(true));
    set("pause", request(false));
    return () => { set("play", null); set("pause", null); set("nexttrack", null); };
  }, [session]);

  useEffect(() => {
    if (!session) return;
    try {
      session.setActionHandler("nexttrack", v.hardLocked && v.total !== null ? null : () => {
        const t = timer.get();
        if (t.segment !== "focus" || t.startedAt !== null || t.elapsedBefore > 0) timerActions.skip();
      });
    } catch { /* unsupported action */ }
  }, [session, v.hardLocked, v.total]);

  const mine = audio.available && audio.kind !== "music";
  useEffect(() => { if (session) keys.sync(mine, audio.playing); }, [session, mine, audio.playing]);
  useEffect(() => () => keys.release(), []);

  useEffect(() => {
    if (!session || typeof MediaMetadata === "undefined") return;
    const named = audio.available && !!audio.label;
    const title = named ? audio.title || audio.label : `${segment} · ${time}`;
    // The system's Now Playing shows the song, who plays it, and the cover when the station publishes one.
    const artist = named ? [audio.detail, `${segment} · ${time}`].filter(Boolean).join(" · ") : "Kitestring";
    session.metadata = new MediaMetadata({ title, artist, album: "Kitestring", ...named && audio.art ? { artwork: [{ src: audio.art }] } : {} });
    session.playbackState = audio.available ? (audio.playing ? "playing" : "paused") : v.running ? "playing" : "paused";
  }, [session, audio.available, audio.label, audio.title, audio.detail, audio.art, audio.playing, segment, time, v.running]);
}
