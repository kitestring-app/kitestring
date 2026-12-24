import glassNight from "../../assets/glass-night.svg";
import { useStore } from "../../lib/store";
import { LOOKS, SCHEMES, settings, settingsUpdate, WALLPAPER_FX, type LookId, type Scheme, type WallpaperFx } from "../../state/settings";
import { PAPER_LOOKS } from "../Look";
import { applyFont } from "./ClockTab";
import "./LookSection.css";

/** What each look is called and how its preview card is painted. Colours mirror index.css. */
export const LOOK_INFO: Record<LookId, { name: string; blurb: string; bg: string; ink: string; chip: string; chipInk: string; accent: string; accentInk: string; font: string; weight: number }> = {
  classic: { name: "Classic", blurb: "One lamp over a quiet desk, violet accent.", bg: "radial-gradient(ellipse 46% 105% at 50% 0, rgb(255 196 120 / 58%), transparent 72%), linear-gradient(#17152f,#0b0c1a)", ink: "#f4f2fb", chip: "rgb(18 20 38 / 78%)", chipInk: "#c9c7d6", accent: "#7052f7", accentInk: "#ffffff", font: "var(--preview-sans)", weight: 800 },
  glass: { name: "Glass", blurb: "See-through frosted glass over your photo.", bg: `url("${glassNight}") center / cover, #070a1c`, ink: "#ffffff", chip: "rgb(26 30 38 / 40%)", chipInk: "#ffffff", accent: "#ffffff", accentInk: "#15191d", font: "var(--preview-sans)", weight: 800 },
  sketch: { name: "Sketchbook", blurb: "Paper, ink outlines and a marigold highlighter.", bg: "radial-gradient(circle, rgb(51 48 43 / 9%) 1px, transparent 1.2px) 0 0 / 12px 12px, #faf5ea", ink: "#33302b", chip: "#fffdf6", chipInk: "#33302b", accent: "#f2b63c", accentInk: "#33302b", font: '"Sketch Digits", "Nunito App", sans-serif', weight: 800 },
  companion: { name: "Companion", blurb: "Warm paper, terracotta and sage, serif digits.", bg: "radial-gradient(ellipse 70% 44% at 20% 104%, #dbe5d6 0 99%, transparent), radial-gradient(ellipse 80% 56% at 90% 108%, #ecdcc6 0 99%, transparent), radial-gradient(circle at 82% 34%, #eebd98 0 11%, #f6dfca 12% 19%, transparent 20%), #f9f2e9", ink: "#35201a", chip: "#fcf8f1", chipInk: "#35201a", accent: "#ba4b4c", accentInk: "#fbf8f2", font: "var(--preview-serif)", weight: 400 },
  sunrise: { name: "Sunrise", blurb: "Warm cream, sunny orange, round shapes.", bg: "linear-gradient(transparent 80%, #ffc796 80%), radial-gradient(circle at 82% 84%, #ff9d52 0 22%, #ffc68f 23% 32%, #ffdcb2 33% 42%, transparent 43%), #fff1dc", ink: "#2a2014", chip: "#ffffff", chipInk: "#2a2014", accent: "#ff8a3d", accentInk: "#2a2014", font: "var(--preview-round)", weight: 800 },
  chessboard: { name: "Chessboard", blurb: "Tournament cloth, brass clock, score-sheet surfaces.", bg: "radial-gradient(ellipse 70% 60% at 50% 46%, #F5EFE1 0 40%, transparent 100%), repeating-conic-gradient(rgb(30 59 47 / 20%) 0 25%, transparent 0 50%) 50% / 36px 36px, #F5EFE1", ink: "#141C17", chip: "#F5EFE1", chipInk: "#141C17", accent: "#C6A15B", accentInk: "#141C17", font: "var(--preview-serif)", weight: 600 },
  "sweet-tape": { name: "Sweet Tape", blurb: "Candy strips, sticker cards, rounded Nunito type.", bg: "linear-gradient(118deg, transparent 77%, #F7D000 77% 87%, transparent 87%), linear-gradient(62deg, transparent 80%, #8fdcfb 80% 89%, transparent 89%), linear-gradient(62deg, #ffb9c9 9%, transparent 9%), #FDF7ED", ink: "#2f2f2f", chip: "#fdf7ed", chipInk: "#2f2f2f", accent: "#FF7B5F", accentInk: "#2f2f2f", font: "var(--preview-round)", weight: 800 },
};

const SCHEME_INFO: Record<Scheme, { name: string; blurb: string }> = {
  auto: { name: "Auto", blurb: "Light chrome over light wallpapers, dark over dark." },
  system: { name: "System", blurb: "Follows your Mac or browser appearance." },
  light: { name: "Light", blurb: "Always light chrome." },
  dark: { name: "Dark", blurb: "Always dark chrome." },
};

/** Paper looks draw their own paper, so Auto means the light paper they were designed on. */
const PAPER_SCHEME_INFO: Record<Scheme, (name: string) => string> = {
  auto: (name) => `${name} stays on light paper. The floating timer follows your Mac.`,
  system: (name) => `${name} turns to night paper when your Mac or browser is dark.`,
  light: (name) => `${name} always on light paper.`,
  dark: (name) => `${name} always on night paper.`,
};

const FX_INFO: Record<WallpaperFx, { name: string; blurb: string }> = {
  none: { name: "None", blurb: "The wallpaper as it is." },
  frost: { name: "Frost", blurb: "A light, even frosting." },
  "frosted-blur": { name: "Frosted blur", blurb: "Thick glass that keeps the colours." },
  "fog-window": { name: "Foggy window", blurb: "Fogged glass with a wiped clear patch." },
  "rain-glass": { name: "Rain on glass", blurb: "Soft blur with beads of water." },
  grain: { name: "Film grain", blurb: "Fine noise for a printed feel." },
  vignette: { name: "Vignette", blurb: "Darker edges, calmer centre." },
  dim: { name: "Dim", blurb: "Lowers a bright wallpaper evenly." },
};

export function pickLook(look: LookId) {
  settingsUpdate("appearance", { look });
  // A look brings its own timer face/tally on first pick, but never overrides an explicit user choice.
  const timer = settings.get().timer;
  if (look === "chessboard") {
    if (timer.style === "default") settingsUpdate("timer", { style: "clock" });
    if (timer.tally === "dots") settingsUpdate("timer", { tally: "chess" });
  } else if (look === "sweet-tape") {
    if (timer.style === "default") settingsUpdate("timer", { style: "tape" });
  }
  // A look brings its own timer type; a font picked later in Clock still wins.
  settingsUpdate("clock", { font: "look" });
  applyFont("look");
}

export function LookSection() {
  const a = useStore(settings, (s) => s.appearance);
  return (
    <>
      <div className="card look-card">
        <h3>Look</h3>
        <p className="help">Changes the whole app: colours, type, surfaces, icons and motion. Your wallpapers, timer and tasks stay as they are.</p>
        <div className="look-grid" role="radiogroup" aria-label="Look">
          {LOOKS.map((id) => {
            const l = LOOK_INFO[id];
            return (
              <button key={id} type="button" role="radio" aria-checked={a.look === id} className={`look-option look-option-${id}`} onClick={() => pickLook(id)}>
                <span className="look-preview" style={{ background: l.bg, color: l.ink }} aria-hidden="true">
                  <span className="look-preview-chip" style={{ background: l.chip, color: l.chipInk }}>Focus</span>
                  <span className="look-preview-digits" style={{ fontFamily: l.font, fontWeight: l.weight }}>25:00</span>
                  <span className="look-preview-play" style={{ background: l.accent, color: l.accentInk }}>
                    <svg viewBox="0 0 24 24" width="12" height="12"><path d="M8 5.5v13l10-6.5z" fill="currentColor" /></svg>
                  </span>
                </span>
                <span className="look-name">{l.name}</span>
                <span className="look-blurb">{l.blurb}</span>
              </button>
            );
          })}
        </div>
        <div className="look-scheme" role="group" aria-labelledby="scheme-label">
          <div className="look-scheme-head">
            <b id="scheme-label">Light or dark</b>
            <span className="look-blurb">{PAPER_LOOKS.includes(a.look) ? PAPER_SCHEME_INFO[a.scheme](LOOK_INFO[a.look].name) : SCHEME_INFO[a.scheme].blurb}</span>
          </div>
          <div className="segmented" role="group" aria-label="Scheme">
            {SCHEMES.map((id) => (
              <button key={id} type="button" aria-pressed={a.scheme === id} onClick={() => settingsUpdate("appearance", { scheme: id })}>{SCHEME_INFO[id].name}</button>
            ))}
          </div>
        </div>
        {a.look === "chessboard" && <p className="help">Chessboard pairs with the 45 · 12 Chess rhythm preset in Timer settings.</p>}
      </div>

      <div className="card look-card">
        <h3>Wallpaper effect</h3>
        <p className="help">Drawn over any wallpaper, in every look, on Home, Focus and Ambient.</p>
        <div className="fx-grid" role="radiogroup" aria-label="Wallpaper effect">
          {WALLPAPER_FX.map((fx) => (
            <button key={fx} type="button" role="radio" aria-checked={a.fx === fx} className="fx-option" onClick={() => settingsUpdate("appearance", { fx })}>
              <span className="fx-sample" aria-hidden="true">
                <span className="fx-scene" />
                {fx !== "none" && <span className={`wall-fx wall-fx-${fx} in-tile`} style={{ ["--fx" as string]: String(fx === "dim" || fx === "vignette" ? Math.max(a.fxStrength, 0.8) : a.fxStrength) }} />}
              </span>
              <span className="look-name">{FX_INFO[fx].name}</span>
              <span className="look-blurb">{FX_INFO[fx].blurb}</span>
            </button>
          ))}
        </div>
        <label className="fx-strength">
          <span>Strength</span>
          <input
            id="fx-strength"
            className="range"
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={a.fxStrength}
            disabled={a.fx === "none"}
            aria-valuetext={`${Math.round(a.fxStrength * 100)} percent`}
            onChange={(e) => settingsUpdate("appearance", { fxStrength: Number(e.target.value) })}
          />
          <span className="fx-value">{Math.round(a.fxStrength * 100)}%</span>
        </label>
      </div>
    </>
  );
}
