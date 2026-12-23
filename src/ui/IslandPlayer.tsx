import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { SourceTile, hueStyle } from "./AudioBars";
import { Glyph, isGlyphName } from "./Glyph";
import { Icon } from "./icons";

/** What the player needs to know about the sound; the in-window island and the Mac pill both have this. */
export interface IslandSound {
  playing: boolean; label?: string; kind?: "radio" | "mix" | "music" | null; title?: string; detail?: string;
  art?: string; hue?: number; glyph?: string; next?: boolean; since?: number;
}
const STATE: Record<"radio" | "mix" | "music", string> = { radio: "Live", mix: "Mix", music: "Playing" };

/** 4:07, or 1:02:09 past the hour. */
export function clock(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
}

/** How long this has been sounding. It ticks once a second, only while mounted and playing. */
export function OnAir({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return <time className="ip-clock" aria-label={`Playing for ${clock(now - since)}`}>{clock(now - since)}</time>;
}

/** Pinning keeps the player open after the pointer leaves; a click elsewhere or Escape lets it go. */
export function togglePin(from: Element) {
  const island = from.closest<HTMLElement>(".island");
  if (island) island.toggleAttribute("data-pinned");
}
export function PinGuard() {
  useEffect(() => {
    const release = (event: Event) => {
      for (const island of document.querySelectorAll(".island[data-pinned]")) {
        if (event.type === "keydown" ? (event as KeyboardEvent).key === "Escape" : !island.contains(event.target as Node)) island.removeAttribute("data-pinned");
      }
    };
    document.addEventListener("pointerdown", release);
    document.addEventListener("keydown", release);
    return () => { document.removeEventListener("pointerdown", release); document.removeEventListener("keydown", release); };
  }, []);
  return null;
}

/**
 * The island's player: what opens under the pill on hover, keyboard focus or a tap on the artwork. Artwork with the
 * source's badge, the song over who plays it, bars that follow the sound, an honest status line (radio is live, so
 * there is no progress bar to fake, only how long it has been on), a centred transport, and volume on its own row. The timer stays in the pill right above it.
 */
export function IslandPlayer({ sound, volume, muted, bars, openLabel, onToggle, onNext, onPrev, onMute, onVolume, onOpen }: {
  sound: IslandSound; volume: number; muted: boolean; bars: ReactNode; openLabel: string;
  onToggle: () => void; onNext: () => void; onPrev: () => void; onMute: () => void; onVolume: (value: number) => void; onOpen: () => void;
}) {
  const kind = sound.kind ?? "mix";
  const title = sound.title || sound.label || "Sounds";
  const name = sound.label || "sounds";
  const glyph = sound.glyph && isGlyphName(sound.glyph) ? sound.glyph : "music";
  const level = muted ? 0 : Math.round(volume * 100);
  return (
    <div className={`island-player has-hue is-${kind}${sound.playing ? " is-on" : ""}`} style={hueStyle(sound.hue ?? -1)} role="group" aria-label="Now playing">
      <div className="ip-head">
        <button type="button" className="ip-art" onClick={onOpen} aria-label={`${title}${sound.detail ? `, ${sound.detail}` : ""}. ${openLabel}`} title={openLabel}>
          <SourceTile glyph={glyph} art={sound.art} size={52} />
          {sound.art && <span className="ip-badge" aria-hidden="true"><Glyph name={glyph} size={10} /></span>}
        </button>
        <div className="ip-text">
          <b title={title}>{title}</b>
          {sound.detail && <span title={sound.detail}>{sound.detail}</span>}
        </div>
        <span className="ip-wave">{bars}</span>
      </div>
      <div className="ip-line">
        <span className="ip-state">{sound.playing ? STATE[kind] : "Paused"}</span>
        <span className="ip-rule" aria-hidden="true" />
        {sound.playing && sound.since ? <OnAir since={sound.since} /> : null}
      </div>
      {/* Radio steps between stations, so play/pause sits between Previous and Next; a mix or an embed has one control. */}
      <div className="ip-transport">
        {sound.next && <button type="button" className="ip-btn" aria-label="Previous radio station" onClick={onPrev}><Icon.skip /></button>}
        <button type="button" className="ip-btn ip-play" aria-pressed={sound.playing} aria-label={sound.playing ? `Pause ${name}` : `Play ${name}`} onClick={onToggle}>
          {sound.playing ? <Icon.pause /> : <Icon.play />}
        </button>
        {sound.next && <button type="button" className="ip-btn" aria-label="Next radio station" onClick={onNext}><Icon.skip /></button>}
      </div>
      <div className="ip-sound">
        <button type="button" className="ip-btn ip-mute" aria-pressed={muted} aria-label={muted ? "Unmute" : "Mute"} onClick={onMute}>
          {muted ? <Icon.muted /> : <Icon.volume />}
        </button>
        <input type="range" className="ip-volume" min={0} max={100} step={1} value={level} aria-label="Volume" style={{ ["--v" as string]: `${level}%` }}
          onChange={event => onVolume(Number(event.currentTarget.value) / 100)} />
        <span className="ip-level" aria-hidden="true">{level}</span>
      </div>
    </div>
  );
}
