import { expect, it, vi } from "vitest";
import type { LoggedChunk } from "./stats";
import { lastBlock } from "./blockReport";
vi.mock("../audio/core", () => ({ cancelAllChimes: vi.fn(), playTimerTick: vi.fn(), previewChime: vi.fn(), cancelChime: vi.fn(), cancelEnd: vi.fn(), releaseChime: vi.fn(), scheduleChime: vi.fn(), scheduleEnd: vi.fn(), watchAudioClock: vi.fn() }));

const MIN = 60_000, T = 1_800_000_000_000;
const chunk = (patch: Partial<LoggedChunk>): LoggedChunk => ({ id: "c", kind: "focus", segment: "focus", start: T, ms: 10 * MIN, completed: false, segId: "a", ...patch });
const tasks = [{ id: "t1", title: "Essay\nplan", done: false, createdAt: 0 }];

it("describes the newest block with its pauses and time away left out", () => {
  expect(lastBlock([], tasks)).toBeNull();
  expect(lastBlock([chunk({ segId: "old" }), chunk({ taskId: "t1" }), chunk({ start: T + 30 * MIN, ms: 5 * MIN, completed: true, taskId: "gone" }),
    chunk({ kind: "break", segment: "short", start: T + 40 * MIN, away: true })], tasks)).toEqual({
    segId: "a", segment: "focus", completed: true, ms: 15 * MIN, tasks: ["Essay plan"],
    stretches: [{ start: T, end: T + 10 * MIN }, { start: T + 30 * MIN, end: T + 35 * MIN }],
  });
});

it("ends when the work ended, even after a last stretch of seconds", () => {
  expect(lastBlock([chunk({}), chunk({ start: T + 15 * MIN, ms: 30_000, completed: true })], tasks)?.stretches.at(-1)).toEqual({ start: T + 15 * MIN, end: T + 15 * MIN + 30_000 });
});

it("covers breaks too", () => {
  expect(lastBlock([chunk({}), chunk({ segId: "b", kind: "break", segment: "short", completed: true })], tasks)).toMatchObject({ segId: "b", segment: "short", completed: true, stretches: [{ start: T, end: T + 10 * MIN }] });
});
