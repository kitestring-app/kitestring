import { useEffect, useRef, useState } from "react";
import { getCtx, setMasterVolume } from "../../audio/core";
import { mixerStore, SoundMixer } from "../../audio/mixer";
import { useFloatingAudio } from "../../audio/floatingControls";
import { nowPlaying, radioPlayer } from "../../audio/radio";
import {
  CATEGORIES,
  clampVolume,
  FOCUS_PRESETS,
  SOUNDS,
} from "../../data/sounds";
import type { MixLayer, SoundDefinition } from "../../data/sounds";
import { Glyph, glyphFor, type GlyphName } from "../Glyph";
import { STATIONS, stationEmbed, toEmbedUrl } from "../../data/stations";
import type { MusicEmbed } from "../../data/stations";
import { uid, useStore } from "../../lib/store";
import { localPreferences, localPreferencesReady, localPreferencesUpdate, settings, settingsUpdate } from "../../state/settings";
import { Icon } from "../icons";
import { RadioTab } from "./RadioTab";
import { NowPlayingBar } from "./NowPlayingBar";
import { AudioBars, hueStyle } from "../AudioBars";
import { showDeleteUndo } from "../stats/DeleteUndo";
import "./SoundsPanel.css";

type Tab = "Sounds" | "My Music" | "Stations" | "Radio";
type Player = MusicEmbed & { name: string; /** Built-in live stations carry their own icon and colour. */ glyph?: GlyphName; hue?: number; live?: boolean };
/** A recognisable colour per provider, for the now-playing strip and the island. */
const PROVIDER_HUE: Record<MusicEmbed["provider"], number> = { YouTube: 2, Spotify: 141, "Apple Music": 348, "Amazon Music": 192, SoundCloud: 24 };

/** Take one saved mix or favourite out of its list. The returned function puts it back in the same place. */
function removeSaved<K extends "mixes" | "favourites">(list: K, id: string): (() => void) | undefined {
  const index = mixerStore.get()[list].findIndex((item) => item.id === id);
  if (index < 0) return undefined;
  const item = mixerStore.get()[list][index];
  mixerStore.set((s) => ({ ...s, [list]: s[list].filter((other) => other.id !== id) }));
  return () => mixerStore.set((s) => s[list].some((other) => other.id === id) ? s
    : { ...s, [list]: [...s[list].slice(0, index), item, ...s[list].slice(index)] });
}

export function SoundsPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const data = useStore(mixerStore);
  const savedMaster = useStore(settings, (s) => s.sounds.master);
  const muted = useStore(localPreferences, s => s.muted);
  const master = muted ? 0 : savedMaster;
  const [engine] = useState(() => new SoundMixer());
  const [tab, setTab] = useState<Tab>("Sounds");
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [engaged, setEngaged] = useState(false);
  const [status, setStatus] = useState("");
  const [player, setPlayer] = useState<Player | null>(null);
  const [view, setView] = useState<SoundView>("Quick picks");
  const suspendedMusic = useRef<Player | null>(null);
  const resumeAmbient = useRef(false);

  useEffect(() => { radioPlayer.setMasterVolume(master); }, [master]);

  useEffect(() => nowPlaying.subscribe(() => {
    if (nowPlaying.get() === "radio") { suspendedMusic.current = null; setPlayer(null); }
  }), []);
  const playMusic = (next: Player) => {
    suspendedMusic.current = null;
    nowPlaying.set("embed");
    setPlayer(next);
  };

  useEffect(() => {
    let mounted = true;
    void Promise.all([mixerStore.ready, settings.ready, localPreferencesReady]).then(() => {
      if (mounted) setReady(true);
    });
    return () => {
      mounted = false;
    };
  }, []);
  useEffect(() => () => engine.dispose(), [engine]);
  useEffect(() => {
    if (engaged) setMasterVolume(clampVolume(master));
  }, [engaged, master]);
  useEffect(() => {
    if (!engaged) return;
    void engine
      .sync(data.layers, playing, (id) => {
        setStatus(
          `${SOUNDS.find((s) => s.id === id)?.name ?? "Sound"} could not play. Select it again to retry.`,
        );
        mixerStore.set((s) => ({
          ...s,
          layers: s.layers.filter((l) => l.id !== id),
        }));
      })
      .catch(() => {
        setPlaying(false);
        setStatus("Audio could not start. Try Play mix again.");
      });
  }, [engine, engaged, data.layers, playing]);

  const play = () => {
    try {
      getCtx();
      setMasterVolume(clampVolume(master));
      setEngaged(true);
      setPlaying(true);
      setStatus("");
    } catch {
      setStatus("Web Audio is unavailable in this browser.");
    }
  };
  const toggle = (id: string) => {
    const has = data.layers.some((l) => l.id === id);
    mixerStore.set((s) => ({
      ...s,
      layers: has
        ? s.layers.filter((l) => l.id !== id)
        : [...s.layers, { id, volume: 0.5 }],
    }));
    if (!has) play();
  };
  const apply = (layers: MixLayer[]) => {
    mixerStore.set((s) => ({ ...s, layers: layers.map((l) => ({ ...l })) }));
    play();
  };
  const volume = (id: string, value: number) =>
    mixerStore.set((s) => ({
      ...s,
      layers: s.layers.map((l) => (l.id === id ? { ...l, volume: value } : l)),
    }));

  const mixLabel = data.layers.map((l) => SOUNDS.find((s) => s.id === l.id)?.name).filter(Boolean).slice(0, 2).join(" + ")
    + (data.layers.length > 2 ? ` +${data.layers.length - 2}` : "");
  const music = player ?? suspendedMusic.current;
  const firstSound = SOUNDS.find((s) => s.id === data.layers[0]?.id);
  useFloatingAudio({
    kind: music ? "music" : "mix",
    detail: music ? `${music.provider}${music.live ? " · live station" : ""}` : data.layers.length ? `${data.layers.length} ${data.layers.length === 1 ? "layer" : "layers"} · ambient mix` : "",
    hue: music ? music.hue ?? PROVIDER_HUE[music.provider] : 196,
    glyph: music ? music.glyph ?? "music" : firstSound?.glyph ?? "waves",
    label: music?.name || mixLabel,
    playing: (playing && data.layers.length > 0) || player !== null,
    available: (engaged && data.layers.length > 0) || player !== null || suspendedMusic.current !== null,
    toggle: () => {
      if (playing || player) {
        resumeAmbient.current = playing;
        setPlaying(false);
        if (player) {
          suspendedMusic.current = player;
          setPlayer(null); // provider embeds have no shared pause API; release their audio
          if (nowPlaying.get() === "embed") nowPlaying.set(null);
        }
      } else {
        const previous = suspendedMusic.current;
        if (previous) playMusic(previous);
        if (data.layers.length && (resumeAmbient.current || !previous)) play();
      }
    },
  });

  return (
    <aside
      className={`panel sounds-panel${tab === "Sounds" && view === "Quick picks" ? " is-quick" : " wide"}`}
      hidden={!open}
      aria-label="Sounds and music"
      onKeyDown={(event) => {
        // Let Space activate focused buttons without also starting the dashboard timer.
        if (
          event.code === "Space" &&
          (event.target as HTMLElement).closest("button")
        )
          event.stopPropagation();
      }}
    >
      <div className="panel-head">
        <span className="badge">
          <Icon.music />
        </span>
        <h2>Sounds & music</h2>
        <button
          className="iconbtn sounds-close"
          onClick={onClose}
          aria-label="Close sounds · Escape"
        >
          <Icon.close />
        </button>
      </div>
      <div className="panel-body">
        <nav
          className="ptabs sounds-tabs"
          aria-label="Sounds and music sections"
        >
          {(["Sounds", "My Music", "Stations", "Radio"] as Tab[]).map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        {!(tab === "Radio") && <NowPlayingBar onOpen={(kind) => setTab(kind === "radio" ? "Radio" : kind === "mix" ? "Sounds" : player?.live ? "Stations" : "My Music")} />}
        {tab === "Sounds" && (
          <p className="muted small sounds-guide">
            Tap a mix or a sound to start.{view === "Quick picks" ? "" : " Tiles with a headphone mark need headphones."}{" "}
            <a href="/research.html" target="_blank" rel="noopener">Why these sounds</a>
          </p>
        )}
        {!ready ? (
          <p role="status">Loading your mixes…</p>
        ) : (
          <>
            {tab === "Sounds" && (
              <MixerControls
                view={view}
                onView={setView}
                layers={data.layers}
                playing={playing && !!data.layers.length}
                onPlay={play}
                onPause={() => setPlaying(false)}
                onToggle={toggle}
                onVolume={volume}
                onApply={apply}
                onStatus={setStatus}
              />
            )}
            {tab === "My Music" && (
              <MyMusic
                player={player}
                onPlay={playMusic}
                onStatus={setStatus}
              />
            )}
            {tab === "Stations" && (
              <>
                <p className="muted small">
                  Choose a live station. Only one music player runs at a time.
                </p>
                <div className="sounds-stations">
                  {STATIONS.map((s) => {
                    const on = player?.url === stationEmbed(s);
                    return (
                      <button
                        className={`sounds-station has-hue${on ? " on-air" : ""}`}
                        style={hueStyle(s.hue)}
                        key={s.id}
                        aria-pressed={on}
                        onClick={() => {
                          playMusic({ provider: "YouTube", name: s.name, url: stationEmbed(s), glyph: s.glyph, hue: s.hue, live: true });
                          setStatus("");
                        }}
                      >
                        <span className="sounds-station-top">
                          <span className="tone-tile" aria-hidden="true"><Glyph name={s.glyph} size={22} /></span>
                          {on ? <AudioBars className="sounds-station-bars" count={5} kind="music" playing /> : <span className="sounds-station-live small">Live</span>}
                        </span>
                        <b>{s.name}</b>
                        <span className="muted small">{s.description}</span>
                        <span className="small sounds-station-cta">{on ? "Playing below" : "Play station"}</span>
                      </button>
                    );
                  })}
                </div>
                <h3 className="sounds-subhead">Focus noise presets</h3>
                <div className="sounds-wrap">
                  {FOCUS_PRESETS.map((p) => (
                    <button
                      className="btn small"
                      key={p.name}
                      onClick={() => {
                        apply(p.layers);
                        setTab("Sounds");
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        <RadioTab hidden={tab !== "Radio"} />
        {/* Keep this exact iframe mounted across panel visibility and tab changes. */}
        <div className="sounds-player" hidden={!player}>
          <div className="sounds-wrap">
            <b>{player?.name}</b>
            <button className="btn small" onClick={() => {
              suspendedMusic.current = null;
              setPlayer(null);
              if (nowPlaying.get() === "embed") nowPlaying.set(null);
            }}>
              <Icon.stop />
              Stop music
            </button>
          </div>
          {player && (
            <iframe
              key={player.url}
              src={player.url}
              title={`${player.name} player`}
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          )}
          <p className="muted small">
            Music needs an internet connection and may require a provider login.
            {typeof window !== "undefined" && window.desktop ? "YouTube playback follows the Mac app’s allowlist." : "YouTube links only play if allowed by your browser policy."} Mixer
            volume controls ambient sounds; use the player's volume for music.
          </p>
        </div>
        <p className="sounds-status small" role="status">
          {status}
        </p>
      </div>
    </aside>
  );
}

/** The Sounds tab opens on a short list, so the choice is a glance. Every sound stays one chip away. */
type SoundView = "Quick picks" | (typeof CATEGORIES)[number];
const SOUND_VIEWS: readonly SoundView[] = ["Quick picks", ...CATEGORIES.filter((c) => c !== "All"), "All"];
const QUICK_SOUNDS = ["rain", "brown", "cafe", "ocean", "fireplace", "white"];

interface MixerProps {
  view: SoundView;
  onView: (view: SoundView) => void;
  layers: MixLayer[];
  playing: boolean;
  onPlay: () => void;
  onPause: () => void;
  onToggle: (id: string) => void;
  onVolume: (id: string, value: number) => void;
  onApply: (layers: MixLayer[]) => void;
  onStatus: (message: string) => void;
}
function MixerControls({
  view: category,
  onView: setCategory,
  layers,
  playing,
  onPlay,
  onPause,
  onToggle,
  onVolume,
  onApply,
  onStatus,
}: MixerProps) {
  const { mixes } = useStore(mixerStore);
  const master = useStore(settings, (s) => s.sounds.master);
  const muted = useStore(localPreferences, s => s.muted);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const tile = (s: SoundDefinition) => {
      const layer = layers.find((l) => l.id === s.id);
      return (
        <div className={`sound-tile${layer ? " active" : ""}`} key={s.id}>
          <button
            className="sound-toggle"
            aria-pressed={!!layer}
            onClick={() => onToggle(s.id)}
          >
            <span className="sound-emoji">
              <Glyph name={s.glyph} size={26} />
            </span>
            <b>{s.name}</b>
            {s.beat ? <span className="sound-note" title="Binaural: use headphones"><Glyph name="headphones" size={13} /><span className="sr-only">Headphones</span></span> : null}
          </button>
          {layer && (
            <label className="sound-volume small">
              Volume <output>{Math.round(layer.volume * 100)}%</output>
              <input
                className="range"
                type="range"
                min="0"
                max="1"
                step="0.01"
                aria-label={`${s.name} volume`}
                style={{ ["--v" as string]: `${layer.volume * 100}%` }}
                value={layer.volume}
                onChange={(e) => onVolume(s.id, Number(e.target.value))}
              />
            </label>
          )}
        </div>
      );
  };
  return (
    <>
      <div className="sounds-toolbar">
        {layers.length ? <button className="btn primary" onClick={playing ? onPause : onPlay}>
          {playing ? <Icon.pause /> : <Icon.play />}
          {playing ? "Pause all" : "Play mix"}
        </button> : null}
        {layers.length > 0 && (
          <span className="muted small">
            {layers.length} {layers.length === 1 ? "layer" : "layers"} {playing ? "playing" : "paused"}
          </span>
        )}
        <label className="sounds-master small">
          Volume {muted && <span role="status">Muted</span>} <output>{Math.round(clampVolume(master) * 100)}%</output>
          <input
            className="range"
            type="range"
            min="0"
            max="1"
            step="0.01"
            aria-label="Master volume"
            style={{ ["--v" as string]: `${clampVolume(master) * 100}%` }}
            value={clampVolume(master)}
            onChange={(e) => {
              settingsUpdate("sounds", { master: Number(e.target.value) });
              localPreferencesUpdate({ muted: false });
            }}
          />
        </label>
        <button className="iconbtn sounds-mute" aria-pressed={muted} aria-label={muted ? "Unmute audio" : "Mute audio"} title={muted ? "Unmute audio" : "Mute audio"} onClick={() => localPreferencesUpdate({ muted: !muted })}>
          {muted ? <Icon.muted /> : <Icon.volume />}
        </button>
      </div>
      {(layers.length > 0 || mixes.length > 0) && <div className="sounds-wrap sounds-mixes">
        {layers.length > 0 && <button
          className="btn small"
          onClick={() => setSaving(!saving)}
        >
          Save mix
        </button>}
        {mixes.length > 0 && <label className="sounds-mix-select small">
          <span className="sr-only">Saved mixes</span>
          <select
            className="input"
            value={selected}
            onChange={(e) => {
              const id = e.target.value;
              setSelected(id);
              const mix = mixes.find((m) => m.id === id);
              if (mix) {
                onApply(mix.layers);
                onStatus(`Loaded ${mix.name}.`);
              }
            }}
          >
            <option value="">Saved mixes…</option>
            {mixes.map((m) => (
              <option value={m.id} key={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>}
        {selected && (
          <>
            <button
              className="btn small"
              onClick={() => {
                const mix = mixes.find((m) => m.id === selected);
                if (mix) onApply(mix.layers);
              }}
            >
              Reload mix
            </button>
            <button
              className="iconbtn"
              aria-label="Delete selected mix"
              onClick={() => {
                const undo = removeSaved("mixes", selected);
                setSelected("");
                showDeleteUndo("Mix deleted.", undo);
              }}
            >
              <Icon.trash />
            </button>
          </>
        )}
      </div>}
      {saving && (
        <form
          className="sounds-wrap sounds-save"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || !layers.length) return;
            const id = uid();
            mixerStore.set((s) => ({
              ...s,
              mixes: [
                ...s.mixes,
                {
                  version: 1,
                  id,
                  name: name.trim().slice(0, 60),
                  layers: layers.map((l) => ({ ...l })),
                },
              ],
            }));
            setSelected(id);
            setSaving(false);
            setName("");
            onStatus("Mix saved on this device.");
          }}
        >
          <label>
            Mix name
            <input
              className="input"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder="Rainy afternoon"
              required
            />
          </label>
          <button
            className="btn small"
            disabled={!name.trim() || !layers.length}
          >
            Save
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => setSaving(false)}
          >
            Cancel
          </button>
        </form>
      )}
      <div
        className="sounds-categories"
        role="group"
        aria-label="Sound category"
      >
        {SOUND_VIEWS.map((c) => (
          <button
            key={c}
            className="btn small"
            aria-pressed={c === category}
            onClick={() => setCategory(c)}
          >
            {c}
          </button>
        ))}
      </div>
      <div className="sounds-groups">
        {(category === "Quick picks" || category === "All") && (
          <section className="sounds-group sounds-group-mixes" aria-labelledby="sounds-group-mixes">
            <h3 id="sounds-group-mixes">Ready mixes</h3>
            <div className="sounds-grid">
              {FOCUS_PRESETS.map((p) => (
                <div className="sound-tile sound-mix" key={p.name}>
                  <button className="sound-toggle" onClick={() => onApply(p.layers)}>
                    <span className="sound-emoji"><Icon.play /></span>
                    <span className="sound-mix-text">
                      <b>{p.name}</b>
                      <span className="small">{p.layers.map((l) => SOUNDS.find((s) => s.id === l.id)?.name.replace(/ noise$/, "").replace("Night crickets", "Crickets")).filter(Boolean).join(" + ")}</span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
        {category === "Quick picks" ? (
          <section className="sounds-group" aria-labelledby="sounds-group-quick">
            <h3 id="sounds-group-quick">Single sounds</h3>
            {/* Anything already in the mix stays in reach here, so its volume is never hidden behind a kind. */}
            <div className="sounds-grid">
              {SOUNDS.filter((s) => QUICK_SOUNDS.includes(s.id) || layers.some((l) => l.id === s.id)).map(tile)}
            </div>
          </section>
        ) : CATEGORIES.filter((c) => c !== "All" && (category === "All" || c === category)).map((c) => (
          <section className="sounds-group" key={c} aria-labelledby={`sounds-group-${c}`}>
            <h3 id={`sounds-group-${c}`}>{c}</h3>
            <div className="sounds-grid">{SOUNDS.filter((s) => s.category === c).map(tile)}</div>
          </section>
        ))}
      </div>
    </>
  );
}

function MyMusic({
  player,
  onPlay,
  onStatus,
}: {
  player: Player | null;
  onPlay: (p: Player) => void;
  onStatus: (message: string) => void;
}) {
  const { favourites } = useStore(mixerStore);
  const [input, setInput] = useState("");
  const [name, setName] = useState("");
  const [emoji, setEmoji] = useState<GlyphName>("music");
  const parsed = toEmbedUrl(input);
  const duplicate = player && favourites.some((f) => f.url === (player.sourceUrl ?? player.url));
  return (
    <>
      <p className="muted small">
        Paste a Spotify track, album or playlist, Apple Music, Amazon Music,
        YouTube, or SoundCloud track or playlist link.
      </p>
      <form
        className="sounds-wrap sounds-url"
        onSubmit={(e) => {
          e.preventDefault();
          if (!parsed) {
            onStatus(
              "Use a full HTTPS music link from one of the supported providers.",
            );
            return;
          }
          onPlay({ ...parsed, name: name.trim() || parsed.provider });
          onStatus("");
        }}
      >
        <label>
          Music URL
          <input
            className="input"
            type="url"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="https://open.spotify.com/playlist/…"
            required
            aria-describedby="sounds-url-help"
          />
        </label>
        <button className="btn primary">Load player</button>
      </form>
      <p id="sounds-url-help" className="muted small">
        {input && !parsed
          ? "This link is not supported. Use the full provider URL, rather than a shortened share link."
          : "The provider connects only after you load its player. SoundCloud links must start with https://soundcloud.com/ and have no query parameters."}
      </p>
      <div className="sounds-wrap sounds-favourite-form">
        <label>
          Name
          <input
            className="input"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            placeholder="My focus playlist"
          />
        </label>
        <div className="fav-icons" role="group" aria-label="Icon">
          {(["music", "coffee", "moon", "leaf", "keyboard-music", "radio", "sparkles"] as GlyphName[]).map((v) => (
            <button key={v} type="button" className="iconbtn small" aria-pressed={emoji === v} aria-label={v.replace("-", " ")} onClick={() => setEmoji(v)}>
              <Glyph name={v} size={18} />
            </button>
          ))}
        </div>
        <button
          className="btn small"
          disabled={!player || !!duplicate || favourites.length >= 5}
          onClick={() => {
            if (!player) return;
            mixerStore.set((s) =>
              s.favourites.length >= 5 ||
              s.favourites.some((f) => f.url === (player.sourceUrl ?? player.url))
                ? s
                : {
                    ...s,
                    favourites: [
                      ...s.favourites,
                      {
                        id: uid(),
                        name: name.trim() || player.name,
                        emoji,
                        url: player.sourceUrl ?? player.url,
                      },
                    ],
                  },
            );
            onStatus("Favourite saved on this device.");
          }}
        >
          Save to favourites
        </button>
      </div>
      <h3 className="sounds-subhead">
        Favourites <span className="muted small">{favourites.length}/5</span>
      </h3>
      {!favourites.length && (
        <p className="muted small">
          Load a player, then save it here for next time.
        </p>
      )}
      {favourites.length >= 5 && (
        <p className="muted small">
          Five favourites saved. Remove one to make room.
        </p>
      )}
      <div className="sounds-favourites">
        {favourites.map((f) => (
          <div className="sounds-wrap" key={f.id}>
            <button
              className="btn"
              aria-pressed={(player?.sourceUrl ?? player?.url) === f.url}
              onClick={() => {
                const embed = toEmbedUrl(f.url);
                if (embed) {
                  onPlay({ ...embed, name: f.name, glyph: glyphFor(f.emoji) ?? "music" });
                  setInput(f.url);
                  setName(f.name);
                  setEmoji(glyphFor(f.emoji) ?? "music");
                  onStatus("");
                }
              }}
            >
              <Glyph name={glyphFor(f.emoji) ?? "music"} size={18} />
              {f.name}
            </button>
            <button
              className="iconbtn"
              aria-label={`Remove ${f.name} favourite`}
              onClick={() =>
                showDeleteUndo("Favourite removed.", removeSaved("favourites", f.id))
              }
            >
              <Icon.trash />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}
