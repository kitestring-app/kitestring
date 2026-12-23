export type RadioGenre = "Synth" | "Chill" | "Ambient" | "Eclectic" | "Games";
export const RADIO_GENRES: readonly RadioGenre[] = ["Synth", "Chill", "Ambient", "Eclectic", "Games"];
export type RadioMetadataKind = "nightride" | "icecast" | "paradise" | "plaza" | "azuracast";

export interface RadioStation {
  id: string;
  name: string;
  description: string;
  stream: string;
  site: string;
  cors: boolean;
  metadata?: { kind: RadioMetadataKind; url: string };
  /** Who runs it, shown under the name and used by search. */
  network: string;
  genre: RadioGenre;
  /** Identity colour (0-359) for the station tile, the visualiser and the island. */
  hue: number;
  /** Line icon from the app's own set; no third-party logos are bundled. */
  glyph: "radio" | "moon" | "zap" | "orbit" | "disc-3" | "globe" | "leaf" | "rocket" | "audio-waveform" | "flame" | "keyboard-music" | "sparkles" | "sunrise" | "activity";
  /** Stream format as the operator publishes it. */
  quality: string;
  /** Exact hosts this station may load cover art from. Anything else is dropped. */
  artHosts?: readonly string[];
}

/** One song as the station reports it. Only what the station publishes; nothing is guessed. */
export interface RadioTrack { artist: string; title: string; album?: string; art?: string; listeners?: number }

// Every stream and now-playing address here was fetched on 2026-12-23 with a browser Origin: 200, audio/*,
// CORS headers present, served from the listed HTTPS host with no redirect. `node scripts/check-radio.mjs` repeats
// that check (the "Radio streams" workflow runs it whenever this file changes).
// Sources: https://nightride.fm, https://radioparadise.com/listen/stream-links,
// https://gamingnow.net/radio/ (player's streamurl + icecastmountpoint), https://plaza.one (public status API),
// https://coderadio.freecodecamp.org (freeCodeCamp publishes the stream for other players).
// Left out on purpose: SomaFM (asks not to be linked and closed its API to third parties), Radio Swiss
// Classic/Jazz (the HTTPS address redirects to plain HTTP, which a secure page cannot play), Rainwave (no CORS).
const nightride = (id: string, name: string, description: string, hue: number, glyph: RadioStation["glyph"], genre: RadioGenre = "Synth"): RadioStation => ({
  id, name, description, network: "Nightride FM", genre, hue, glyph, quality: "MP3 320k",
  stream: `https://stream.nightride.fm/${id}.mp3`,
  site: `https://nightride.fm/?station=${id}`,
  cors: true,
  metadata: { kind: "nightride", url: "https://nightride.fm/meta" },
});
const PARADISE_API_CORS: boolean = false;
const paradise = (id: string, chan: number, mount: string, slug: string, name: string, description: string, hue: number, glyph: RadioStation["glyph"], genre: RadioGenre = "Eclectic"): RadioStation => ({
  id, name: `Radio Paradise · ${name}`, description, network: "Radio Paradise", genre, hue, glyph, quality: "AAC 320k",
  stream: `https://stream.radioparadise.com/${mount}`,
  site: `https://radioparadise.com/listen/channels/${slug}`, cors: true,
  // Radio Paradise's now_playing?chan=N API answers but sends no Access-Control-Allow-Origin (rechecked
  // 2026-12-23), so a browser may not read it. Do not issue blocked requests or proxy it: the card says the
  // station does not publish song names here, which is the honest state.
  ...PARADISE_API_CORS ? { metadata: { kind: "paradise" as const, url: `https://api.radioparadise.com/api/now_playing?chan=${chan}` }, artHosts: ["img.radioparadise.com"] } : {},
});

export const RADIO_STATIONS: readonly RadioStation[] = [
  nightride("nightride", "Nightride", "Synthwave", 312, "moon"),
  nightride("chillsynth", "Chillsynth", "Chill synth", 266, "sparkles", "Chill"),
  nightride("datawave", "Datawave", "Glitchy synthwave", 188, "activity"),
  nightride("spacesynth", "Spacesynth", "Space disco", 222, "orbit"),
  nightride("darksynth", "Darksynth", "Dark synth", 352, "zap"),
  nightride("horrorsynth", "Horrorsynth", "Horror synth", 8, "flame"),
  nightride("ebsm", "EBSM", "Electronic body & synth", 148, "audio-waveform"),
  paradise("paradise-main", 0, "aac-320", "main-mix", "Main Mix", "Eclectic rock, electronic & world", 28, "disc-3"),
  paradise("paradise-mellow", 1, "mellow-320", "mellow-mix", "Mellow Mix", "A softer, slower mix", 172, "leaf", "Chill"),
  paradise("paradise-rock", 2, "rock-320", "rock-mix", "Rock Mix", "Guitars, turned up", 4, "flame"),
  paradise("paradise-global", 3, "global-320", "global-mix", "Global Mix", "Music from everywhere", 42, "globe"),
  { ...paradise("paradise-serenity", 42, "serenity", "serenity", "Serenity", "Ambient, slow and wordless", 232, "sunrise", "Ambient"), quality: "AAC 64k", site: "https://radioparadise.com/" },
  {
    id: "plaza", name: "Nightwave Plaza", description: "Vaporwave & future funk", network: "plaza.one", genre: "Chill", hue: 322, glyph: "sunrise", quality: "MP3 128k",
    stream: "https://radio.plaza.one/mp3", site: "https://plaza.one/", cors: true,
    metadata: { kind: "plaza", url: "https://api.plaza.one/status" }, artHosts: ["media.plaza.one"],
  },
  {
    id: "coderadio", name: "Code Radio", description: "Beats to code to", network: "freeCodeCamp", genre: "Chill", hue: 128, glyph: "keyboard-music", quality: "MP3 128k",
    stream: "https://coderadio-admin-v2.freecodecamp.org/listen/coderadio/radio.mp3", site: "https://coderadio.freecodecamp.org/", cors: true,
    metadata: { kind: "azuracast", url: "https://coderadio-admin-v2.freecodecamp.org/api/nowplaying_static/coderadio.json" }, artHosts: ["coderadio-admin-v2.freecodecamp.org"],
  },
  {
    id: "eve", name: "EVE Radio", description: "Music for gamers", network: "GamingNow", genre: "Games", hue: 204, glyph: "rocket", quality: "MP3",
    stream: "https://media01.gamingnow.net:8010/erweb.mp3",
    site: "https://gamingnow.net/eve-radio/", cors: true,
    metadata: { kind: "icecast", url: "https://media01.gamingnow.net:8010/status-json.xsl" },
  },
];

export function selectRadioStations(query: string, pinned: readonly string[], genre: RadioGenre | "All" = "All"): RadioStation[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return RADIO_STATIONS.filter((s) => {
    if (genre !== "All" && s.genre !== genre) return false;
    const text = `${s.name} ${s.description} ${s.network} ${s.genre}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)));
}

export interface RadioPreferences { pinned: string[]; lastStation: string; volume: number }
export const INITIAL_RADIO: RadioPreferences = { pinned: [], lastStation: "nightride", volume: 0.5 };

export function radioVolume(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5;
}

export function restoreRadio(value: unknown): RadioPreferences {
  const saved = record(value);
  const valid = (id: unknown): id is string => typeof id === "string" && RADIO_STATIONS.some((s) => s.id === id);
  return {
    pinned: Array.isArray(saved?.pinned) ? [...new Set(saved.pinned.filter(valid))] : [],
    lastStation: valid(saved?.lastStation) ? saved.lastStation : INITIAL_RADIO.lastStation,
    volume: radioVolume(saved?.volume),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function parse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { return null; }
}
function text(value: unknown): string { return typeof value === "string" ? value.trim().slice(0, 300) : ""; }
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}
/** Cover art is shown only from the station's own named hosts, over HTTPS, with no credentials or odd ports. */
export function safeArt(value: unknown, station: Pick<RadioStation, "artHosts">): string | undefined {
  if (typeof value !== "string" || value.length > 400 || !station.artHosts?.length) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port && station.artHosts.includes(url.hostname) ? url.href : undefined;
  } catch { return undefined; }
}
function song(value: unknown): RadioTrack | null {
  const row = record(value);
  const artist = text(row?.artist), title = text(row?.title), album = text(row?.album);
  return artist && title ? { artist, title, ...album ? { album } : {} } : null;
}
export function trackLabel(track: Pick<RadioTrack, "artist" | "title"> | null): string | null {
  return track ? (track.artist ? `${track.artist} — ${track.title}` : track.title) : null;
}

// EventSource supplies the JSON inside `data:`, one array containing station updates.
export function nightrideTrack(value: unknown, station: string): RadioTrack | null {
  const rows = parse(value);
  if (!Array.isArray(rows)) return null;
  return song(rows.find((row) => record(row)?.station === station));
}
export function parseNightride(value: unknown, station: string): string | null { return trackLabel(nightrideTrack(value, station)); }

export function paradiseTrack(value: unknown, station: Pick<RadioStation, "artHosts"> = {}): RadioTrack | null {
  const row = record(parse(value));
  const track = song(row);
  if (!track) return null;
  const art = safeArt(row?.cover, station);
  return { ...track, ...art ? { art } : {} };
}
export function parseParadise(value: unknown): string | null { return trackLabel(paradiseTrack(value)); }

/** Nightwave Plaza's status: `{ song: { artist, title, album, artwork_src }, listeners }`. */
export function plazaTrack(value: unknown, station: Pick<RadioStation, "artHosts"> = {}): RadioTrack | null {
  const row = record(parse(value));
  const track = song(row?.song);
  if (!track) return null;
  const art = safeArt(record(row?.song)?.artwork_src, station), listeners = count(row?.listeners);
  return { ...track, ...art ? { art } : {}, ...listeners !== undefined ? { listeners } : {} };
}

/** AzuraCast now-playing: `{ now_playing: { song: { artist, title, album, art } }, listeners: { current } }`. */
export function azuracastTrack(value: unknown, station: Pick<RadioStation, "artHosts"> = {}): RadioTrack | null {
  const row = record(parse(value));
  const now = record(record(row?.now_playing)?.song);
  const track = song(now);
  if (!track) return null;
  const art = safeArt(now?.art, station), listeners = count(record(row?.listeners)?.current);
  return { ...track, ...art ? { art } : {}, ...listeners !== undefined ? { listeners } : {} };
}

export function icecastTrack(value: unknown, stream: string): RadioTrack | null {
  const sources = record(record(parse(value))?.icestats)?.source;
  const rows = Array.isArray(sources) ? sources : [sources];
  const row = record(rows.find((v) => {
    const url = record(v)?.listenurl;
    try { return typeof url === "string" && new URL(url).pathname === new URL(stream).pathname; }
    catch { return false; }
  }));
  const title = text(row?.title);
  if (!title) return null;
  const cut = title.indexOf(" - ");
  const listeners = count(row?.listeners);
  return { artist: cut > 0 ? title.slice(0, cut) : "", title: cut > 0 ? title.slice(cut + 3) : title, ...listeners !== undefined ? { listeners } : {} };
}
export function parseIcecast(value: unknown, stream: string): string | null { return trackLabel(icecastTrack(value, stream)); }

/** Polled (non-SSE) metadata, by kind. */
export function polledTrack(station: RadioStation, value: unknown): RadioTrack | null {
  switch (station.metadata?.kind) {
    case "icecast": return icecastTrack(value, station.stream);
    case "paradise": return paradiseTrack(value, station);
    case "plaza": return plazaTrack(value, station);
    case "azuracast": return azuracastTrack(value, station);
    default: return null;
  }
}
