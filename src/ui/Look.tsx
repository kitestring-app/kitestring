import { useEffect } from "react";
import { useStore } from "../lib/store";
import { LOOKS, SCHEMES, WALLPAPER_FX, calmFoundationReady, settings, settingsUpdate, type LookId, type Scheme, type Settings, type ThemeRef, type WallpaperFx } from "../state/settings";
import "./Look.css";
import "./LiquidGlass.css";
import "./Polish.css";
import { installLiquidLens } from "./liquidLens";
import { installFullscreenTransition } from "./fullscreenTransition";

/** Looks drawn on paper bring their own backdrop instead of the photo wallpaper. Light paper by default; html.paper-dark turns it to night paper. */
export const PAPER_LOOKS: readonly LookId[] = ["sketch", "companion", "sunrise", "chessboard", "sweet-tape"];
/** Puts the current look on <html data-look> so every token in index.css follows it. */
/** Point <meta theme-color> (the Mac title bar and browser UI) at the --bg now in force. Call after any change to data-look or the scheme classes. */
export function syncThemeColor() {
  if (typeof document === "undefined") return;
  const colour = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (colour) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colour);
}

export function useLook() {
  const look = useStore(settings, (s) => s.appearance.look);
  useEffect(() => {
    const root = typeof document === "undefined" ? null : document.documentElement;
    if (root?.dataset) { root.dataset.look = look; syncThemeColor(); }
  }, [look]);
  // Glass bends the wallpaper along the rim of its controls where the engine allows it (Chromium, so the Mac app).
  useEffect(() => (look === "glass" ? installLiquidLens() : undefined), [look]);
  useEffect(() => {
    const subscribe = typeof window === "undefined" ? undefined : window.desktop?.onFullScreenTransition;
    if (subscribe) return installFullscreenTransition(subscribe);
  }, []);
  useEffect(() => {
    // Development only: ?look=sketch&fx=frost&fxs=0.6 lets screenshot tooling review every look. Stripped from builds.
    if (!import.meta.env.DEV || typeof location === "undefined") return;
    // Wait until a fresh profile has been set up like a real new install (Calm reminders), then apply the overrides.
    void calmFoundationReady.then(() => {
    const q = new URLSearchParams(location.search);
    const patch: Partial<Settings["appearance"]> = {};
    const l = q.get("look"), f = q.get("fx"), st = Number(q.get("fxs")), sc = q.get("scheme");
    if (l && (LOOKS as readonly string[]).includes(l)) patch.look = l as LookId;
    if (sc && (SCHEMES as readonly string[]).includes(sc)) patch.scheme = sc as Scheme;
    if (f && (WALLPAPER_FX as readonly string[]).includes(f)) patch.fx = f as WallpaperFx;
    if (Number.isFinite(st) && q.has("fxs")) patch.fxStrength = st;
    if (Object.keys(patch).length) settingsUpdate("appearance", patch);
    const theme = q.get("theme");
    if (theme && /^[a-z0-9-]{1,64}$/.test(theme)) {
      const ref = { kind: "library" as const, id: theme };
      settingsUpdate("themes", { home: ref, focus: ref, ambient: ref });
    }
    });
  }, []);
  return look;
}

/** Three slightly different ink filters. Sketchbook outlines cycle them at about 6 fps on hover ("boil"). */
export function InkFilters() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
      {[2, 7, 11].map((seed, i) => (
        <filter key={seed} id={`ink-${i}`} x="-20%" y="-40%" width="140%" height="180%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves={2} seed={seed} result="noise" />
          {/* Opaque noise: where its alpha dipped, the un-premultiplied values jumped and the line showed notches. */}
          <feColorMatrix in="noise" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1" result="flat" />
          <feDisplacementMap in="SourceGraphic" in2="flat" scale={2.4} xChannelSelector="R" yChannelSelector="G" />
        </filter>
      ))}
    </svg>
  );
}

/** What a new install has on Home and Focus, and on Ambient, before anybody picks a wallpaper. */
const STOCK_WALLPAPERS: readonly string[] = ["dusk-glass", "aurora"];
/** Classic and Glass draw their own artwork in place of the stock wallpaper, and only there: once somebody picks a
 *  wallpaper (`lookBackdrop` turns off), what they picked is drawn as it is, the stock ones included. */
export function drawsLookArt(look: LookId, ref: ThemeRef, lookBackdrop: boolean): boolean {
  return lookBackdrop && (look === "classic" || look === "glass") && ref.kind === "library" && STOCK_WALLPAPERS.includes(ref.id);
}

/** Classic's own light: a lamp hanging over the page. The beam narrows as the focus block runs (`--session`). */
export function DeskLamp() {
  return (
    <svg className="desk-lamp" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
      <defs>
        <linearGradient id="lamp-beam" x1="0" y1="0" x2="0" y2="1">
          <stop className="lamp-near" offset="0" /><stop className="lamp-mid" offset=".45" /><stop className="lamp-far" offset="1" />
        </linearGradient>
      </defs>
      <path className="lamp-beam" d="M690 120 L910 120 L1560 1040 H40Z" fill="url(#lamp-beam)" />
      <ellipse className="lamp-glow" cx="800" cy="146" rx="120" ry="44" />
      <path className="lamp-cord" d="M800 -60V84" fill="none" />
      <ellipse className="lamp-bulb" cx="800" cy="138" rx="46" ry="13" />
      <path className="lamp-shade" d="M786 82 H814 L820 94 C860 98 882 116 888 138 H712 C718 116 740 98 780 94Z" />
      <path className="lamp-rim" d="M714 137 H886" fill="none" />
    </svg>
  );
}

/** The built-in backdrop for the paper looks. Pure CSS and inline SVG, nothing loads. */
export function LookBackdrop({ look }: { look: LookId }) {
  if (look === "sketch") return <div className="look-bg look-bg-sketch" aria-hidden="true" />;
  if (look === "companion") {
    return (
      <svg className="look-bg look-bg-companion" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect className="pb-paper" width="1200" height="800" fill="#f9f2e9" />
        <circle className="pb-sun" cx="1130" cy="330" r="210" fill="#f2e3d4" />
        <path d="M0 690 C220 640 380 720 600 680 S980 640 1200 690 V800 H0Z" className="pb-hill" fill="#ece0d0" />
        <path d="M0 735 C260 705 420 765 700 735 S1020 705 1200 740 V800 H0Z" className="pb-meadow" fill="#dfe9e0" />
      </svg>
    );
  }
  if (look === "sunrise") {
    return (
      <svg className="look-bg look-bg-sunrise" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <rect className="pb-paper" width="1200" height="800" fill="#fff4e4" />
        <g className="sun">
          <circle className="pb-ring1" cx="600" cy="990" r="350" fill="#ffeacf" />
          <circle className="pb-ring2" cx="600" cy="990" r="255" fill="#ffdcb4" />
          <circle className="pb-ring3" cx="600" cy="990" r="165" fill="#ffc998" />
        </g>
        <circle className="pb-cloud" cx="150" cy="150" r="74" fill="#ffe9c9" opacity="0.6" />
        <circle className="pb-cloud" cx="1080" cy="250" r="46" fill="#ffe9c9" opacity="0.6" />
      </svg>
    );
  }
  if (look === "chessboard") return (
    <div className="look-bg look-bg-chessboard" aria-hidden="true">
      <span className="cb-files" aria-hidden="true">{"abcdefgh".split("").map((c) => <i key={c}>{c}</i>)}</span>
    </div>
  );
  if (look === "sweet-tape") return (
    <div className="look-bg look-bg-sweet-tape" aria-hidden="true">
      <svg className="tape-roll-corner" viewBox="0 0 54 54" aria-hidden="true" focusable="false">
        <circle cx="27" cy="27" r="24" fill="var(--tape-coral)" opacity="0.9" />
        <circle cx="27" cy="27" r="9" fill="var(--bg)" />
      </svg>
    </div>
  );
  return null;
}

/** An effect drawn over any wallpaper or backdrop, in every look and dashboard. */
export function WallpaperEffect({ fx, strength }: { fx: WallpaperFx; strength: number }) {
  if (fx === "none") return null;
  return <div className={`wall-fx wall-fx-${fx}`} style={{ ["--fx" as string]: String(strength) }} aria-hidden="true" />;
}
