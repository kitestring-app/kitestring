/// <reference types="node" />
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { INITIAL_RADIO, RADIO_GENRES, RADIO_STATIONS, azuracastTrack, icecastTrack, parseIcecast, parseNightride, parseParadise, plazaTrack, polledTrack, radioVolume, restoreRadio, safeArt, selectRadioStations, trackLabel } from "./radio";
import { isGlyphName } from "../ui/Glyph";

describe("radio station catalogue", () => {
  it("contains distinct HTTPS stations on verified hosts, each with an identity", () => {
    expect(RADIO_STATIONS).toHaveLength(15);
    expect(new Set(RADIO_STATIONS.map((s) => s.id)).size).toBe(RADIO_STATIONS.length);
    expect(new Set(RADIO_STATIONS.map((s) => s.stream)).size).toBe(RADIO_STATIONS.length);
    for (const station of RADIO_STATIONS) {
      for (const url of [station.stream, station.site, station.metadata?.url].filter(Boolean)) {
        expect(new URL(url!).protocol).toBe("https:");
        expect(new URL(url!).username).toBe("");
        expect(new URL(url!).password).toBe("");
      }
      expect(["stream.nightride.fm", "stream.radioparadise.com", "media01.gamingnow.net:8010", "radio.plaza.one", "coderadio-admin-v2.freecodecamp.org"]).toContain(new URL(station.stream).host);
      expect(station.cors).toBe(true); // the visualiser reads the sound; a stream without CORS must be added knowingly
      expect(RADIO_GENRES).toContain(station.genre);
      expect(station.hue).toBeGreaterThanOrEqual(0);
      expect(station.hue).toBeLessThan(360);
      expect(isGlyphName(station.glyph)).toBe(true);
      expect(station.network).not.toBe("");
      expect(station.quality).toMatch(/^(MP3|AAC)/);
    }
    for (const genre of RADIO_GENRES) expect(RADIO_STATIONS.some((s) => s.genre === genre)).toBe(true);
    expect(RADIO_STATIONS.find((s) => s.id === "paradise-mellow")?.stream).toBe("https://stream.radioparadise.com/mellow-320");
    // Radio Paradise's song API sends no CORS headers: it must not be requested from a browser.
    expect(RADIO_STATIONS.filter((s) => s.network === "Radio Paradise").every((s) => !s.metadata)).toBe(true);
  });

  it("filters names, descriptions, networks and genres, ignoring case and whitespace", () => {
    expect(selectRadioStations("  CHILL  SYNTH ", []).map((s) => s.id)).toEqual(["chillsynth"]);
    expect(selectRadioStations("paradise", [])).toHaveLength(5);
    expect(selectRadioStations("gamers", ["nightride"]).map((s) => s.id)).toEqual(["eve"]);
    expect(selectRadioStations("no such station", [])).toEqual([]);
    expect(selectRadioStations("   ", [])).toHaveLength(RADIO_STATIONS.length);
    expect(selectRadioStations("freecodecamp", []).map((s) => s.id)).toEqual(["coderadio"]);
    expect(selectRadioStations("", [], "Ambient").map((s) => s.id)).toEqual(["paradise-serenity"]);
    expect(selectRadioStations("plaza", [], "Synth")).toEqual([]);
    expect(selectRadioStations("", ["plaza"], "Chill").map((s) => s.id)).toEqual(["plaza", "chillsynth", "paradise-mellow", "coderadio"]);
  });

  it("sorts pins first, preserving catalogue order within each group without mutating it", () => {
    const original = RADIO_STATIONS.map((s) => s.id);
    const sorted = selectRadioStations("", ["eve", "chillsynth", "missing", "eve"]);
    expect(sorted.map((s) => s.id)).toEqual(["chillsynth", "eve", ...original.filter((id) => id !== "chillsynth" && id !== "eve")]);
    expect(selectRadioStations("nightride fm", ["darksynth"]).map((s) => s.id)).toEqual(["darksynth", "nightride", "chillsynth", "datawave", "spacesynth", "horrorsynth", "ebsm"]);
    expect(RADIO_STATIONS.map((s) => s.id)).toEqual(original);
  });

  it("keeps both CSPs identical and permits every exact stream, metadata and cover-art origin", () => {
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
    const deployed = vercel.headers[0].headers.find((h: { key: string }) => h.key === "Content-Security-Policy").value as string;
    const staticHeader = readFileSync("public/_headers", "utf8").match(/Content-Security-Policy: (.+)/)![1];
    expect(deployed).toBe(staticHeader);
    const directives = new Map(deployed.split(";").map((d) => { const [name, ...hosts] = d.trim().split(/\s+/); return [name, hosts]; }));
    for (const station of RADIO_STATIONS) {
      expect(directives.get("media-src")).toContain(new URL(station.stream).origin);
      expect(directives.get("connect-src")).toContain(new URL(station.stream).origin);
      if (station.metadata) expect(directives.get("connect-src")).toContain(new URL(station.metadata.url).origin);
      for (const host of station.artHosts ?? []) expect(directives.get("img-src")).toContain(`https://${host}`);
    }
    // Nothing is allowed that no station uses.
    const used = new Set(RADIO_STATIONS.flatMap((s) => [new URL(s.stream).origin, ...s.metadata ? [new URL(s.metadata.url).origin] : []]));
    for (const host of directives.get("connect-src")!.filter((h) => h.startsWith("https://"))) expect(used).toContain(host);
    const art = new Set(RADIO_STATIONS.flatMap((s) => (s.artHosts ?? []).map((h) => `https://${h}`)));
    expect(directives.get("img-src")!.filter((h) => h.startsWith("https://") && h !== "https://images.unsplash.com").sort()).toEqual([...art].sort());
    expect(directives.get("connect-src")).not.toContain("*");
    expect(directives.get("media-src")).not.toContain("*");
    expect(directives.get("img-src")).not.toContain("*");
    expect(directives.get("frame-src")).toEqual(["https://www.youtube.com", "https://open.spotify.com", "https://embed.music.apple.com", "https://music.amazon.com", "https://w.soundcloud.com"]);
  });
});

describe("saved radio preferences", () => {
  it("restores only valid IDs and finite bounded volume", () => {
    expect(restoreRadio({ pinned: ["eve", "missing", null, "eve"], lastStation: "paradise-mellow", volume: 2 })).toEqual({ pinned: ["eve"], lastStation: "paradise-mellow", volume: 1 });
    expect(restoreRadio({ pinned: "eve", lastStation: "bad", volume: NaN })).toEqual(INITIAL_RADIO);
    for (const value of [null, [], "broken", { volume: "loud" }]) expect(restoreRadio(value)).toEqual(INITIAL_RADIO);
    expect(radioVolume(-1)).toBe(0);
    expect(radioVolume(Infinity)).toBe(0.5);
  });
});

describe("now-playing parsers", () => {
  it("selects the requested Nightride station from actual SSE data payloads", () => {
    const rows = [{ station: "chillsynth", artist: "Adieu Aru", title: "Igneses" }, { station: "nightride", artist: " GalactiCop ", title: " Undead Planet " }];
    expect(parseNightride(JSON.stringify(rows), "nightride")).toBe("GalactiCop — Undead Planet");
    expect(parseNightride(rows, "chillsynth")).toBe("Adieu Aru — Igneses");
    expect(parseNightride(rows, "darksynth")).toBeNull();
  });

  it("parses Radio Paradise without depending on album art or other fields", () => {
    expect(parseParadise({ artist: "Eurythmics", title: "Here Comes the Rain Again", album: "Storytellers" })).toBe("Eurythmics — Here Comes the Rain Again");
    expect(parseParadise('{"artist":"Artist","title":"Title"}')).toBe("Artist — Title");
  });

  it("selects EVE's exact mount, handling both Icecast source shapes", () => {
    const eve = { listenurl: "http://media01.gamingnow.net:8000/erweb.mp3", title: "Artist - Song - Live" };
    const stream = RADIO_STATIONS.find((s) => s.id === "eve")!.stream;
    expect(parseIcecast({ icestats: { source: [{ listenurl: "http://example.test/ssr.mp3", title: "Wrong" }, eve] } }, stream)).toBe("Artist — Song - Live");
    expect(parseIcecast(JSON.stringify({ icestats: { source: eve } }), stream)).toBe("Artist — Song - Live");
    expect(parseIcecast({ icestats: { source: { listenurl: "bad", title: "Wrong" } } }, stream)).toBeNull();
    expect(parseIcecast({}, stream)).toBeNull();
  });

  it("rejects malformed, partial, and non-string metadata", () => {
    for (const value of [null, 12, "invalid JSON", {}, [], { artist: "", title: "Title" }, { artist: "Artist", title: 42 }]) {
      expect(parseParadise(value)).toBeNull();
      expect(parseNightride(value, "nightride")).toBeNull();
    }
    expect(parseNightride([null, { station: "nightride", artist: "Artist" }], "nightride")).toBeNull();
  });

  it("reads Nightwave Plaza and AzuraCast songs with cover art and listeners, from the station's own host only", () => {
    const plaza = RADIO_STATIONS.find((s) => s.id === "plaza")!, code = RADIO_STATIONS.find((s) => s.id === "coderadio")!;
    const status = { song: { artist: "Ｆａｍｉｌｉａｒ", album: "ＦｌｏａｔｉｎｇＤｒｅａｍｓ", title: "ＳｏｍｅｔｈｉｎｇＷｒｏｎｇ", artwork_src: "https://media.plaza.one/covers/1813f464256688fe.jpg" }, listeners: 179 };
    expect(polledTrack(plaza, JSON.stringify(status))).toEqual({ artist: "Ｆａｍｉｌｉａｒ", title: "ＳｏｍｅｔｈｉｎｇＷｒｏｎｇ", album: "ＦｌｏａｔｉｎｇＤｒｅａｍｓ", art: "https://media.plaza.one/covers/1813f464256688fe.jpg", listeners: 179 });
    expect(plazaTrack({ song: { artist: "A", title: "T", artwork_src: "https://evil.example/x.jpg" }, listeners: -4 }, plaza)).toEqual({ artist: "A", title: "T" });
    expect(plazaTrack({ listeners: 3 }, plaza)).toBeNull();
    const now = { now_playing: { song: { artist: "Kupla", title: "Roots", album: "", art: "https://coderadio-admin-v2.freecodecamp.org/api/station/coderadio/art/abc" } }, listeners: { current: 42.4 } };
    expect(polledTrack(code, now)).toEqual({ artist: "Kupla", title: "Roots", art: "https://coderadio-admin-v2.freecodecamp.org/api/station/coderadio/art/abc", listeners: 42 });
    expect(azuracastTrack({ now_playing: { song: { artist: "", title: "x" } } }, code)).toBeNull();
    expect(polledTrack(RADIO_STATIONS[0], now)).toBeNull(); // SSE stations are never polled
  });

  it("accepts cover art only over HTTPS from a named host, with no credentials, port or oversize address", () => {
    const station = { artHosts: ["media.plaza.one"] };
    expect(safeArt("https://media.plaza.one/covers/a.jpg", station)).toBe("https://media.plaza.one/covers/a.jpg");
    for (const bad of ["http://media.plaza.one/a.jpg", "https://media.plaza.one.evil.example/a.jpg", "https://user:pw@media.plaza.one/a.jpg", "https://media.plaza.one:8443/a.jpg",
      "javascript:alert(1)", "data:image/png;base64,AAAA", `https://media.plaza.one/${"a".repeat(400)}`, "", 7, null]) expect(safeArt(bad, station)).toBeUndefined();
    expect(safeArt("https://media.plaza.one/covers/a.jpg", {})).toBeUndefined();
  });

  it("splits an Icecast title once, keeps listeners, and labels a song with or without an artist", () => {
    const stream = RADIO_STATIONS.find((s) => s.id === "eve")!.stream;
    expect(icecastTrack({ icestats: { source: { listenurl: "http://x.test/erweb.mp3", title: "Artist - Song - Live", listeners: 2 } } }, stream)).toEqual({ artist: "Artist", title: "Song - Live", listeners: 2 });
    expect(icecastTrack({ icestats: { source: { listenurl: "http://x.test/erweb.mp3", title: "Station ident" } } }, stream)).toEqual({ artist: "", title: "Station ident" });
    expect(trackLabel({ artist: "", title: "Station ident" })).toBe("Station ident");
    expect(trackLabel(null)).toBeNull();
  });
});
