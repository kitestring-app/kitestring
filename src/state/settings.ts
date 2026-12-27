import { commitStoreEntries, createStore, flushAll, mergeDefaults, storeSource, storeRevision, storeReadFailed } from "../lib/store";
import { dbGet, dbKeys, storageMode } from "../lib/db";
import { cleanAlertText } from "../audio/alertText";

export type TimerMode = "pomodoro" | "countdown" | "stopwatch" | "animedoro" | "5217";
export type TimerStyle = "default" | "flip" | "bar" | "gauge" | "dots" | "pie" | "clock" | "tape";
export type Size = "small" | "regular" | "huge";
export type DashMode = "home" | "focus" | "ambient";
export const SETTINGS_TABS = ["themes", "clock", "timer", "stats", "quotes", "extras", "connections", "data", "about"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export type FontId = "look" | "sans" | "rounded" | "mono" | "serif" | "heavy" | "digital";
export type TallyId = "dots" | "tomato" | "check" | "star" | "tree" | "tokyo" | "stem" | "chess";

export interface ThemeRef {
  kind: "library" | "custom" | "color";
  id: string; // library id, custom upload id, or a CSS colour
}

export interface Settings {
  timer: {
    mode: TimerMode;
    lengths: { pomodoro: number; short: number; long: number; countdown: number }; // minutes
    longEvery: number; // focus sessions per round
    autoRun: "off" | "cycle" | "always";
    countdownRepeat: boolean; // restart completed countdowns without a break
    interruptionPrompt: boolean;
    /** Opt-in "Look back" card after a focus block or a session (state/reflection.ts). */
    reflect: "never" | "block" | "session";
    hardMode: boolean;
    flipPalette: "midnight" | "porcelain" | "mulberry" | "lagoon" | "fern" | "slate" | "ember" | "sandstone";
    taskEta: boolean; // timer follows the current task's estimate
    style: TimerStyle;
    display: "remaining" | "elapsed" | "hidden";
    showNumbers: boolean;
    progressBar: boolean;
    /** "custom" is the person's own file (audio/customAlert.ts); a device without it plays Signature. */
    alertSound: "signature" | "bell" | "chime" | "digital" | "wood" | "none" | "custom";
    startChime: boolean;
    startChimeSound: "bubble" | "music-box" | "bell";
    /** Minutes before a focus block ends to give a soft heads-up (start chime sound, plus a spoken line when speech is on). 0 is off. */
    warnBefore: WarnBefore;
    focusDoneSound: Settings["timer"]["alertSound"];
    breakOverSound: Settings["timer"]["alertSound"];
    ticking: "off" | "breaks" | "focus" | "both";
    tickStyle: "soft" | "wood" | "digital";
    tickVolume: number;
    alertVolume: number; // 0..1
    notify: boolean;
    /** Custom notification and spoken text when focus ends / a break ends. "" uses the default. */
    focusDoneText: string;
    breakOverText: string;
    takeover: boolean;
    speak: boolean;
    bringToFront: boolean;
    tally: TallyId;
    /** Opt-in one-tap lengths on the focus screen. Picking one runs a single block at that length; saved lengths stay put. */
    quickPicks: QuickPicks;
  };
  clock: {
    format: "12" | "24";
    seconds: boolean;
    flip: boolean;
    size: Size;
    font: FontId;
    showStreak: boolean;
    greetings: boolean;
    dynamicGreetings: boolean;
  };
  themes: Record<DashMode, ThemeRef>;
  quotes: { category: string; randomCategory: boolean; inFocus: boolean; inHome: boolean };
  extras: {
    hideStats: boolean;
    displayName: string;
    disableAnimated: boolean;
    clearMode: boolean;
    preventSleep: boolean;
    defaultTab: SettingsTab | "recent";
    randomizer: "off" | "load" | "daily";
    reduceMotion: boolean;
    /** Opt-in bars above the records in Stats. */
    charts: boolean;
    /** Optional focus minutes for the day, shown as a quiet ring on Home. 0 is off. */
    dailyGoalMin: number;
  };
  sounds: { master: number };
  /** The whole look of the app, and an optional effect drawn over any wallpaper.
   *  scheme: which ink and chrome Classic and Glass use. "auto" follows the wallpaper's brightness,
   *  "system" follows the OS appearance, "light"/"dark" force one. Paper looks keep light paper on "auto" and
   *  turn to night paper on "dark" (or "system" while the OS is dark). The floating timer follows the OS on "auto". */
  appearance: { lookBackdrop: boolean; artIn: Record<DashMode, boolean>; look: LookId; fx: WallpaperFx; fxStrength: number; reminderGlass: "clear" | "frosted"; scheme: Scheme };
  dash: DashMode;
  lastTab: SettingsTab;
}

/** Hiding Stats temporarily treats a Stats default as Recently opened without rewriting it. */
export function effectiveDefaultTab(extras: Pick<Settings["extras"], "hideStats" | "defaultTab">): SettingsTab | "recent" {
  return extras.hideStats && extras.defaultTab === "stats" ? "recent" : extras.defaultTab;
}

export const DAILY_GOAL_MAX = 960;
export const WARN_BEFORE = [0, 1, 2, 3, 5] as const;
export type WarnBefore = (typeof WARN_BEFORE)[number];

export interface QuickPicks { enabled: boolean; focus: number[]; breaks: number[] }
export const QUICK_PICK_MAX = 5;
export const QUICK_PICK_MAX_MINUTES = 600;
/** Whole minutes 1 to 600, no repeats, shortest first, at most five. Anything else falls back. */
export function sanitizeQuickPickList(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return [...fallback];
  const clean = value.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= QUICK_PICK_MAX_MINUTES);
  return [...new Set(clean)].sort((a, b) => a - b).slice(0, QUICK_PICK_MAX);
}

export const LOOKS = ["classic", "glass", "sketch", "companion", "sunrise", "chessboard", "sweet-tape"] as const;
export type LookId = (typeof LOOKS)[number];
export const SCHEMES = ["auto", "system", "light", "dark"] as const;
export type Scheme = (typeof SCHEMES)[number];
export const WALLPAPER_FX = ["none", "frost", "frosted-blur", "fog-window", "rain-glass", "grain", "vignette", "dim"] as const;
export type WallpaperFx = (typeof WALLPAPER_FX)[number];

export const DEFAULT_SETTINGS: Settings = {
  timer: {
    mode: "pomodoro",
    lengths: { pomodoro: 25, short: 5, long: 15, countdown: 60 },
    longEvery: 4,
    autoRun: "off",
    countdownRepeat: false,
    interruptionPrompt: true,
    reflect: "never",
    hardMode: false,
    flipPalette: "midnight",
    taskEta: false,
    style: "default",
    display: "remaining",
    showNumbers: true,
    progressBar: false,
    alertSound: "signature",
    startChime: true,
    startChimeSound: "bubble",
    warnBefore: 2,
    focusDoneSound: "signature",
    breakOverSound: "signature",
    ticking: "off",
    tickStyle: "soft",
    tickVolume: 0.25,
    alertVolume: 0.85,
    notify: true,
    focusDoneText: "",
    breakOverText: "",
    takeover: true,
    speak: true,
    bringToFront: true,
    tally: "dots",
    quickPicks: { enabled: false, focus: [15, 25, 50], breaks: [5, 10, 15] },
  },
  clock: { showStreak: false, format: "12", seconds: false, flip: false, size: "regular", font: "look", greetings: true, dynamicGreetings: true },
  themes: {
    home: { kind: "library", id: "dusk-glass" },
    focus: { kind: "library", id: "dusk-glass" },
    ambient: { kind: "library", id: "aurora" },
  },
  quotes: { randomCategory: false, category: "all", inFocus: true, inHome: true },
  extras: {
    hideStats: false,
    displayName: "",
    disableAnimated: false,
    clearMode: false,
    preventSleep: false,
    defaultTab: "recent",
    randomizer: "off",
    reduceMotion: false,
    charts: false,
    dailyGoalMin: 0,
  },
  sounds: { master: 0.7 },
  appearance: { lookBackdrop: true, artIn: { home: false, focus: false, ambient: false }, look: "glass", fx: "none", fxStrength: 0.5, reminderGlass: "frosted", scheme: "auto" },
  dash: "focus",
  lastTab: "timer",
};

// The fields Calm and Strong set. Strong is the default reminder setup.
export const CALM_PATCH = {
  takeover: false, speak: false, bringToFront: false, notify: false,
  interruptionPrompt: false, alertSound: "none", focusDoneSound: "none",
  breakOverSound: "none", ticking: "off", autoRun: "off", countdownRepeat: false, warnBefore: 0,
} as const satisfies Partial<Settings["timer"]>;
export type PresetFields = Pick<Settings["timer"], keyof typeof CALM_PATCH>;
export function presetFields(timer: Settings["timer"]): PresetFields {
  return Object.fromEntries(Object.keys(CALM_PATCH).map(key => [key, timer[key as keyof PresetFields]])) as PresetFields;
}
export const STRONG_PATCH = presetFields(DEFAULT_SETTINGS.timer);
/** A setup saved before the warning existed gets it only if the rest of its reminders already match Strong,
 *  so Calm stays Calm, Strong stays Strong, and a custom setup stays as quiet as it was. */
function legacyWarnBefore(timer: Settings["timer"]): WarnBefore {
  const strong = (Object.keys(CALM_PATCH) as (keyof PresetFields)[]).every(key => key === "warnBefore" || timer[key] === STRONG_PATCH[key]);
  return strong ? STRONG_PATCH.warnBefore : 0;
}

const oneOf = <T extends string>(v: string, allowed: readonly T[], fallback: T): T => ((allowed as readonly string[]).includes(v) ? (v as T) : fallback);
const clamp = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v * 1000) / 1000)) : fallback);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const SAFE_ID = /^[a-z0-9-]{1,64}$/i;

function sanitizeTheme(r: ThemeRef, fallback: ThemeRef): ThemeRef {
  if (r.kind === "color") return HEX.test(r.id) ? r : fallback;
  if (r.kind === "library" || r.kind === "custom") return SAFE_ID.test(r.id) ? r : fallback;
  return fallback;
}

/**
 * Whether this mode shows the look's own artwork. `lookBackdrop` is the switch for all three and the only one older
 * versions know. Once it is off, `artIn` lists the modes that kept the artwork because nobody picked a wallpaper there.
 */
export const showsLookArt = (a: Pick<Settings["appearance"], "lookBackdrop" | "artIn">, mode: DashMode) => a.lookBackdrop || a.artIn[mode];
/** The appearance after turning the artwork on or off in one mode and leaving the other two as they are. */
export function withLookArt(a: Settings["appearance"], mode: DashMode, on: boolean): Settings["appearance"] {
  const artIn = { home: showsLookArt(a, "home"), focus: showsLookArt(a, "focus"), ambient: showsLookArt(a, "ambient"), [mode]: on };
  const all = artIn.home && artIn.focus && artIn.ambient;
  return { ...a, lookBackdrop: all, artIn: all ? DEFAULT_SETTINGS.appearance.artIn : artIn };
}

/** Shape (via mergeDefaults), ranges and allowed values. Runs on every load and on imported backups. */
export function sanitizeSettings(stored: unknown): Settings {
  // Read the legacy flag before mergeDefaults drops keys outside the current schema.
  const legacy = mergeDefaults({ timer: { autoStart: false, autoRun: "" } }, stored).timer;
  const s = mergeDefaults(DEFAULT_SETTINGS, stored);
  const d = DEFAULT_SETTINGS;
  const t = s.timer;
  const rawTimer = (stored as { timer?: Partial<Settings["timer"]> } | null)?.timer;
  const sounds = ["signature", "bell", "chime", "digital", "wood", "none", "custom"] as const;
  const oldSound = oneOf(t.alertSound, sounds, d.timer.alertSound);
  const hasAppearance = !!(stored as { appearance?: unknown } | null)?.appearance;
  const timer: Settings["timer"] = {
    ...t,
    autoRun: oneOf(legacy.autoRun, ["off", "cycle", "always"] as const, legacy.autoStart ? "always" : "off"),
    countdownRepeat: typeof t.countdownRepeat === "boolean" ? t.countdownRepeat : false,
    interruptionPrompt: typeof t.interruptionPrompt === "boolean" ? t.interruptionPrompt : true,
    reflect: oneOf(t.reflect, ["never", "block", "session"] as const, "never"),
    flipPalette: oneOf(t.flipPalette, ["midnight", "porcelain", "mulberry", "lagoon", "fern", "slate", "ember", "sandstone"] as const, "midnight"),
    mode: oneOf(t.mode, ["pomodoro", "countdown", "stopwatch", "animedoro", "5217"] as const, d.timer.mode),
    lengths: {
      ...t.lengths,
      pomodoro: clamp(t.lengths.pomodoro, 1, 600, d.timer.lengths.pomodoro),
      short: clamp(t.lengths.short, 1, 600, d.timer.lengths.short),
      long: clamp(t.lengths.long, 1, 600, d.timer.lengths.long),
      countdown: clamp(t.lengths.countdown, 1, 600, d.timer.lengths.countdown),
    },
    longEvery: clamp(t.longEvery, 1, 12, d.timer.longEvery),
    display: oneOf(t.display, ["remaining", "elapsed", "hidden"] as const, "remaining"),
    style: oneOf(t.style, ["default", "flip", "bar", "gauge", "dots", "pie", "clock", "tape"] as const, d.timer.style),
    alertSound: oldSound,
    focusDoneSound: oneOf(rawTimer?.focusDoneSound ?? oldSound, sounds, oldSound),
    breakOverSound: oneOf(rawTimer?.breakOverSound ?? oldSound, sounds, oldSound),
    startChime: typeof t.startChime === "boolean" ? t.startChime : true,
    startChimeSound: oneOf(t.startChimeSound, ["bubble", "music-box", "bell"] as const, "bubble"),
    ticking: oneOf(t.ticking, ["off", "breaks", "focus", "both"] as const, "off"),
    tickStyle: oneOf(t.tickStyle, ["soft", "wood", "digital"] as const, "soft"),
    tickVolume: clamp(t.tickVolume, 0, 1, d.timer.tickVolume),
    alertVolume: clamp(t.alertVolume, 0, 1, d.timer.alertVolume),
    takeover: typeof t.takeover === "boolean" ? t.takeover : d.timer.takeover,
    speak: typeof t.speak === "boolean" ? t.speak : d.timer.speak,
    focusDoneText: cleanAlertText(t.focusDoneText),
    breakOverText: cleanAlertText(t.breakOverText),
    bringToFront: typeof t.bringToFront === "boolean" ? t.bringToFront : d.timer.bringToFront,
    tally: oneOf(t.tally, ["dots", "tomato", "check", "star", "tree", "tokyo", "stem", "chess"] as const, d.timer.tally),
    quickPicks: {
      enabled: typeof t.quickPicks.enabled === "boolean" ? t.quickPicks.enabled : false,
      focus: sanitizeQuickPickList(t.quickPicks.focus, d.timer.quickPicks.focus),
      breaks: sanitizeQuickPickList(t.quickPicks.breaks, d.timer.quickPicks.breaks),
    },
  };
  const rawWarn = rawTimer?.warnBefore;
  timer.warnBefore = rawWarn === undefined ? legacyWarnBefore(timer) : (WARN_BEFORE as readonly unknown[]).includes(rawWarn) ? rawWarn : 0;
  return {
    ...s,
    timer,
    clock: {
      ...s.clock,
      showStreak: typeof s.clock.showStreak === "boolean" ? s.clock.showStreak : false,
      format: oneOf(s.clock.format, ["12", "24"] as const, d.clock.format),
      size: oneOf(s.clock.size, ["small", "regular", "huge"] as const, d.clock.size),
      font: oneOf(s.clock.font, ["look", "sans", "rounded", "mono", "serif", "heavy", "digital"] as const, d.clock.font),
    },
    themes: {
      ...s.themes,
      home: sanitizeTheme(s.themes.home, d.themes.home),
      focus: sanitizeTheme(s.themes.focus, d.themes.focus),
      ambient: sanitizeTheme(s.themes.ambient, d.themes.ambient),
    },
    quotes: { ...s.quotes, randomCategory: typeof s.quotes.randomCategory === "boolean" ? s.quotes.randomCategory : false, category: SAFE_ID.test(s.quotes.category) ? s.quotes.category : "all" },
    extras: {
      ...s.extras,
      displayName: s.extras.displayName.slice(0, 40),
      defaultTab: oneOf(s.extras.defaultTab, ["recent", ...SETTINGS_TABS] as const, "recent"),
      randomizer: oneOf(s.extras.randomizer, ["off", "load", "daily"] as const, "off"),
      charts: s.extras.charts === true,
      dailyGoalMin: clamp(s.extras.dailyGoalMin, 0, DAILY_GOAL_MAX, 0),
    },
    sounds: { ...s.sounds, master: clamp(s.sounds.master, 0, 1, d.sounds.master) },
    appearance: {
      ...s.appearance,
      lookBackdrop: typeof s.appearance.lookBackdrop === "boolean" ? s.appearance.lookBackdrop : true,
      // Fresh installs get Glass. A saved setup from before looks existed keeps the Classic look.
      look: hasAppearance ? oneOf(s.appearance.look, LOOKS, d.appearance.look) : stored && typeof stored === "object" ? "classic" : d.appearance.look,
      fx: oneOf(s.appearance.fx, WALLPAPER_FX, "none"),
      fxStrength: clamp(s.appearance.fxStrength, 0, 1, d.appearance.fxStrength),
      reminderGlass: oneOf(s.appearance.reminderGlass, ["clear", "frosted"] as const, "frosted"),
      scheme: oneOf(s.appearance.scheme, SCHEMES, "auto"),
    },
    dash: oneOf(s.dash, ["home", "focus", "ambient"] as const, d.dash),
    lastTab: oneOf(s.lastTab, SETTINGS_TABS, d.lastTab),
  };
}

let interruptionPreferenceKnown = false;
export const settings = createStore<Settings>("settings", DEFAULT_SETTINGS, stored => {
  const timer = (stored as { timer?: { interruptionPrompt?: unknown } } | null)?.timer;
  interruptionPreferenceKnown ||= typeof timer?.interruptionPrompt === "boolean";
  return sanitizeSettings(stored);
});

/** The unreleased notes object carried this flag. An explicit setting always wins. */
export async function migrateInterruptionPreference(enabled: boolean | undefined) {
  if (enabled === undefined) return;
  await settings.ready;
  if (interruptionPreferenceKnown) return;
  settingsUpdate("timer", { interruptionPrompt: enabled });
}

// Deep-ish updater: settingsUpdate("timer", { mode: "5217" })
export function settingsUpdate<K extends keyof Settings>(key: K, patch: Partial<Settings[K]> | Settings[K]) {
  if (key === "timer" && typeof (patch as Partial<Settings["timer"]>).interruptionPrompt === "boolean") interruptionPreferenceKnown = true;
  settings.set((s) => ({
    ...s,
    [key]: typeof patch === "object" && patch !== null && !Array.isArray(patch) ? { ...(s[key] as object), ...patch } : patch,
  }));
}

/** Device preferences never enter SYNC_KEYS or received settings; backups include them only in the device section. */
export const DEFAULT_LOCAL_PREFERENCES = {
  floatingTimer: false, floatingOnTop: true, menuBarTime: true, showMenuBar: true,
  muted: false, migrated: false,
};
export const localPreferences = createStore("devicePreferences", DEFAULT_LOCAL_PREFERENCES);
/** How see-through the floating timer's glass is on this device (0 clear, 1 solid). Never synced. */
export const floatingGlass = createStore("floatingGlass", { opacity: 0.12 }, (stored) => {
  const v = Number((stored as { opacity?: unknown } | null)?.opacity);
  return { opacity: Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.12 };
});
/** Mac app only: the top-of-screen island (timer and music under the menu bar while something is live). On by default. Never synced. */
export const topIsland = createStore("topIsland", { enabled: true }, (stored) => ({ enabled: (stored as { enabled?: unknown } | null)?.enabled !== false }));
/** Mac app only: what the dashboard window does when focus starts or ends. Device-local, opt-in. */
export type WindowStartAction = "nothing" | "minimise" | "floating";
export type WindowEndAction = "nothing" | "restore" | "full";
export interface WindowEvents { onStart: WindowStartAction; onEnd: WindowEndAction }
export const DEFAULT_WINDOW_EVENTS: WindowEvents = { onStart: "nothing", onEnd: "nothing" };
export function sanitizeWindowEvents(stored: unknown): WindowEvents {
  const v = (stored ?? {}) as { onStart?: unknown; onEnd?: unknown };
  return {
    onStart: v.onStart === "minimise" || v.onStart === "floating" ? v.onStart : "nothing",
    onEnd: v.onEnd === "restore" || v.onEnd === "full" ? v.onEnd : "nothing",
  };
}
export const windowEvents = createStore("windowEvents", DEFAULT_WINDOW_EVENTS, sanitizeWindowEvents);
type LocalPreference = Exclude<keyof typeof DEFAULT_LOCAL_PREFERENCES, "migrated">;
const locallyChanged = new Set<LocalPreference>();
export function localPreferencesUpdate(patch: Partial<Record<LocalPreference, boolean>>) {
  for (const key of Object.keys(patch) as LocalPreference[]) locallyChanged.add(key);
  localPreferences.set(s => ({ ...s, ...patch }));
}
// Read the original local disk value once, before cloud sync can receive settings.
const legacyLocalSettings = dbGet<{ extras?: Partial<FloatingPreferences> }>("settings").catch(() => undefined);
export const localPreferencesReady = Promise.all([localPreferences.ready, settings.ready, legacyLocalSettings]).then(async ([, , legacy]) => {
  if (localPreferences.get().migrated) return;
  const extras = legacy?.extras;
  localPreferences.set(current => {
    const next = { ...current, migrated: true };
    for (const key of ["floatingTimer", "floatingOnTop", "menuBarTime", "showMenuBar"] as const) {
      if (!locallyChanged.has(key) && typeof extras?.[key] === "boolean") next[key] = extras[key];
    }
    return next;
  });
  // Persist the schema without legacy keys. Subsequent receives only sanitize.
  if (extras && ["floatingTimer", "floatingOnTop", "menuBarTime", "showMenuBar"].some(key => key in extras)) settings.set(s => sanitizeSettings(s));
  await flushAll(); // Commit migration before opening a second renderer or receiving cloud data.
});


// Presets, restore points and classification are device-local, like devicePreferences (CALM_PATCH is defined above sanitizeSettings).
export const quietTimer = (t: Settings["timer"]) => !t.takeover && !t.speak && !t.bringToFront && !t.notify &&
  !t.interruptionPrompt && t.focusDoneSound === "none" && t.breakOverSound === "none" && t.ticking === "off";
interface PresetState {
  mode: "Calm" | "Strong" | "Your setup";
  baseline: PresetFields | null;
  snapshot: PresetFields | null;
  snapshotMode: PresetState["mode"] | null;
  classified: boolean;
  provisional: boolean;
}
// Nullable fields need a validator, rather than schema merging against null.
// A restore point saved before warnBefore existed is upgraded the same way as saved settings.
const parsePresetFields = (v: unknown): PresetFields | null => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const parsed = presetFields(sanitizeSettings({ timer: raw }).timer);
  return Object.keys(CALM_PATCH).every(key => (key === "warnBefore" && raw[key] === undefined) || raw[key] === parsed[key as keyof PresetFields]) ? parsed : null;
};
const samePreset = (a: PresetFields, b: PresetFields) => Object.keys(CALM_PATCH).every(key => a[key as keyof PresetFields] === b[key as keyof PresetFields]);
const modeFor = (fields: PresetFields): PresetState["mode"] => samePreset(fields, CALM_PATCH) ? "Calm" : samePreset(fields, STRONG_PATCH) ? "Strong" : "Your setup";
export const presetState = createStore<PresetState>("deviceCalmPreset", { mode: "Your setup", baseline: null, snapshot: null, snapshotMode: null, classified: false, provisional: false }, value => {
  const raw = value as Partial<PresetState> | null;
  return { mode: raw?.mode === "Calm" ? "Calm" : raw?.mode === "Strong" ? "Strong" : "Your setup", classified: raw?.classified === true, provisional: raw?.provisional === true,
    baseline: parsePresetFields(raw?.baseline),
    snapshot: parsePresetFields(raw?.snapshot),
    snapshotMode: raw?.snapshotMode === "Calm" || raw?.snapshotMode === "Strong" || raw?.snapshotMode === "Your setup" ? raw.snapshotMode : null };
});
function deriveReceivedPreset() {
  const baseline = presetFields(settings.get().timer);
  presetState.set(state => ({ ...state, mode: modeFor(baseline), baseline, provisional: false }));
}
// PiP shares the dashboard's module realm. Native auxiliary renderers must never classify.
const mainRenderer = typeof window === "undefined" || (!window.desktop?.mini && window.documentPictureInPicture?.window !== window);
settings.subscribe(() => {
  if (!mainRenderer) return;
  if (storeSource("settings") === "received") deriveReceivedPreset();
  else if (storeSource("settings") === "edited" && presetState.get().provisional) presetState.set(state => ({ ...state, provisional: false }));
});
// Start the inventory read before lazy stores or migrations can create any keys.
const profileKeys = mainRenderer ? (async () => { try { return await dbKeys(); } catch { return undefined; } })() : Promise.resolve(undefined);
export const calmFoundationReady = Promise.all([settings.ready, presetState.ready, profileKeys]).then(async ([, , keys]) => {
  if (!mainRenderer) return;
  if (storeSource("settings") === "received") deriveReceivedPreset();
  if (presetState.get().classified) return;
  const source = storeSource("settings");
  if (!keys || storageMode() !== "indexeddb" || storeReadFailed("settings") || storeReadFailed(presetState.key)) return;
  const fresh = source === "missing" && keys.length === 0;
  const revision = storeRevision("settings");
  const committed = await commitStoreEntries(() => {
    if (storeRevision("settings") !== revision) return [];
    const current = settings.get();
    const baseline = fresh ? { ...CALM_PATCH } : presetFields(current.timer);
    const state: PresetState = { ...presetState.get(), mode: modeFor(baseline), baseline, classified: true, provisional: fresh };
    return fresh ? [["settings", { ...current, timer: { ...current.timer, ...CALM_PATCH } }], [presetState.key, state]] : [[presetState.key, state]];
  });
  if (!committed || !presetState.get().classified) await commitStoreEntries(() => {
    const baseline = presetFields(settings.get().timer);
    return [[presetState.key, { ...presetState.get(), mode: modeFor(baseline), baseline, classified: true, provisional: false }]];
  });
}).catch(() => undefined); // Uncertain storage never authorizes a Calm write.
let presetQueue: Promise<unknown> = Promise.resolve();
export function applySupportPreset(mode: "Calm" | "Strong" | "Restore"): Promise<void> {
  const change = presetQueue.catch(() => undefined).then(async () => {
    await calmFoundationReady;
    if (storageMode() !== "indexeddb" || storeReadFailed("settings") || storeReadFailed(presetState.key)) throw new Error("Could not save a restore point. Your current setup is kept. Check storage and try again.");
    const before = presetFields(settings.get().timer);
    const target = mode === "Restore" ? presetState.get().snapshot : mode === "Calm" ? CALM_PATCH : STRONG_PATCH;
    if (!target) throw new Error("There is no saved setup to restore on this device.");
    if (mode !== "Restore" && !samePreset(before, target) && !presetState.get().snapshot) {
      const saved = await commitStoreEntries([[presetState.key, { ...presetState.get(), snapshot: before, snapshotMode: presetState.get().mode }]]);
      if (!saved || !presetState.get().snapshot) throw new Error("Restore choices changed while saving. Your current setup is kept. Try again.");
    }
    // Unrelated writes can land during either transaction. Rebase on their latest fields.
    // A change to any reminder field wins and aborts the preset operation.
    for (;;) {
      if (!samePreset(presetFields(settings.get().timer), before)) throw new Error("Reminder choices changed while saving. Your latest choices are kept. Try again.");
      const committed = await commitStoreEntries(() => {
        if (!samePreset(presetFields(settings.get().timer), before)) return [];
        const state = presetState.get();
        return [["settings", { ...settings.get(), timer: { ...settings.get().timer, ...target } }],
          [presetState.key, { ...state, mode: mode === "Restore" ? state.snapshotMode ?? modeFor(target) : mode, baseline: target, classified: true, provisional: false,
            ...(mode === "Restore" ? { snapshot: null, snapshotMode: null } : {}) }]];
      });
      if (committed && samePreset(presetFields(settings.get().timer), target)) break;
    }
  });
  presetQueue = change;
  return change;
}
export function supportPresetLabel() {
  const { mode, baseline } = presetState.get();
  const current = presetFields(settings.get().timer);
  const canonical = modeFor(current);
  if (canonical !== "Your setup") return canonical;
  if (baseline && ((mode === "Calm" && samePreset(baseline, CALM_PATCH)) || (mode === "Strong" && samePreset(baseline, STRONG_PATCH)))) return `${mode}, customised`;
  return "Your setup";
}
