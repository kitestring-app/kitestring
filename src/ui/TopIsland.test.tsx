import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const view = vi.hoisted(() => ({ hiddenTime: false, timeDescription: "24 minutes left", state: { segment: "focus", boundary: null }, display: "24:55", running: true, elapsed: 5000, progress: 0.1, total: 1500000 as number | null, hardLocked: false }));
const hooks = vi.hoisted(() => ({ audio: { volume: 0.7, muted: false, playing: true, available: true, label: "Rain" } }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useEffect: () => {}, useLayoutEffect: () => {}, useRef: (current: unknown) => ({ current }), useState: () => [hooks.audio, vi.fn()] }));
vi.mock("../state/timer", () => ({ useTimerView: () => view, timerActions: {} }));
vi.mock("../lib/store", () => ({ useStore: (_s: unknown, select?: (v: unknown) => unknown) => select ? select({ timer: { mode: "pomodoro" }, extras: { reduceMotion: false } }) : undefined }));
vi.mock("../state/tasks", () => ({ tasks: {}, currentTask: () => ({ title: "Write the report" }) }));
vi.mock("../state/settings", () => ({ settings: {} }));
vi.mock("./Look", () => ({ useLook: () => {} }));
vi.mock("./MiniTimer", () => ({ useFloatingScheme: () => 0.9 }));
import { TopIsland } from "./TopIsland";
type Props = { children?: ReactNode; className?: string; "aria-label"?: string; disabled?: boolean; onClick?: () => void };
const OPEN = new Set(["WebPlayer", "IslandPlayer"]);
const elements = (node: ReactNode): ReactElement<Props>[] => Children.toArray(node).flatMap(c => !isValidElement<Props>(c) ? [] :
  typeof c.type === "function" && OPEN.has(c.type.name) ? elements((c.type as (p: Props) => ReactNode)(c.props)) : [c, ...elements(c.props.children)]);
const timerControl = vi.fn(), audioControl = vi.fn(), showMain = vi.fn();
beforeEach(() => { vi.clearAllMocks(); view.hardLocked = false; view.total = 1500000; vi.stubGlobal("window", { desktop: { timerControl, audioControl, showMain } }); });
afterEach(() => vi.unstubAllGlobals());

it("drives the timer and music through the bridge and opens Kitestring from the time and task", () => {
  const buttons = elements(TopIsland()).filter(el => el.type === "button");
  expect(buttons.map(el => el.props["aria-label"])).toEqual(["Focus, 24 minutes left. Open Kitestring", "Pause timer", "Skip to next", "Current task: Write the report. Open Kitestring",
    "Now playing: Rain. Open Kitestring", "Pause Rain", "Rain. Open Kitestring", "Mute", "Pause Rain"]);
  for (const b of buttons) b.props.onClick!();
  expect(timerControl.mock.calls).toEqual([["toggle"], ["skip"]]);
  expect(audioControl.mock.calls).toEqual([[{ action: "toggle" }], [{ action: "mute" }], [{ action: "toggle" }]]);
  expect(showMain).toHaveBeenCalledTimes(4);
});
it("locks pause and skip under hard mode, but a stopwatch can still be finished", () => {
  view.hardLocked = true;
  const find = (label: string) => elements(TopIsland()).find(el => el.props["aria-label"] === label)!;
  expect(find("Pause timer").props.disabled).toBe(true);
  expect(find("Skip to next").props.disabled).toBe(true);
  view.total = null;
  expect(find("Skip to next").props.disabled).toBe(false);
});

it("names the song and adds Next for radio, routed through the bridge", () => {
  const saved = { ...hooks.audio };
  Object.assign(hooks.audio, { label: "Chillsynth", kind: "radio", title: "Resonance", detail: "HOME · Chillsynth", hue: 266, glyph: "sparkles", next: true });
  try {
    const tree = elements(TopIsland());
    const next = tree.find(el => el.props["aria-label"] === "Next radio station")!;
    next.props.onClick!();
    expect(audioControl).toHaveBeenCalledExactlyOnceWith({ action: "next" });
    expect(tree.some(el => el.type === "b" && el.props.children === "Resonance")).toBe(true);
  } finally { for (const key of Object.keys(hooks.audio)) delete (hooks.audio as Record<string, unknown>)[key]; Object.assign(hooks.audio, saved); }
});
