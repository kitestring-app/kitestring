// The person's own alarm sound. The file they pick is decoded once and kept as a short mono WAV, so the page
// and the Mac app play exactly the same bytes. It stays on this device: exports and sync carry only the choice
// "custom", and a device without the file plays Signature instead.
import { createStore } from "../lib/store";
import { ALERT_SAMPLE_RATE, toWav, type AlertKind, type AlertSound } from "./alertSynth";

export interface CustomAlert { name: string; seconds: number; wav: Uint8Array }

export const CUSTOM_ALERT_MAX_BYTES = 10 * 1024 * 1024;
/** Shorter than the 12 seconds that Stop sound stays on screen (boundaryAlert.ts). */
export const CUSTOM_ALERT_MAX_SECONDS = 10;
const WAV_HEADER = 44;
const MAX_WAV_BYTES = WAV_HEADER + CUSTOM_ALERT_MAX_SECONDS * ALERT_SAMPLE_RATE * 2;
const PEAK = 0.7; // the same level as Signature
const SILENCE = 0.004;

function sanitize(raw: unknown): CustomAlert | null {
  const v = raw as Partial<CustomAlert> | null | undefined;
  if (!v || typeof v !== "object" || !(v.wav instanceof Uint8Array)) return null;
  if (v.wav.length <= WAV_HEADER || v.wav.length > MAX_WAV_BYTES || v.wav.length % 2) return null;
  return {
    name: typeof v.name === "string" && v.name.trim() ? v.name.trim().slice(0, 80) : "Your sound",
    seconds: (v.wav.length - WAV_HEADER) / 2 / ALERT_SAMPLE_RATE,
    wav: v.wav,
  };
}

export const customAlert = createStore<CustomAlert | null>("customAlert", null, sanitize);

let decoded: { wav: Uint8Array; samples: Float32Array } | null = null;
/** The saved sound as samples, or null when this device has none (or it has not loaded yet). */
export function customAlertSamples(): Float32Array | null {
  const wav = customAlert.get()?.wav;
  if (!wav) return null;
  if (decoded?.wav !== wav) {
    const view = new DataView(wav.buffer, wav.byteOffset + WAV_HEADER, wav.byteLength - WAV_HEADER);
    const samples = new Float32Array(view.byteLength / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x7fff;
    decoded = { wav, samples };
  }
  return decoded.samples;
}

/** What will really play here: a synced or imported "custom" choice falls back when the file is not on this device. */
export const playableAlert = (sound: AlertSound): AlertSound => sound === "custom" && !customAlert.get() ? "signature" : sound;

/** How long speech waits for the alarm sound to finish. The localhost companion rings a bundled sound in place of your own. */
export function alertSpeechDelay(sound: AlertSound, kind: AlertKind, companionRings = false): number {
  const playing = playableAlert(sound);
  if (playing === "none") return 0;
  if (playing === "custom" && !companionRings) return Math.round(customAlert.get()!.seconds * 1000) + 400;
  return kind === "focus-done" ? 6500 : 5500;
}

/** Drop silence at the start, keep the first ten seconds with a soft end, and match the other alarms' level. */
export function shapeAlert(channels: Float32Array[], rate = ALERT_SAMPLE_RATE): Float32Array | null {
  const length = channels[0]?.length ?? 0;
  const level = (i: number) => channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length;
  let start = 0;
  while (start < length && Math.abs(level(start)) < SILENCE) start++;
  if (start === length) return null;
  const limit = Math.floor(CUSTOM_ALERT_MAX_SECONDS * rate);
  const cut = length - start > limit;
  const out = new Float32Array(Math.min(limit, length - start));
  let peak = 0;
  for (let i = 0; i < out.length; i++) { out[i] = level(start + i); peak = Math.max(peak, Math.abs(out[i])); }
  const fade = Math.min(out.length, Math.floor((cut ? 0.8 : 0.01) * rate));
  for (let i = 0; i < out.length; i++) out[i] *= PEAK / peak * Math.min(1, (out.length - i) / fade);
  return out;
}

export async function saveCustomAlert(file: File): Promise<CustomAlert> {
  if (file.size > CUSTOM_ALERT_MAX_BYTES) throw new Error("That file is over 10 MB. Pick a shorter sound.");
  let audio: AudioBuffer;
  try { audio = await new OfflineAudioContext(1, 1, ALERT_SAMPLE_RATE).decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error("That file could not be read as audio. Try an MP3, M4A or WAV file."); }
  const samples = shapeAlert(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)), audio.sampleRate);
  if (!samples) throw new Error("That file is silent. Pick another sound.");
  const saved = sanitize({ name: file.name.replace(/\.[^.]+$/, ""), wav: toWav(samples, ALERT_SAMPLE_RATE) })!;
  await customAlert.ready;
  customAlert.set(saved);
  return saved;
}

/** The Mac app rings with its own copy, because alarms sound there even when the window is closed. */
export async function connectCustomAlert() {
  const bridge = window.desktop;
  if (!bridge?.setCustomAlert || bridge.mini) return () => {};
  await customAlert.ready;
  let sent: Uint8Array | null | undefined;
  const push = () => {
    const wav = customAlert.get()?.wav ?? null;
    if (wav === sent) return;
    sent = wav;
    void bridge.setCustomAlert!(wav).catch(() => { sent = undefined; });
  };
  push();
  return customAlert.subscribe(push);
}
