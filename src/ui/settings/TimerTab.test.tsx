import { playStartChime } from "../../audio/startChime";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ALERT_SOUNDS } from "../../audio/alertSynth";
import { DEFAULT_SETTINGS, localPreferences, settings, sanitizeSettings, presetState, STRONG_PATCH } from "../../state/settings";
import { previewChime } from "../../audio/core";
import { testCompanion } from "../../audio/companion";
import { TimerTab } from "./TimerTab";

// Component tests use a single clock owner; follower delivery is covered separately.
vi.hoisted(() => { vi.stubGlobal("navigator", {}); });

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useState: (initial: unknown) => [initial === null ? true : initial, vi.fn()],
  useEffect: vi.fn(),
}));
vi.mock("../../audio/startChime", () => ({ playStartChime: vi.fn() }));
vi.mock("../../audio/core", () => ({ previewChime: vi.fn() }));
vi.mock("../../audio/companion", () => ({ companionAvailable: vi.fn(), testCompanion: vi.fn().mockResolvedValue(true) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

type Props = { children?: ReactNode; "aria-label"?: string; onClick?: () => void; id?: string; placeholder?: string; maxLength?: number; onChange?: (e: unknown) => void; onBlur?: (e: unknown) => void };
function elements(node: ReactNode): ReactElement<Props>[] {
  return Children.toArray(node).flatMap(child => isValidElement<Props>(child) ? [child, ...elements(child.props.children)] : []);
}

it.each(ALERT_SOUNDS)("the macOS test button uses the current %s selection", async (alertSound) => {
  await settings.ready;
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, focusDoneSound: alertSound, breakOverSound: alertSound, alertVolume: 0.35 } });
  vi.stubGlobal("window", {});
  const status = elements(TimerTab()).find(el => typeof el.type === "function" && el.type.name === "CompanionStatus")!;
  const tree = (status.type as (props: unknown) => ReactNode)(status.props);
  const button = elements(tree).find(el => el.type === "button" && el.props.children === "Test macOS alert")!;
  button.props.onClick!();
  expect(testCompanion).toHaveBeenCalledWith("break-over", 0.35, alertSound, undefined);
});

it("the macOS test button sends the custom break over text", async () => {
  await settings.ready;
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, alertVolume: 0.35, breakOverText: "Back to it." } });
  vi.stubGlobal("window", {});
  const status = elements(TimerTab()).find(el => typeof el.type === "function" && el.type.name === "CompanionStatus")!;
  const tree = (status.type as (props: unknown) => ReactNode)(status.props);
  elements(tree).find(el => el.type === "button" && el.props.children === "Test macOS alert")!.props.onClick!();
  expect(testCompanion).toHaveBeenLastCalledWith("break-over", 0.35, "signature", "Back to it.");
});

it("the two signature previews keep their phase and volume", async () => {
  await settings.ready;
  settings.set(DEFAULT_SETTINGS);
  const buttons = elements(TimerTab()).filter(el => el.type === "button");
  buttons.find(el => el.props["aria-label"] === "Preview focus done")!.props.onClick!();
  expect(previewChime).toHaveBeenLastCalledWith("signature", DEFAULT_SETTINGS.timer.alertVolume, "focus-done");
  buttons.find(el => el.props["aria-label"] === "Preview break over")!.props.onClick!();
  expect(previewChime).toHaveBeenLastCalledWith("signature", DEFAULT_SETTINGS.timer.alertVolume, "break-over");
});

it.each([false, true])("explains None and shows the notification settings hint only on Mac (%s)", async mac => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, focusDoneSound: "none", breakOverSound: "none" } });
  vi.stubGlobal("window", mac ? { desktop: {} } : {});
  let html = renderToStaticMarkup(<TimerTab />);
  expect(html).toContain("No sound will play when a segment ends.");
  expect(html.includes("macOS notifications follow System Settings &gt; Notifications &gt; Kitestring.")).toBe(mac);
  settings.set(DEFAULT_SETTINGS);
  html = renderToStaticMarkup(<TimerTab />);
  expect(html).not.toContain("No sound will play when a segment ends.");
});

it("keeps the legacy alertSound current and preserves None through an older-client round trip", async () => {
  await settings.ready; vi.stubGlobal("window", {}); settings.set(DEFAULT_SETTINGS);
  const choose = (label: string, value: string) => {
    const select = elements(TimerTab()).find(el => el.type === "select" && el.props["aria-label"] === label)!;
    (select.props as unknown as { onChange: (event: { target: { value: string } }) => void }).onChange({ target: { value } });
  };
  choose("Focus done", "wood");
  expect(settings.get().timer).toMatchObject({ focusDoneSound: "wood", breakOverSound: "signature", alertSound: "wood" });
  choose("Break over", "digital");
  expect(settings.get().timer.alertSound).toBe("wood");
  choose("Focus done", "none"); choose("Break over", "none");
  expect(settings.get().timer).toMatchObject({ focusDoneSound: "none", breakOverSound: "none", alertSound: "none" });
  const { focusDoneSound: _focus, breakOverSound: _break, ...legacy } = settings.get().timer;
  expect(sanitizeSettings({ timer: legacy }).timer).toMatchObject({ focusDoneSound: "none", breakOverSound: "none", alertSound: "none" });
});

it("2: Calm and Strong share one switch, the current preset is pressed, and Your setup explains the reset", async () => {
  await settings.ready; vi.stubGlobal("window", {});
  settings.set(DEFAULT_SETTINGS);
  presetState.set(state => ({ ...state, mode: "Strong", baseline: STRONG_PATCH }));
  const pressed = (tree: ReturnType<typeof TimerTab>, name: string) => (elements(tree).find(el => el.type === "button" && el.props.children === name)?.props as Record<string, unknown> | undefined)?.["aria-pressed"];
  expect(pressed(TimerTab(), "Strong")).toBe(true);
  expect(pressed(TimerTab(), "Calm")).toBe(false);
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, speak: false } });
  presetState.set(state => ({ ...state, mode: "Your setup", baseline: { ...STRONG_PATCH, speak: false } }));
  const tree = TimerTab();
  expect(elements(tree).some(el => el.type === "h3" && el.props.children === "Reminders")).toBe(true);
  expect(elements(tree).some(el => el.type === "b" && el.props.children === "Your setup")).toBe(true);
  expect(pressed(tree, "Strong")).toBe(false);
  expect(elements(tree).some(el => ([] as unknown[]).concat(el.props.children).some(c => typeof c === "string" && c.includes("Pick Calm or Strong to reset it")))).toBe(true);
});

it("keeps parking review timing in Timer Settings with all three device-only choices", async () => {
  const { parkingReview, chooseReviewBoundary } = await import("../../state/parkingReview");
  await parkingReview.ready;
  chooseReviewBoundary("never");
  const select = elements(TimerTab()).find(el => el.type === "select" && el.props["aria-label"] === "Review parked thoughts")!;
  expect(select).toBeDefined();
  const options = elements(select.props.children).filter(el => el.type === "option");
  expect(options.map(o => o.props.children)).toEqual(["Never automatically", "End of block", "End of session"]);
  (select.props as unknown as { onChange: (e: { target: { value: string } }) => void }).onChange({ target: { value: "session" } });
  expect(parkingReview.get().boundary).toBe("session");
});

it("start preview rechecks mute even when an older button handler is retained", async () => {
  await settings.ready; await localPreferences.ready; vi.stubGlobal("window", {});
  settings.set(DEFAULT_SETTINGS); localPreferences.set(s => ({ ...s, muted: false }));
  const button = elements(TimerTab()).find(el => el.props["aria-label"] === "Preview start chime")!;
  localPreferences.set(s => ({ ...s, muted: true }));
  button.props.onClick!(); expect(playStartChime).not.toHaveBeenCalled();
  localPreferences.set(s => ({ ...s, muted: false }));
  button.props.onClick!(); expect(playStartChime).toHaveBeenCalledWith("bubble", DEFAULT_SETTINGS.timer.alertVolume);
});

it("edits the focus done and break over reminder text", async () => {
  await settings.ready;
  settings.set(DEFAULT_SETTINGS);
  const inputs = elements(TimerTab()).filter(el => el.type === "input");
  const focus = inputs.find(el => el.props.id === "focus-done-text")!, rest = inputs.find(el => el.props.id === "break-over-text")!;
  expect(focus.props.placeholder).toBe("Focus session done. Time for a break.");
  expect(rest.props.placeholder).toBe("Break is over. Time to focus.");
  expect(focus.props.maxLength).toBe(140);
  focus.props.onChange!({ target: { value: "Stretch." } });
  rest.props.onChange!({ target: { value: "Back to it." } });
  expect(settings.get().timer.focusDoneText).toBe("Stretch.");
  expect(settings.get().timer.breakOverText).toBe("Back to it.");
  // Leaving the field shows the text that will actually be used.
  focus.props.onBlur!({ target: { value: "  -- Stretch,\n now  " } });
  rest.props.onBlur!({ target: { value: "-" } });
  expect(settings.get().timer.focusDoneText).toBe("Stretch, now");
  expect(settings.get().timer.breakOverText).toBe("");
});

it("features the 45 · 12 chess rhythm preset and applies the same lengths as the preset row", async () => {
  await settings.ready; vi.stubGlobal("window", {}); settings.set(DEFAULT_SETTINGS);
  const tree = TimerTab();
  const callout = elements(tree).find(el => el.props.id === "chess-rhythm")!;
  expect(callout).toBeDefined();
  expect((callout.props as Record<string, unknown>)["aria-label"]).toBe("Chess rhythm preset");
  expect(elements(tree).some(el => typeof el.props.children === "string" && el.props.children.includes("a steady board pace"))).toBe(true);
  const button = elements(tree).find(el => el.type === "button" && el.props.children === "Use 45 · 12")!;
  expect(button).toBeDefined();
  button.props.onClick!();
  expect(settings.get().timer.lengths).toMatchObject({ pomodoro: 45, short: 12, long: 25 });
  expect(settings.get().timer.longEvery).toBe(4);
  const pressed = (elements(TimerTab()).find(el => el.type === "button" && el.props.children === "Use 45 · 12")!.props as Record<string, unknown>)["aria-pressed"];
  expect(pressed).toBe(true);
});

it("the web app offers a test notification with the same wording a segment end uses; the Mac app keeps its own test", async () => {
  await settings.ready;
  settings.set({ ...DEFAULT_SETTINGS, timer: { ...DEFAULT_SETTINGS.timer, mode: "animedoro" } });
  const made: [string, NotificationOptions][] = [];
  const FakeNotification = Object.assign(function (this: unknown, title: string, options: NotificationOptions) { made.push([title, options]); },
    { permission: "granted" as NotificationPermission, requestPermission: vi.fn() });
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("window", {});
  const card = elements(TimerTab()).find(el => typeof el.type === "function" && el.type.name === "WebNotificationTest")!;
  const button = elements((card.type as (props: unknown) => ReactNode)(card.props)).find(el => el.type === "button")!;
  expect(button.props.children).toBe("Send a test notification");
  await button.props.onClick!();
  expect(made).toEqual([["Focus session done", expect.objectContaining({ body: "Focus done. Enjoy an episode.", silent: true })]]);
  FakeNotification.permission = "denied";
  await button.props.onClick!();
  expect(made).toHaveLength(1);
  vi.stubGlobal("window", { desktop: { testReminder: vi.fn(), armAlarm: vi.fn() } });
  expect(elements(TimerTab()).some(el => typeof el.type === "function" && el.type.name === "WebNotificationTest")).toBe(false);
});

it("the Kindle sync card shows only in the Mac app, with one status line and the choice", async () => {
  const { pixelSync } = await import("../../state/control");
  await settings.ready; await pixelSync.ready; settings.set(DEFAULT_SETTINGS);
  const card = () => elements(TimerTab()).find(el => typeof el.type === "function" && el.type.name === "PixelSyncCard");
  vi.stubGlobal("window", {});
  expect(card()).toBeUndefined();
  vi.stubGlobal("window", { desktop: { setPixelSync: vi.fn() } });
  const parts = () => { const el = card()!; return elements((el.type as (props: unknown) => ReactNode)(el.props)); };
  const toggle = () => parts().find(el => (el.props as { title?: string }).title === "Sync with Kindle (Quillperch)")!.props as { checked: boolean; onChange: (on: boolean) => void };
  expect(toggle().checked).toBe(false); // Not chosen, and the main process reports off.
  expect(parts().find(el => el.type === "p")!.props.children).toBe("Off");
  toggle().onChange(true);
  expect(pixelSync.get()).toEqual({ enabled: true });
  expect(toggle().checked).toBe(true);
});
