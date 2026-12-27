import { useEffect, useRef, useState } from "react";
import { hasLiveLevels } from "../../audio/levels";
import { pinRadio, radioPlayer, radioStore, setRadioVolume } from "../../audio/radio";
import { RADIO_GENRES, RADIO_STATIONS, selectRadioStations } from "../../data/radio";
import type { RadioGenre } from "../../data/radio";
import { useStore } from "../../lib/store";
import { AudioBars, SourceTile, hueStyle } from "../AudioBars";
import { Icon } from "../icons";
import "./RadioTab.css";

function PinIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="var(--icon-stroke, 1.8)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 3 6 0-1 6 4 4v2H6v-2l4-4zM12 15v6" /></svg>;
}
function ExternalIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="var(--icon-stroke, 1.8)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3h7v7M21 3 10 14M10 3H4v17h17v-6" /></svg>;
}

const clock = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = total % 60;
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
};
/** Ticks once a second on its own, so the rest of the card does not re-render with it. */
function OnAir({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  return <span className="radio-chip" title="Time since this station connected">On air {clock(now - since)}</span>;
}
const ago = (at: number, now: number) => { const m = Math.round((now - at) / 60000); return m < 1 ? "just now" : `${m} min ago`; };

export function RadioTab({ hidden = false }: { hidden?: boolean }) {
  const preferences = useStore(radioStore);
  const playback = useStore(radioPlayer.state);
  const [query, setQuery] = useState("");
  const [genre, setGenre] = useState<RadioGenre | "All">("All");
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);
  const glow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let mounted = true;
    void radioStore.ready.then(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => { setCopied(false); }, [playback.track]);
  const selected = RADIO_STATIONS.find((s) => s.id === (playback.stationId ?? preferences.lastStation)) ?? RADIO_STATIONS[0];
  const stations = selectRadioStations(query, preferences.pinned, genre);
  const playing = playback.status === "playing";
  const loading = playback.status === "loading";
  const engaged = playing || loading;
  const info = engaged ? playback.info : null;
  const live = playing && hasLiveLevels("radio");
  const title = info?.title ?? selected.name;
  const byline = info ? [info.artist, info.album].filter(Boolean).join(" · ")
    : loading ? "Tuning in…"
    : playing ? (selected.metadata ? "Waiting for the station to name the song…" : `${selected.description} · this station does not publish song names`)
    : `${selected.description} · ${selected.network}`;
  const copy = () => {
    if (!playback.track) return;
    void navigator.clipboard?.writeText(playback.track).then(() => setCopied(true)).catch(() => setCopied(false));
  };
  return (
    <section className="radio-tab" hidden={hidden} aria-label="Internet radio">
      <div className="radio-find">
        <label className="radio-search">
          <span className="sr-only">Find a station</span>
          <input className="input" type="search" placeholder="Find a station…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <div className="radio-genres" role="group" aria-label="Genre">
          {(["All", ...RADIO_GENRES] as const).map((g) => <button key={g} className="btn small" aria-pressed={genre === g} onClick={() => setGenre(g)}>{g}</button>)}
        </div>
      </div>
      <div className="radio-layout" aria-busy={!ready}>
        <ul className="radio-stations" aria-label="Radio stations">
          {stations.map((station) => {
            const active = selected.id === station.id;
            const paused = !active || !engaged;
            const pinned = preferences.pinned.includes(station.id);
            const detail = active && engaged && playback.track ? playback.track : `${station.description} · ${station.network}`;
            return (
              <li key={station.id} className={`radio-station has-hue${active ? " selected" : ""}${active && engaged ? " on-air" : ""}`} style={hueStyle(station.hue)}>
                <button className="radio-station-play" disabled={!ready} aria-label={`${paused ? "Play" : "Pause"} ${station.name}, ${detail}`} aria-pressed={active && engaged} onClick={() => radioPlayer.toggle(station.id)}>
                  <span className="radio-station-tile">
                    <SourceTile glyph={station.glyph} size={40} />
                    <span className="radio-station-state">{paused ? <Icon.play /> : <Icon.pause />}</span>
                  </span>
                  <span className="radio-station-text">
                    <b>{station.name}</b>{" "}
                    <span className="muted small">{detail}</span>
                  </span>
                  {active && engaged && <AudioBars className="radio-station-bars" count={4} kind="radio" playing={playing} />}
                </button>
                <button className="iconbtn radio-pin" disabled={!ready} aria-label={`${pinned ? "Unpin" : "Pin"} ${station.name}`} aria-pressed={pinned} onClick={() => pinRadio(station.id)}><PinIcon /></button>
              </li>
            );
          })}
          {!stations.length && <li className="muted radio-empty">No stations match{query ? ` “${query}”` : ""}{genre !== "All" ? ` in ${genre}` : ""}.</li>}
        </ul>
        <div className={`radio-player card has-hue${playing ? " is-playing" : ""}${loading ? " is-loading" : ""}`} style={hueStyle(selected.hue)}>
          <div ref={glow} className="radio-glow" aria-hidden="true" />
          <div className="radio-now">
            <SourceTile glyph={selected.glyph} art={info?.art} size={84} />
            <div className="radio-now-text">
              <span className="radio-live small">
                <i className="radio-live-dot" aria-hidden="true" />
                {playing ? "Live" : loading ? "Connecting" : playback.status === "error" ? "Off air" : "Ready"}
                <span className="muted"> · {info ? selected.name : selected.network}</span>
              </span>
              <h3 aria-live="polite">{title}</h3>
              <p className="radio-byline">{byline}</p>
            </div>
            <a className="iconbtn radio-site" href={selected.site} target="_blank" rel="noopener noreferrer" aria-label={`Visit ${selected.name} website`} title="Open the station's site"><ExternalIcon /></a>
          </div>
          <AudioBars className="radio-visualizer" count={32} kind="radio" playing={playing} beat={glow} />
          <div className="radio-chips small">
            <span className="radio-chip">{selected.quality}</span>
            {playing && playback.since !== null && <OnAir since={playback.since} />}
            {info?.listeners !== undefined && <span className="radio-chip">{info.listeners.toLocaleString()} listening</span>}
            {playing && <span className="radio-chip" title={live ? "The bars are drawn from the sound itself" : "This stream does not allow its sound to be read, so the bars are decorative"}>{live ? "Bars follow the sound" : "Decorative bars"}</span>}
          </div>
          <div className="radio-transport">
            <button className="iconbtn" disabled={!ready || !playback.track} aria-label={copied ? "Song name copied" : "Copy song name"} title={copied ? "Copied" : "Copy song name"} onClick={copy}>{copied ? <Icon.check /> : <Icon.copy />}</button>
            <button className="btn primary radio-play" disabled={!ready} aria-label={engaged ? "Pause radio" : "Play radio"} onClick={() => radioPlayer.toggle(selected.id)}>{engaged ? <Icon.pause /> : <Icon.play />}{engaged ? "Pause" : "Play"}</button>
            <button className="iconbtn" disabled={!ready} aria-label="Next radio station" title="Next station" onClick={() => radioPlayer.next()}><Icon.skip /></button>
          </div>
          <label className="radio-volume small" title="Station volume, on top of the master volume">
            <Icon.volume />
            <span className="sr-only">Radio volume</span>
            <input className="range" type="range" min="0" max="1" step="0.01" value={preferences.volume} disabled={!ready} onChange={(e) => setRadioVolume(Number(e.target.value))} />
            <output>{Math.round(preferences.volume * 100)}%</output>
          </label>
          {playback.history.length > 0 && (
            <div className="radio-history">
              <span className="small muted">Just played</span>
              <ol>
                {playback.history.map((h) => <li key={`${h.at}-${h.label}`} className="small"><span>{h.label}</span><span className="muted">{ago(h.at, Date.now())}</span></li>)}
              </ol>
            </div>
          )}
          <p className="small radio-status" role="status">{playback.error}</p>
        </div>
      </div>
      <p className="muted small radio-foot">Streams connect when you press play and keep going when this panel is closed. Song names and covers come from the station, when it publishes them.</p>
    </section>
  );
}
