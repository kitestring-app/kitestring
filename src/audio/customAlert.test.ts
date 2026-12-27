import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alertSpeechDelay, connectCustomAlert, customAlert, customAlertSamples, CUSTOM_ALERT_MAX_BYTES, playableAlert, saveCustomAlert, shapeAlert } from "./customAlert";
import { ALERT_SAMPLE_RATE, toWav } from "./alertSynth";

const tone = (seconds: number, level = 0.5) => Float32Array.from({ length: Math.round(seconds * ALERT_SAMPLE_RATE) }, (_, i) => level * Math.sin(i / 8 + 1));
const own = (seconds = 2) => ({ name: "Gong", seconds, wav: toWav(tone(seconds)) });

beforeEach(async () => { await customAlert.ready; customAlert.set(null); });
afterEach(() => { vi.unstubAllGlobals(); });

it("skips silence at the start, keeps ten seconds and ends softly at the same level as the other alarms", () => {
  const lead = new Float32Array(ALERT_SAMPLE_RATE);
  const long = new Float32Array([...lead, ...tone(12, 0.1)]);
  const shaped = shapeAlert([long])!;
  expect(shaped.length).toBe(10 * ALERT_SAMPLE_RATE);
  expect(Math.abs(shaped[0])).toBeGreaterThan(0);
  let peak = 0; for (const v of shaped) peak = Math.max(peak, Math.abs(v));
  expect(peak).toBeCloseTo(0.7, 2);
  expect(Math.abs(shaped.at(-1)!)).toBeLessThan(0.001);
  expect(shapeAlert([tone(1), tone(1)])!.length).toBe(ALERT_SAMPLE_RATE);
});

it("refuses silence", () => {
  expect(shapeAlert([new Float32Array(500)])).toBeNull();
  expect(shapeAlert([])).toBeNull();
});

it("plays the saved samples and falls back to Signature when the file is not on this device", () => {
  expect(playableAlert("custom")).toBe("signature");
  expect(alertSpeechDelay("custom", "break-over")).toBe(5500);
  expect(customAlertSamples()).toBeNull();
  customAlert.set(own());
  expect(playableAlert("custom")).toBe("custom");
  expect(alertSpeechDelay("custom", "focus-done")).toBe(2400);
  expect(alertSpeechDelay("custom", "focus-done", true)).toBe(6500); // The companion rings Signature.
  const samples = customAlertSamples()!;
  expect(samples.length).toBe(2 * ALERT_SAMPLE_RATE);
  expect(samples[100]).toBeCloseTo(tone(2)[100], 3);
  expect(customAlertSamples()).toBe(samples);
  expect(alertSpeechDelay("none", "focus-done")).toBe(0);
  expect(alertSpeechDelay("bell", "focus-done")).toBe(6500);
});

it("stores a readable file under its name and explains files it cannot use", async () => {
  const decodeAudioData = vi.fn(async () => ({ numberOfChannels: 1, sampleRate: ALERT_SAMPLE_RATE, getChannelData: () => tone(1) }));
  vi.stubGlobal("OfflineAudioContext", class { decodeAudioData = decodeAudioData; });
  await saveCustomAlert(new File(["x"], "Temple gong.mp3"));
  expect(customAlert.get()).toMatchObject({ name: "Temple gong", seconds: 1 });
  decodeAudioData.mockRejectedValueOnce(new Error("bad data"));
  await expect(saveCustomAlert(new File(["x"], "notes.txt"))).rejects.toThrow("could not be read as audio");
  const big = new File(["x"], "album.wav"); Object.defineProperty(big, "size", { value: CUSTOM_ALERT_MAX_BYTES + 1 });
  await expect(saveCustomAlert(big)).rejects.toThrow("over 10 MB");
  expect(customAlert.get()?.name).toBe("Temple gong");
});

it("gives the Mac app its copy at launch and after each change", async () => {
  const setCustomAlert = vi.fn(async () => true);
  vi.stubGlobal("window", { desktop: { setCustomAlert } });
  const off = await connectCustomAlert();
  expect(setCustomAlert).toHaveBeenLastCalledWith(null);
  const sound = own(); customAlert.set(sound);
  expect(setCustomAlert).toHaveBeenLastCalledWith(sound.wav);
  customAlert.set({ ...sound, name: "Renamed" });
  expect(setCustomAlert).toHaveBeenCalledTimes(2);
  off();
});
