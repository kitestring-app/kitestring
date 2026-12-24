import { useEffect } from "react";
import { useStore } from "../lib/store";
import { LOOKS, SCHEMES, WALLPAPER_FX, calmFoundationReady, settings, settingsUpdate, type LookId, type Scheme, type Settings, type ThemeRef, type WallpaperFx } from "../state/settings";
import "./Look.css";
import "./LiquidGlass.css";
import "./Polish.css";
import "./Scenes.css";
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
    // A valley in cut paper: each layer drops a shadow on the one behind. The sun sets behind the hills as the block runs.
    return (
      <svg className="look-bg look-bg-companion" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <defs>
          <linearGradient id="valley-sky" x1="0" y1="0" x2="0" y2="1"><stop stopColor="var(--v-sky-top)" /><stop offset=".8" stopColor="var(--v-sky-low)" /></linearGradient>
          <filter id="valley-cut" x="-5%" y="-20%" width="110%" height="140%"><feDropShadow dx="0" dy="-3" stdDeviation="7" floodColor="#2a130a" floodOpacity=".2" /></filter>
        </defs>
        <rect width="1200" height="800" fill="url(#valley-sky)" />
        <g className="valley-sun">
          <circle cx="1040" cy="270" r="152" opacity=".22" /><circle cx="1040" cy="270" r="108" opacity=".38" /><circle cx="1040" cy="270" r="68" />
        </g>
        <path filter="url(#valley-cut)" d="M-20 560 C90 500 190 520 300 585 C420 650 560 660 700 630 C840 600 930 500 1060 520 C1130 530 1180 560 1220 550 V820 H-20Z" fill="var(--v-far)" />
        <path filter="url(#valley-cut)" d="M-20 640 C120 580 260 610 400 660 C560 712 720 690 860 632 C980 584 1110 600 1220 640 V820 H-20Z" fill="var(--v-mid)" />
        <g className="valley-house">
          <path d="M196 612 V578 H244 V612Z" fill="var(--v-wall)" /><path d="M188 581 L220 555 L252 581Z" fill="var(--v-roof)" />
          <path d="M213 612 V595 H227 V612Z" fill="var(--v-window)" />
        </g>
        <g fill="var(--v-tree)">
          <path d="M160 616 C140 590 150 556 163 548 C176 556 186 590 166 616Z" /><path d="M1012 600 C988 568 1000 526 1016 516 C1032 526 1044 568 1020 600Z" />
          <path d="M1056 604 C1038 580 1046 550 1059 542 C1072 550 1080 580 1062 604Z" />
        </g>
        <path filter="url(#valley-cut)" d="M-20 668 C150 640 330 706 600 700 C860 694 1040 640 1220 664 V820 H-20Z" fill="var(--v-near)" />
      </svg>
    );
  }
  if (look === "sunrise") {
    // The sun comes up out of the water as the block runs. The water is one plain colour, so the quote stays readable on it.
    return (
      <div className="look-bg look-bg-sunrise" aria-hidden="true">
        <span className="sr-cloud sr-cloud-a" /><span className="sr-cloud sr-cloud-b" /><span className="sr-cloud sr-cloud-c" />
        <span className="sr-place"><span className="sr-sun" /></span>
        <span className="sr-sea" />
        <span className="sr-place sr-glints"><i /><i /><i /></span>
      </div>
    );
  }
  if (look === "chessboard") return (
    <div className="look-bg look-bg-chessboard" aria-hidden="true">
      <span className="cb-files" aria-hidden="true">{"abcdefgh".split("").map((c) => <i key={c}>{c}</i>)}</span>
    </div>
  );
  if (look === "sweet-tape") return (
    <div className="look-bg look-bg-sweet-tape" aria-hidden="true">
      <span className="washi washi-sky"><i /></span><span className="washi washi-yellow"><i /></span>
      <span className="washi washi-pink"><i /></span><span className="washi washi-lime"><i /></span>
    </div>
  );
  return null;
}

/** An effect drawn over any wallpaper or backdrop, in every look and dashboard. */
export function WallpaperEffect({ fx, strength }: { fx: WallpaperFx; strength: number }) {
  if (fx === "none") return null;
  return <div className={`wall-fx wall-fx-${fx}`} style={{ ["--fx" as string]: String(strength) }} aria-hidden="true" />;
}
