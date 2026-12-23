// Custom reminder text for the end of a focus block or a break. One line per boundary,
// shared by the web notification, the native Mac alert, the companion and the spoken reminder.
import { ALERT_TEXT, type AlertKind } from "./alertSynth";

export const ALERT_TEXT_MAX = 140;
/** The spoken line can carry a task name after the reminder, so it gets more room than custom text. */
export const SPOKEN_LINE_MAX = 300;

/** Default spoken reminder when no custom text is set. */
export const SPOKEN_REMINDER: Record<AlertKind, string> = {
  "focus-done": "Focus session done. Time for a break.",
  "break-over": "Break is over. Time to focus.",
};

/**
 * One plain line: control characters and line breaks become spaces, runs of spaces collapse,
 * a leading dash is dropped (native tools read "-x" as an option) and the length is capped.
 * Anything that is not a string becomes "", which means "use the default".
 */
export function cleanAlertText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const flat = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  // Count code points, not UTF-16 units, so an emoji at the limit is never cut in half.
  return Array.from(flat.replace(/^[-\s]+/, "")).slice(0, ALERT_TEXT_MAX).join("").trim();
}

interface CustomText { focusDoneText: string; breakOverText: string }

/** The cleaned custom text for this boundary, or "" when the default should be used. */
export const customAlertText = (timer: CustomText, kind: AlertKind) =>
  cleanAlertText(kind === "focus-done" ? timer.focusDoneText : timer.breakOverText);

interface NoticeTimer extends CustomText { mode: string; countdownRepeat: boolean }

/**
 * The notification title and default body for a boundary, shared by the page notification and the
 * native Mac alarm so both say the same thing. Countdown has no break, and Animedoro's break is an episode.
 * Custom reminder text, when set, still replaces the body.
 */
export function alertNotice(timer: NoticeTimer, kind: AlertKind): { title: string; body: string } {
  if (kind === "focus-done" && timer.mode === "countdown")
    return { title: "Countdown done", body: timer.countdownRepeat ? "Nice work. The next countdown starts now." : "Nice work. Start another when you're ready." };
  if (kind === "focus-done" && timer.mode === "animedoro") return { title: ALERT_TEXT[kind].title, body: "Focus done. Enjoy an episode." };
  return ALERT_TEXT[kind];
}

/** Default spoken reminder for this boundary, before any custom text. */
export function spokenReminder(timer: NoticeTimer, kind: AlertKind): string {
  if (kind === "focus-done" && timer.mode === "countdown") return timer.countdownRepeat ? "Countdown done. Starting again." : "Countdown done.";
  return SPOKEN_REMINDER[kind];
}

/** Spoken generic line: custom text or the default, then the current task. Shared by page speech and the Mac voice. */
export function genericSpokenLine(timer: NoticeTimer, kind: AlertKind, task?: string): string {
  const reminder = customAlertText(timer, kind) || spokenReminder(timer, kind);
  const next = cleanAlertText(task ?? "");
  return Array.from(reminder + (next ? ` Next up: ${next}` : "")).slice(0, SPOKEN_LINE_MAX).join("").trim();
}
