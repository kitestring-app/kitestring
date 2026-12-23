import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const view = vi.hoisted(() => ({ hiddenTime: false, timeDescription: "24 minutes left", mode: "pomodoro", state: { segment: "focus", elapsedBefore: 0, boundary: null }, display: "24:55", running: true, progress: 0.1, total: 1500000, hardLocked: false }));
const store = vi.hoisted(() => ({ dash: "home", audio: { playing: false, available: false, label: "" } }));
const actions = vi.hoisted(() => ({ toggle: vi.fn(), skip: vi.fn() }));
const command = vi.hoisted(() => vi.fn());
vi.mock("../state/timer", () => ({ useTimerView: () => view, timerActions: actions }));
vi.mock("../audio/floatingControls", () => ({ audioRemote: { get: () => store.audio }, audioCommand: command }));
vi.mock("../lib/store", () => ({ useStore: (s: { get?: () => unknown }, select?: (v: unknown) => unknown) => s && "get" in s && !select ? s.get!() : select!({ dash: store.dash, timer: { mode: view.mode } }) }));
const task = vi.hoisted(() => ({ title: "" }));
vi.mock("../state/tasks", () => ({ tasks: {}, currentTask: () => task.title ? { title: task.title } : undefined }));
vi.mock("../state/settings", () => ({ settings: {}, settingsUpdate: vi.fn() }));
import { QuickIsland } from "./QuickIsland";
type Props = { children?: ReactNode; className?: string; "aria-label"?: string; disabled?: boolean; onClick?: () => void };
const elements = (node: ReactNode): ReactElement<Props>[] => Children.toArray(node).flatMap(c => isValidElement<Props>(c) ? [c, ...elements(c.props.children)] : []);
const labels = () => elements(QuickIsland({ onOpenSounds: vi.fn() })).filter(el => el.type === "button").map(el => el.props["aria-label"]);
beforeEach(() => { task.title = ""; store.dash = "home"; store.audio = { playing: false, available: false, label: "" }; view.running = true; view.hardLocked = false; vi.clearAllMocks(); });
afterEach(() => vi.unstubAllGlobals());

it("pauses and skips the running timer from Home in one tap", () => {
  const buttons = elements(QuickIsland({ onOpenSounds: vi.fn() })).filter(el => el.type === "button");
  expect(buttons.map(el => el.props["aria-label"])).toEqual(["Focus, 24 minutes left. Open Focus", "Pause timer · Space", "Skip to next · N", "Choose a task. Open Tasks"]);
  buttons[1].props.onClick!(); buttons[2].props.onClick!();
  expect(actions.toggle).toHaveBeenCalledOnce(); expect(actions.skip).toHaveBeenCalledOnce();
});
it("adds music play/pause with the track name, and keeps the timer on Focus too", () => {
  store.audio = { playing: true, available: true, label: "Rain + Café" };
  expect(labels()).toContain("Pause Rain + Café");
  store.dash = "focus";
  expect(labels()).toEqual(["Focus, 24 minutes left. Open Focus", "Pause timer · Space", "Skip to next · N", "Choose a task. Open Tasks", "Pause Rain + Café", "Rain + Café. Open Sounds & music"]);
  elements(QuickIsland({ onOpenSounds: vi.fn() })).find(el => el.props["aria-label"] === "Pause Rain + Café")!.props.onClick!();
  expect(command).toHaveBeenCalledWith({ action: "toggle" });
});
it("shows on Focus with nothing playing, and honours hard mode", () => {
  store.dash = "focus";
  expect(labels()).toEqual(["Focus, 24 minutes left. Open Focus", "Pause timer · Space", "Skip to next · N", "Choose a task. Open Tasks"]);
  store.dash = "home"; view.hardLocked = true;
  const buttons = elements(QuickIsland({ onOpenSounds: vi.fn() })).filter(el => el.type === "button");
  expect(buttons.filter(el => /Pause timer|Skip/.test(el.props["aria-label"] ?? "")).map(el => el.props.disabled)).toEqual([true, true]);
});

it("names the current task, and on a break shows it as up next", () => {
  task.title = "Write the report";
  const onOpenTasks = vi.fn();
  const find = () => elements(QuickIsland({ onOpenSounds: vi.fn(), onOpenTasks })).find(el => /Open Tasks/.test(el.props["aria-label"] ?? ""))!;
  expect(find().props["aria-label"]).toBe("Current task: Write the report. Open Tasks");
  view.state.segment = "short";
  expect(find().props.children).toBe("Next: Write the report");
  expect(find().props.className).not.toContain("island-extra");
  find().props.onClick!();
  expect(onOpenTasks).toHaveBeenCalledOnce();
  view.state.segment = "focus";
});

it("still lets a Hard-mode stopwatch be finished, as on Focus", () => {
  view.hardLocked = true; view.mode = "stopwatch"; (view as { total: number | null }).total = null;
  const finish = elements(QuickIsland({ onOpenSounds: vi.fn() })).find(el => el.props["aria-label"] === "Finish session · N")!;
  expect(finish.props.disabled).toBe(false);
  finish.props.onClick!();
  expect(actions.skip).toHaveBeenCalledOnce();
  view.mode = "pomodoro"; (view as { total: number | null }).total = 1500000;
});

it("shows the song with who plays it, and offers Next only for radio", () => {
  store.audio = { playing: true, available: true, label: "Chillsynth", kind: "radio", title: "Resonance", detail: "HOME · Chillsynth", art: "", hue: 266, glyph: "sparkles", next: true } as typeof store.audio;
  expect(labels()).toEqual(expect.arrayContaining(["Pause Chillsynth", "Resonance, HOME · Chillsynth. Open Sounds & music", "Next radio station"]));
  elements(QuickIsland({ onOpenSounds: vi.fn() })).find(el => el.props["aria-label"] === "Next radio station")!.props.onClick!();
  expect(command).toHaveBeenCalledWith({ action: "next" });
  store.audio = { playing: true, available: true, label: "Rain + Café", kind: "mix", title: "Rain + Café", detail: "2 layers · ambient mix", next: false } as typeof store.audio;
  expect(labels()).not.toContain("Next radio station");
  expect(labels()).toContain("Rain + Café, 2 layers · ambient mix. Open Sounds & music");
});
