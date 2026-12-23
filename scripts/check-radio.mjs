// Candidate probe for new internet radio stations (replaced by the catalogue check before merge).
const ORIGIN = "https://kitestring.app";
const streams = `
https://stream.nightride.fm/nightride.mp3
https://stream.nightride.fm/datawave.mp3
https://stream.nightride.fm/ebsm.mp3
https://stream.nightride.fm/horrorsynth.mp3
https://stream.nightride.fm/rekt.mp3
https://stream.nightride.fm/rektory.mp3
https://stream.radioparadise.com/aac-320
https://stream.radioparadise.com/mellow-320
https://stream.radioparadise.com/rock-320
https://stream.radioparadise.com/global-320
https://stream.radioparadise.com/world-etc-320
https://stream.radioparadise.com/serenity
https://stream.radioparadise.com/beyond-320
https://media01.gamingnow.net:8010/erweb.mp3
https://radio.plaza.one/mp3
https://radio.plaza.one/ogg
https://coderadio-admin-v2.freecodecamp.org/listen/coderadio/radio.mp3
https://radio.moss.garden/listen/moss_garden/radio.mp3
https://stream.srg-ssr.ch/m/rsc_de/mp3_128
https://stream.srg-ssr.ch/m/rsj/mp3_128
https://stream.srg-ssr.ch/m/rsp/mp3_128
https://icecast.radiofrance.fr/fip-midfi.mp3
https://icecast.radiofrance.fr/fipjazz-midfi.mp3
https://icecast.radiofrance.fr/fipgroove-midfi.mp3
https://icecast.radiofrance.fr/fipelectro-midfi.mp3
https://icecast.radiofrance.fr/fipworld-midfi.mp3
https://icecast.radiofrance.fr/francemusique-midfi.mp3
https://stream.laut.fm/lofi
https://stream.laut.fm/chillhop
https://stream.laut.fm/klassik
https://stream.laut.fm/jazz
https://radio.stereoscenic.com/asp-h
https://radio.stereoscenic.com/asp-s
https://radio.stereoscenic.com/ama-h
https://streams.fluxfm.de/Chillhop/mp3-128/
https://kexp-mp3-128.streamguys1.com/kexp128.mp3
https://kexp.streamguys1.com/kexp160.aac
https://uk2.streamingpulse.com/ssl/vcr1
https://streams.echoesofbluemars.org:8000/bluemars
https://phoebe.streamerr.co:4140/ambient.mp3
https://boxradio-edge-00.streamafrica.net/lofi
https://relay.rainwave.cc/all.mp3
https://allrelays.rainwave.cc/chiptune.mp3
https://wfmt.streamguys1.com/main-mp3
https://streams.greenhost.nl:8006/jazz
https://streams.greenhost.nl:8006/live
https://live.hunter.fm/lofi_high
`.trim().split("\n");
const meta = `
https://nightride.fm/meta
https://api.radioparadise.com/api/now_playing?chan=0
https://api.radioparadise.com/api/now_playing?chan=1
https://api.radioparadise.com/api/now_playing?chan=2
https://api.radioparadise.com/api/now_playing?chan=3
https://api.radioparadise.com/api/now_playing?chan=42
https://api.radioparadise.com/api/list_chan
https://media01.gamingnow.net:8010/status-json.xsl
https://api.plaza.one/status
https://coderadio-admin-v2.freecodecamp.org/api/nowplaying_static/coderadio.json
https://coderadio-admin-v2.freecodecamp.org/api/nowplaying/coderadio
https://radio.moss.garden/api/nowplaying/moss_garden
https://radio.moss.garden/api/nowplaying
https://api.laut.fm/station/lofi/current_song
https://api.laut.fm/station/lofi
https://api.laut.fm/station/chillhop/current_song
https://api.laut.fm/station/klassik/current_song
https://api.laut.fm/station/jazz/current_song
https://radio.stereoscenic.com/status-json.xsl
https://api.kexp.org/v2/plays/?limit=1
https://api.radiofrance.fr/livemeta/pull/7
https://www.radiofrance.fr/fip/api/live
https://rainwave.cc/api4/info_all
https://streams.fluxfm.de/status-json.xsl
`.trim().split("\n");

async function probe(url, bodyChars) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(url, { headers: { Origin: ORIGIN, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140 Safari/537.36" }, signal: ctl.signal, redirect: "follow" });
    const h = (n) => r.headers.get(n) ?? "-";
    let body = "", bytes = 0;
    if (r.body) {
      const reader = r.body.getReader(); const dec = new TextDecoder();
      while (bodyChars ? body.length < bodyChars : bytes < 30000) { const { value, done } = await reader.read(); if (done) break; bytes += value.length; if (bodyChars) body += dec.decode(value, { stream: true }); }
      body = body.slice(0, bodyChars).replace(/\s+/g, " ");
    }
    ctl.abort();
    return `${r.status} type=${h("content-type")} acao=${h("access-control-allow-origin")} br=${h("icy-br")} final=${r.url === url ? "same" : r.url}${bodyChars ? ` BODY ${body}` : ` bytes=${bytes}`}`;
  } catch (e) { return `ERR ${e?.cause?.code ?? e?.name ?? e}`; }
  finally { clearTimeout(timer); }
}
const esc = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const out = [];
const run = async (list, chars) => { out.push(...await Promise.all(list.map(async (u) => `${u} => ${await probe(u, chars)}`))); };
await run(streams, 0);
await run(meta, 1200);
console.log(out.join("\n"));
for (let i = 0; i < out.length; i += 8) console.log(`::notice title=radio-probe-${String(i / 8).padStart(2, "0")}::${esc(out.slice(i, i + 8).join("\n"))}`);
