import { Children, isValidElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, LOOKS, settings, type ThemeRef } from "../state/settings";
import { Background, themeStyle, wallpaperIsLight } from "./Background";
import { DeskLamp, drawsLookArt, LookBackdrop, PAPER_LOOKS } from "./Look";
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useEffect: vi.fn(), useState: () => [null, vi.fn()], useSyncExternalStore: (_s: unknown, get: () => unknown) => get() }));
vi.mock("./BackgroundMotion", () => ({ useBackgroundMotion: vi.fn() }));
afterEach(() => settings.set(DEFAULT_SETTINGS));
it.each(LOOKS)("renders the selected backdrop for %s with either flag", async look => {
  await settings.ready;
  for (const lookBackdrop of [true, false]) {
    settings.set({ ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, look, lookBackdrop } });
    const children = Children.toArray(Background().props.children).filter(isValidElement);
    expect(children.some(child => child.type === LookBackdrop)).toBe(lookBackdrop && PAPER_LOOKS.includes(look));
    expect(children.some(child => (child.props as { className?: string }).className?.startsWith("bg"))).toBe(!lookBackdrop || !PAPER_LOOKS.includes(look));
  }
});
it.each(LOOKS)("never draws %s artwork over a wallpaper somebody picked", async look => {
  await settings.ready;
  const drawn = (ref: ThemeRef, lookBackdrop: boolean) => {
    settings.set({ ...DEFAULT_SETTINGS, themes: { home: ref, focus: ref, ambient: ref }, appearance: { ...DEFAULT_SETTINGS.appearance, look, lookBackdrop } });
    const children = Children.toArray(Background().props.children).filter(isValidElement);
    const bg = children.find(child => (child.props as { className?: string }).className?.startsWith("bg"))?.props as Record<string, unknown> | undefined;
    return { bg, lamp: children.some(child => child.type === DeskLamp), paper: children.some(child => child.type === LookBackdrop) };
  };
  const picks: ThemeRef[] = [{ kind: "library", id: "dusk-glass" }, { kind: "library", id: "aurora" }, { kind: "library", id: "midnight" }, { kind: "color", id: "#224466" }, { kind: "custom", id: "abc" }];
  for (const ref of picks) {
    const { bg, lamp, paper } = drawn(ref, false);
    expect(bg?.style).toEqual(themeStyle(ref, null, false).style);
    expect(bg?.["data-look-art"]).toBeUndefined();
    expect(lamp || paper).toBe(false);
  }
  // Both wallpapers a new install starts with give way to the look's artwork, and Aurora's drift stops with it.
  for (const ref of picks.slice(0, 2)) {
    const stock = drawn(ref, true);
    const art = ["classic", "glass"].includes(look);
    expect(stock.bg?.["data-look-art"]).toBe(art ? true : undefined);
    if (art) expect(stock.bg?.className).toBe("bg ");
    expect(stock.lamp).toBe(look === "classic");
  }
  for (const ref of picks.slice(2)) expect(drawsLookArt(look, ref, true)).toBe(false);
});
it.each(PAPER_LOOKS)("reads the actual override rather than %s paper when choosing ink", look => {
  expect(wallpaperIsLight({ kind: "color", id: "#000000" }, "none", .5, look, false)).toBe(false);
  expect(wallpaperIsLight({ kind: "color", id: "#ffffff" }, "none", .5, look, false)).toBe(true);
});
it("resolves backgroundSize from a theme's size with cover and animated fallbacks", () => {
  expect(themeStyle({ kind: "library", id: "chessboard" }, null, false).style).toMatchObject({ backgroundSize: "112px 112px" });
  expect(themeStyle({ kind: "library", id: "dusk-glass" }, null, false).style).toMatchObject({ backgroundSize: "cover" });
  for (const disableAnimated of [false, true]) expect(themeStyle({ kind: "library", id: "tide-pools" }, null, disableAnimated).style).toMatchObject({ backgroundSize: "400% 400%" });
});
it("keeps every stylesheet from repainting a wallpaper by its name", () => {
  const css = import.meta.glob<string>("./**/*.css", { eager: true, query: "?raw", import: "default" });
  expect(Object.keys(css).length).toBeGreaterThan(10);
  for (const text of Object.values(css)) expect(text).not.toContain("data-theme-id");
});
