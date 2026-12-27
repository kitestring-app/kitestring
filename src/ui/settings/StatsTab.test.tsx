import "fake-indexeddb/auto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addDays, byDay, chartBuckets, focusBetween, focusSplit, dayKey, focusRecordDays, focusRecords, startOfDay, stats } from "../../state/stats";
import { DEFAULT_SETTINGS, sanitizeSettings, settings } from "../../state/settings";
import { StatsTab } from "./StatsTab";
import { axisTicks } from "../stats/FocusCharts";
import { focusMinutesToday } from "../DailyGoal";
vi.hoisted(() => { vi.stubGlobal("navigator", {}); vi.stubGlobal("BroadcastChannel", undefined); });
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));
beforeEach(async () => { await import("../../lib/backup"); await (await import("../../lib/store")).flushReadyStores(); });
afterEach(() => { vi.useRealTimers(); });

it("records partial focus and task completions by local day and Monday week, without changing history", () => {
  const monday = startOfDay(new Date(2026, 9, 19).getTime());
  const data = { chunks: [{ id: "partial", kind: "focus" as const, segment: "focus" as const, start: monday, ms: 300000, completed: false }], tasksDone: [{ taskId: "a", at: addDays(monday, -1) }, { taskId: "b", at: monday }] };
  const before = structuredClone(data), days = byDay(data);
  expect(focusRecords(days, addDays(monday, -1), addDays(monday, 1), false).map(r => [r.focusMs, r.tasks])).toEqual([[0, 1], [300000, 1], [0, 0]]);
  expect(focusRecords(days, addDays(monday, -1), addDays(monday, 1), true).map(r => [r.focusMs, r.tasks])).toEqual([[0, 1], [300000, 1]]);
  expect(data).toEqual(before);
});
it("renders neutral empty records, with no score, streak or graded calendar", async () => {
  await stats.ready; stats.set({ chunks: [], tasksDone: [] });
  const html = renderToStaticMarkup(<StatsTab />);
  expect(html).toContain("No records yet.");
  expect(html).toContain("Time focused"); expect(html).toContain("Actions finished");
  expect(html).not.toMatch(/score|streak|stats-level|good|bad|story starts|first point/i);
});
it("keeps task-only history visible and excludes future records", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 27, 12));
  await stats.ready; stats.set({ chunks: [], tasksDone: [{ taskId: "now", at: Date.now() }, { taskId: "future", at: Date.now() + 1 }] });
  const html = renderToStaticMarkup(<StatsTab />);
  expect(html).not.toContain("No records"); expect(html).toContain("<td>1</td>");
});
it("shows today's slice of focus that began before midnight without an empty-period message", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 27, 0, 15));
  await stats.ready;
  stats.set({ chunks: [{ id: "midnight", kind: "focus", segment: "focus", start: new Date(2026, 9, 26, 23, 50).getTime(), ms: 25 * 60000, completed: true }], tasksDone: [] });
  const html = renderToStaticMarkup(<StatsTab />);
  expect(html).toContain("<td>15m</td>");
  expect(html).not.toContain("No records in this period.");
});
it("splits a completed 25-minute block at midnight without changing raw history or legacy buckets", () => {
  const start = new Date(2026, 9, 26, 23, 50).getTime(), end = new Date(2026, 9, 27, 0, 15).getTime();
  const data = { chunks: [{ id: "midnight", kind: "focus" as const, segment: "focus" as const, start, ms: end - start, completed: true }], tasksDone: [{ taskId: "done", at: end }] };
  const before = structuredClone(data), legacy = byDay(data);
  const records = focusRecords(focusRecordDays(data, end), start, end, false);
  expect(records.map(record => [record.focusMs, record.tasks])).toEqual([[10 * 60000, 0], [15 * 60000, 1]]);
  expect(records.reduce((sum, record) => sum + record.focusMs, 0)).toBe(end - start);
  expect(data).toEqual(before);
  expect(byDay(data)).toEqual(legacy);
  expect(legacy.get(dayKey(start))?.focusMs).toBe(25 * 60000);
});
it("splits a multi-day stopwatch into calendar days and Monday-based weeks", () => {
  const start = new Date(2026, 9, 17, 22).getTime(), end = new Date(2026, 9, 19, 2).getTime();
  const data = { chunks: [{ id: "stopwatch", kind: "focus" as const, segment: "focus" as const, start, ms: end - start, completed: false }], tasksDone: [] };
  const days = focusRecordDays(data, end);
  expect(focusRecords(days, start, end, false).map(record => record.focusMs / 3600000)).toEqual([2, 24, 2]);
  const weekly = focusRecords(days, start, end, true);
  expect(weekly.map(record => record.focusMs / 3600000)).toEqual([26, 2]);
  expect(weekly.reduce((sum, record) => sum + record.focusMs, 0)).toBe(end - start);
});
it.each([
  [2, 7, 23], // Spring forward: Sunday has 23 elapsed hours.
  [9, 31, 25], // Fall back: Sunday has 25 elapsed hours.
])("uses local midnights across the DST transition after month %s day %s", (month, date, hours) => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const start = new Date(2026, month, date, 22).getTime(), end = new Date(2026, month, date + 2, 2).getTime();
    const transitionDay = new Date(2026, month, date + 1).getTime();
    expect(addDays(transitionDay, 1) - transitionDay).toBe(hours * 3600000);
    const data = { chunks: [{ id: "dst", kind: "focus" as const, segment: "focus" as const, start, ms: end - start, completed: false }], tasksDone: [] };
    const days = focusRecordDays(data, end);
    const daily = focusRecords(days, start, end, false);
    expect(daily.map(record => record.focusMs / 3600000)).toEqual([2, hours, 2]);
    expect(daily.every(record => new Date(record.start).getHours() === 0)).toBe(true);
    expect(focusRecords(days, start, end, true).map(record => record.focusMs / 3600000)).toEqual([2 + hours, 2]);
    expect(daily.reduce((sum, record) => sum + record.focusMs, 0)).toBe(end - start);
  } finally { vi.unstubAllEnvs(); }
});
it("assigns a Sunday-to-Monday block to both weeks and keeps an exact-midnight end on Sunday", () => {
  const start = new Date(2026, 9, 18, 23, 50).getTime(), midnight = new Date(2026, 9, 19).getTime(), end = midnight + 15 * 60000;
  const data = { chunks: [{ id: "boundary", kind: "focus" as const, segment: "focus" as const, start, ms: end - start, completed: true }], tasksDone: [{ taskId: "monday", at: end }] };
  expect(focusRecords(focusRecordDays(data, end), start, end, true).map(record => [record.focusMs, record.tasks])).toEqual([[10 * 60000, 0], [15 * 60000, 1]]);
  const exact = { ...data, chunks: [{ ...data.chunks[0], ms: midnight - start }], tasksDone: [] };
  expect([...focusRecordDays(exact, end).keys()]).toEqual([dayKey(start)]);
});
it("excludes future credit and break time while keeping task-only days", () => {
  const at = new Date(2026, 9, 27, 12).getTime();
  const data = { chunks: [
    { id: "break", kind: "break" as const, segment: "short" as const, start: at - 60000, ms: 60000, completed: true },
    { id: "future", kind: "focus" as const, segment: "focus" as const, start: at + 1, ms: 60000, completed: true },
    { id: "zero", kind: "focus" as const, segment: "focus" as const, start: at, ms: 0, completed: true },
  ], tasksDone: [{ taskId: "done", at }, { taskId: "later", at: at + 1 }] };
  expect(focusRecords(focusRecordDays(data, at), at, at, false).map(record => [record.focusMs, record.tasks])).toEqual([[0, 1]]);
});
it("defaults old settings to visible stats and preserves the hide choice through settings backup", async () => {
  const b = await import("../../lib/backup"); await settings.ready;
  expect(sanitizeSettings({ extras: {} }).extras.hideStats).toBe(false);
  settings.set({ ...DEFAULT_SETTINGS, extras: { ...DEFAULT_SETTINGS.extras, hideStats: true } });
  const parsed = b.parseBackup(await b.createBackup({ sections: ["settings"] }));
  expect((parsed.data.settings as typeof DEFAULT_SETTINGS).extras.hideStats).toBe(true);
  settings.set(DEFAULT_SETTINGS); await b.restoreBackup(parsed, async () => ["sync-meta", {}]);
  expect(settings.get().extras.hideStats).toBe(true);
});

it("keeps charts and the daily goal off until chosen, and repairs saved values", () => {
  expect(DEFAULT_SETTINGS.extras).toMatchObject({ charts: false, dailyGoalMin: 0 });
  expect(sanitizeSettings({ extras: { charts: "yes", dailyGoalMin: 5000 } }).extras).toMatchObject({ charts: false, dailyGoalMin: 960 });
  expect(sanitizeSettings({ extras: { charts: true, dailyGoalMin: -3 } }).extras).toMatchObject({ charts: true, dailyGoalMin: 0 });
});
it("shows charts only when chosen, with the records table always there", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 9, 27, 12));
  await stats.ready;
  stats.set({ chunks: [{ id: "a", kind: "focus", segment: "focus", start: new Date(2026, 9, 27, 9).getTime(), ms: 25 * 60000, completed: true }], tasksDone: [] });
  settings.set(structuredClone(DEFAULT_SETTINGS));
  expect(renderToStaticMarkup(<StatsTab />)).not.toContain("Where the time went");
  settings.set({ ...DEFAULT_SETTINGS, extras: { ...DEFAULT_SETTINGS.extras, charts: true } });
  const html = renderToStaticMarkup(<StatsTab />);
  expect(html).toContain("Where the time went"); expect(html).toContain("stats-records");
  settings.set(structuredClone(DEFAULT_SETTINGS));
});
it("groups chart columns by day, then week, then month, and never loses time", () => {
  const to = new Date(2026, 9, 27, 12).getTime(), from = addDays(startOfDay(to), -900);
  const chunks = Array.from({ length: 901 }, (_, i) => ({ id: `${i}`, kind: "focus" as const, segment: "focus" as const, start: addDays(from, i) + 3600000, ms: 60000, completed: true }));
  const days = focusRecordDays({ chunks, tasksDone: [] }, to);
  for (const [back, unit, minutes] of [[29, "day", 30], [181, "week", 182], [900, "month", 901]] as const) {
    const chart = chartBuckets(days, addDays(startOfDay(to), -back), to, false);
    expect(chart.unit).toBe(unit);
    expect(chart.buckets.length).toBeLessThanOrEqual(62);
    expect(chart.buckets.reduce((sum, b) => sum + b.focusMs, 0)).toBe(minutes * 60000);
  }
});
it("splits time by list, colour and task, counting subtasks under their parent and adding up to the records", () => {
  const from = new Date(2026, 9, 27).getTime(), to = from + 86400000, focus = (id: string, taskId: string | undefined, minutes: number, start = from) =>
    ({ id, taskId, kind: "focus" as const, segment: "focus" as const, start, ms: minutes * 60000, completed: true });
  const data = { chunks: [focus("1", "sub", 10), focus("2", "parent", 5), focus("3", "plain", 7), focus("4", undefined, 3), focus("5", "gone", 2), focus("6", "parent", 20, from - 600000)], tasksDone: [] };
  const list = [{ id: "parent", title: "Report", list: "Work", color: "#aabbcc" }, { id: "sub", title: "Draft", parentId: "parent" }, { id: "plain", title: " " }];
  const split = (by: "list" | "colour" | "task") => focusSplit(data, list, from, to, by, hex => `name ${hex}`).map(r => [r.label, r.ms / 60000]);
  expect(split("list")).toEqual([["Work", 25], ["No list", 7], ["No task", 3], ["Deleted tasks", 2]]);
  expect(split("colour")).toEqual([["name #aabbcc", 25], ["No colour", 7], ["No task", 3], ["Deleted tasks", 2]]);
  expect(split("task")).toEqual([["Report", 25], ["Untitled task", 7], ["No task", 3], ["Deleted tasks", 2]]);
  expect(focusBetween(data, from, to)).toBe(37 * 60000);
});
it("folds a long tail of tasks into Other", () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, title: `T${i}` }));
  const chunks = many.map((t, i) => ({ id: t.id, taskId: t.id, kind: "focus" as const, segment: "focus" as const, start: 0, ms: (20 - i) * 60000, completed: true }));
  const rows = focusSplit({ chunks, tasksDone: [] }, many, 0, 1e9, "task", String);
  expect(rows).toHaveLength(9);
  expect(rows.at(-1)).toMatchObject({ label: "Other (4)", ms: (12 + 11 + 10 + 9) * 60000 });
});
it("puts round numbers on the axis", () => {
  const minutes = (max: number) => axisTicks(max * 60000).map(t => t / 60000);
  expect(minutes(0)).toEqual([0, 5]);
  expect(minutes(47)).toEqual([0, 15, 30, 45, 60]);
  expect(minutes(146)).toEqual([0, 60, 120, 180]);
  expect(axisTicks(90 * 3600000).length).toBeLessThanOrEqual(6);
});
it("counts the unrecorded part of a running block toward today, but nothing from before midnight", () => {
  const now = new Date(2026, 9, 27, 0, 10).getTime();
  expect(focusMinutesToday(20 * 60000, 5 * 60000, now)).toBe(25);
  expect(focusMinutesToday(0, 40 * 60000, now)).toBe(10);
  expect(focusMinutesToday(60000, -5000, now)).toBe(1);
});
