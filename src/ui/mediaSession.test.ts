import { beforeEach, expect, it, vi } from "vitest";
const view = vi.hoisted(() => ({ hiddenTime: false, display: "24:55", running: true, hardLocked: false, state: { segment: "focus" } }));
const audio = vi.hoisted(() => ({ value: { playing: false, available: false, label: "" } }));
const actions = vi.hoisted(() => ({ toggle: vi.fn(), skip: vi.fn() }));
const command = vi.hoisted(() => vi.fn());
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useEffect: (effect: () => unknown) => { effect(); }, useRef: (current: unknown) => ({ current }) }));
vi.mock("../state/timer", () => ({ useTimerView: () => view, timerActions: actions, timer: { get: () => ({ segment: "focus", startedAt: 1, elapsedBefore: 0 }) } }));
vi.mock("../audio/floatingControls", () => ({ audioRemote: {}, audioCommand: command }));
vi.mock("../lib/store", () => ({ useStore: () => audio.value }));
import { useMediaSession } from "./mediaSession";

const handlers = new Map<string, (() => void) | null>();
const session = { metadata: null as unknown, playbackState: "none", setActionHandler: (name: string, fn: (() => void) | null) => handlers.set(name, fn) };
beforeEach(() => {
  handlers.clear(); vi.clearAllMocks(); view.hardLocked = false; audio.value = { playing: false, available: false, label: "" };
  vi.stubGlobal("navigator", { mediaSession: session });
  vi.stubGlobal("MediaMetadata", class { init: object; constructor(init: object) { this.init = init; } });
});

it("media play/pause drives the timer when nothing is loaded, and Next skips the block", () => {
  useMediaSession();
  handlers.get("pause")!(); handlers.get("nexttrack")!();
  expect(actions.toggle).toHaveBeenCalledOnce(); expect(actions.skip).toHaveBeenCalledOnce();
  expect((session.metadata as { init: object }).init).toMatchObject({ title: "Focus · 24:55", artist: "Kitestring" });
  expect(session.playbackState).toBe("playing");
});
it("media play/pause drives the music when something is loaded, named in Now Playing", () => {
  audio.value = { playing: true, available: true, label: "Rain + Café" };
  useMediaSession();
  handlers.get("play")!();
  expect(command).toHaveBeenCalledWith({ action: "toggle" });
  expect(actions.toggle).not.toHaveBeenCalled();
  expect((session.metadata as { init: object }).init).toMatchObject({ title: "Rain + Café", artist: "Focus · 24:55" });
});
it("offers no Next while hard mode locks the block", () => {
  view.hardLocked = true;
  useMediaSession();
  expect(handlers.get("nexttrack")).toBeNull();
});
