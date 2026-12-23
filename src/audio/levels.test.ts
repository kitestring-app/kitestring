import { afterEach, describe, expect, it, vi } from "vitest";
import { bassOf, hasLiveLevels, prefersReducedMotion, releaseRadioTap, sampleLevels, syntheticLevels, tapRadioElement } from "./levels";

afterEach(() => { releaseRadioTap(); vi.unstubAllGlobals(); });

function fakeContext(fill: (bins: Uint8Array) => void) {
  const analyser = { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 128, getByteFrequencyData: (bins: Uint8Array) => fill(bins), connect: vi.fn((node: unknown) => node) };
  const source = { connect: vi.fn(() => analyser) };
  const context = { state: "running", destination: {}, createAnalyser: () => analyser, createMediaElementSource: vi.fn(() => source), resume: vi.fn(() => Promise.resolve()), suspend: vi.fn(() => Promise.resolve()), onstatechange: null };
  return { analyser, source, context };
}

describe("audio levels", () => {
  it("draws calm decorative motion, never silence or clipping, when the audio cannot be read", () => {
    const out = new Float32Array(16);
    expect(sampleLevels("music", out, 1.5)).toBe(false);
    expect(Array.from(out).every((v) => v > 0.07 && v <= 1)).toBe(true);
    const later = new Float32Array(16);
    syntheticLevels(later, 2.5);
    expect(Array.from(later)).not.toEqual(Array.from(out));
    expect(hasLiveLevels("music")).toBe(false);
    expect(hasLiveLevels(null)).toBe(false);
    expect(hasLiveLevels("radio")).toBe(false);
  });

  it("reads a tapped radio element into bands and undoes the volume cut", () => {
    const f = fakeContext((bins) => { bins.fill(0); bins.fill(200, 0, 8); });
    vi.stubGlobal("AudioContext", function AudioContext() { return f.context; });
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: true } });
    vi.stubGlobal("window", {});
    const audio = { volume: 1, paused: false } as HTMLAudioElement;
    expect(tapRadioElement(audio)).toBe(true);
    expect(f.context.createMediaElementSource).toHaveBeenCalledWith(audio);
    expect(hasLiveLevels("radio")).toBe(true);
    const loud = new Float32Array(8), quiet = new Float32Array(8);
    expect(sampleLevels("radio", loud, 0)).toBe(true);
    expect(loud[0]).toBeGreaterThan(0.4);
    expect(loud[7]).toBe(0); // silence stays silent
    (audio as { volume: number }).volume = 0.25;
    f.analyser.getByteFrequencyData = (bins: Uint8Array) => { bins.fill(0); bins.fill(156, 0, 8); }; // about 12 dB down
    sampleLevels("radio", quiet, 0);
    expect(quiet[0]).toBeCloseTo(loud[0], 1);
    expect(quiet[7]).toBe(0);
    expect(bassOf(loud)).toBeGreaterThan(bassOf(new Float32Array(8)));
  });

  it("leaves the element alone before any user gesture in a browser, and when Web Audio is missing", () => {
    vi.stubGlobal("window", {});
    expect(tapRadioElement({} as HTMLAudioElement)).toBe(false);
    const f = fakeContext(() => {});
    vi.stubGlobal("AudioContext", function AudioContext() { return f.context; });
    vi.stubGlobal("navigator", { userActivation: { hasBeenActive: false } });
    expect(tapRadioElement({} as HTMLAudioElement)).toBe(false);
    expect(f.context.createMediaElementSource).not.toHaveBeenCalled();
    expect(hasLiveLevels("radio")).toBe(false);
  });

  it("treats a missing document as reduced motion", () => {
    expect(prefersReducedMotion()).toBe(true);
    vi.stubGlobal("document", { documentElement: { classList: { contains: () => true } } });
    expect(prefersReducedMotion()).toBe(true);
    vi.stubGlobal("document", { documentElement: { classList: { contains: () => false } } });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(prefersReducedMotion()).toBe(false);
  });
});
