import { expect, it } from "vitest";
import type { LoggedChunk } from "../state/stats";
import { calendarFile, focusEvents } from "./focusEvents";

const T = Date.UTC(2026, 11, 27, 9), MIN = 60_000;
const chunk = (patch: Partial<LoggedChunk>): LoggedChunk => ({ id: Math.random().toString(36), kind: "focus", segment: "focus", start: T, ms: 25 * MIN, completed: true, segId: "a", ...patch });
const tasks = [{ id: "t1", title: "Essay" }, { id: "t2", title: "Notes" }];

it("makes one event per finished block, named after its task", () => {
  expect(focusEvents([chunk({ taskId: "t1" }), chunk({ segId: "b", start: T + 60 * MIN }), chunk({ segId: "c", kind: "break" }), chunk({ segId: "d", completed: false })], tasks))
    .toEqual([{ id: "a", start: T, end: T + 25 * MIN, title: "Focus: Essay", completed: true }, { id: "b", start: T + 60 * MIN, end: T + 85 * MIN, title: "Focus", completed: true }]);
});

it("joins pieces of a block, but leaves a long pause out", () => {
  const pieces = [chunk({ ms: 10 * MIN, completed: false, taskId: "t1" }), chunk({ start: T + 11 * MIN, ms: 5 * MIN, completed: false, taskId: "t2" }), chunk({ start: T + 120 * MIN, ms: 10 * MIN, taskId: "t2" })];
  expect(focusEvents(pieces, tasks).map(e => [e.id, e.start - T, e.end - T, e.title])).toEqual([
    ["a", 0, 16 * MIN, "Focus: Essay, Notes"], ["a-2", 120 * MIN, 130 * MIN, "Focus: Notes"]]);
});

it("can include blocks that were cut short, hide names, and keep to a range", () => {
  const cut = [chunk({ completed: false, taskId: "t1" }), chunk({ segId: "b", start: T - 48 * 60 * MIN })];
  expect(focusEvents(cut, tasks, { finishedOnly: false, names: false, from: T })).toEqual([{ id: "a", start: T, end: T + 25 * MIN, title: "Focus", completed: false }]);
  expect(focusEvents([chunk({ ms: 20_000 }), chunk({ segId: "z", ms: 0 })], tasks)).toEqual([]);
});

it("writes a valid calendar file: UTC times, escaped text, CRLF and folded lines", () => {
  const title = `Focus: a,b;c\\d\nBEGIN:VEVENT ${"é🙂".repeat(30)}`;
  const file = calendarFile([{ id: "a", start: T, end: T + 25 * MIN, title, completed: true }]);
  expect(file).toContain("DTSTART:20261227T090000Z\r\nDTEND:20261227T092500Z\r\n");
  expect(file).toContain("UID:a@kitestring\r\n");
  expect(file.match(/^BEGIN:VEVENT/gm)).toHaveLength(1);
  expect(file.split("\r\n").every(line => new TextEncoder().encode(line).length <= 75 && !line.includes("\n"))).toBe(true);
  expect(file.replaceAll("\r\n ", "")).toContain(`SUMMARY:Focus: a\\,b\\;c\\\\d\\nBEGIN:VEVENT ${"é🙂".repeat(30)}`);
  expect(file.endsWith("END:VCALENDAR\r\n")).toBe(true);
});
