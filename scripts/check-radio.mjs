#!/usr/bin/env node
// Live check of the internet radio catalogue (src/data/radio.ts), as a browser on an HTTPS page would see it.
// For every station: the stream answers 200 with audio, sends the CORS header its `cors` flag promises, and is
// served from the listed HTTPS host without redirecting elsewhere (the app's CSP names exact hosts, and a redirect
// to plain HTTP cannot play on a secure page). Its now-playing address, when it has one, must be readable too.
// Run: node scripts/check-radio.mjs   (needs open network; the "Radio streams" workflow runs it in CI)
import { RADIO_STATIONS } from "../src/data/radio.ts";

const ORIGIN = "https://kitestring.app";
const HEADERS = { Origin: ORIGIN, "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36" };
const allowed = (value) => value === "*" || value === ORIGIN;

async function fetchStart(url, wantBytes) {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 15_000);
  try {
    const response = await fetch(url, { headers: HEADERS, signal: control.signal, redirect: "follow" });
    let bytes = 0;
    const reader = response.body?.getReader();
    while (reader && bytes < wantBytes) { const { value, done } = await reader.read(); if (done) break; bytes += value.length; }
    control.abort();
    return { response, bytes };
  } finally { clearTimeout(timer); }
}

async function checkStation(station) {
  const problems = [];
  try {
    const { response, bytes } = await fetchStart(station.stream, 16_000);
    const type = response.headers.get("content-type") ?? "";
    if (response.status !== 200) problems.push(`stream answered ${response.status}`);
    if (!/^audio\/|^application\/ogg/.test(type)) problems.push(`stream type is "${type}"`);
    if (bytes < 8_000) problems.push(`stream sent only ${bytes} bytes`);
    if (new URL(response.url).origin !== new URL(station.stream).origin) problems.push(`stream redirects to ${new URL(response.url).origin}`);
    if (station.cors && !allowed(response.headers.get("access-control-allow-origin"))) problems.push("stream sends no CORS header but the catalogue says cors: true");
  } catch (error) { problems.push(`stream failed: ${error?.cause?.code ?? error?.name ?? error}`); }
  if (station.metadata) {
    try {
      const { response } = await fetchStart(station.metadata.url, 200);
      if (response.status !== 200) problems.push(`now-playing answered ${response.status}`);
      if (!allowed(response.headers.get("access-control-allow-origin"))) problems.push("now-playing sends no CORS header, so a browser cannot read it");
      if (new URL(response.url).origin !== new URL(station.metadata.url).origin) problems.push(`now-playing redirects to ${new URL(response.url).origin}`);
    } catch (error) { problems.push(`now-playing failed: ${error?.cause?.code ?? error?.name ?? error}`); }
  }
  return { station, problems };
}

// One retry for a station that fails: live streams blip, and a blip is not a broken catalogue.
const results = await Promise.all(RADIO_STATIONS.map(async (station) => {
  const first = await checkStation(station);
  return first.problems.length ? checkStation(station) : first;
}));
let failed = 0;
for (const { station, problems } of results) {
  if (problems.length) { failed++; console.log(`::error title=${station.name}::${problems.join("; ")}`); }
  console.log(`${problems.length ? "FAIL" : "ok  "} ${station.id.padEnd(18)} ${problems.join("; ") || station.stream}`);
}
console.log(`\n${results.length - failed} of ${results.length} stations play.`);
process.exit(failed ? 1 : 0);
