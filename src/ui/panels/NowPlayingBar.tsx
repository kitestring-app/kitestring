import { audioCommand, audioRemote } from "../../audio/floatingControls";
import { hasLiveLevels } from "../../audio/levels";
import { useStore } from "../../lib/store";
import { AudioBars, SourceTile, hueStyle } from "../AudioBars";
import { Icon } from "../icons";
import "./NowPlayingBar.css";

const KIND = { radio: "Radio", mix: "Sounds", music: "Music" } as const;

/**
 * One strip at the top of Sounds & music that says what is loaded, whichever tab it came from: the mix, a radio
 * station or a provider's player. Tapping the text jumps to where it is controlled.
 */
export function NowPlayingBar({ onOpen }: { onOpen: (kind: "radio" | "mix" | "music") => void }) {
  const audio = useStore(audioRemote);
  if (!audio.available || !audio.kind) return null;
  const kind = audio.kind;
  const live = audio.playing && hasLiveLevels(kind);
  return (
    <div className={`now-bar has-hue${audio.playing ? " is-playing" : ""}`} style={hueStyle(audio.hue)} role="group" aria-label="Now playing">
      <button type="button" className="now-bar-main" onClick={() => onOpen(kind)} aria-label={`${audio.title || audio.label || KIND[kind]}${audio.detail ? `, ${audio.detail}` : ""}. Show ${KIND[kind]}`}>
        <SourceTile glyph={audio.glyph} art={audio.art} size={40} />
        <span className="now-bar-text">
          <span className="now-bar-kind small">{audio.playing ? "Now playing" : "Paused"} · {KIND[kind]}</span>
          <b>{audio.title || audio.label || KIND[kind]}</b>
          {audio.detail && <span className="muted small">{audio.detail}</span>}
        </span>
      </button>
      <AudioBars className="now-bar-bars" count={14} kind={kind} playing={audio.playing} />
      <span className="sr-only">{audio.playing && !live ? "Decorative animation" : ""}</span>
      <button type="button" className="iconbtn now-bar-btn" aria-pressed={audio.playing} aria-label={audio.playing ? `Pause ${audio.label || "sounds"}` : `Play ${audio.label || "sounds"}`} onClick={() => audioCommand({ action: "toggle" })}>
        {audio.playing ? <Icon.pause /> : <Icon.play />}
      </button>
      {audio.next && <button type="button" className="iconbtn now-bar-btn" aria-label="Next radio station" title="Next station" onClick={() => audioCommand({ action: "next" })}><Icon.skip /></button>}
    </div>
  );
}
