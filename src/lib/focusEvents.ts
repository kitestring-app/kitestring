import type { LoggedChunk } from "../state/stats";

/** One stretch of focus as a calendar shows it: the time actually worked, without the pauses. */
export interface FocusEvent { id: string; start: number; end: number; title: string; completed: boolean }

const JOIN_GAP = 2 * 60_000; // A shorter pause is not worth splitting the event for.
const SHORTEST = 60_000; // A minute is the least a calendar can show.

/**
 * Focus blocks as calendar events, oldest first. A block paused for longer than JOIN_GAP becomes one event per stretch.
 * The first stretch keeps the plain block id, so a later export of the same history matches it.
 */
export function focusEvents(
  chunks: readonly LoggedChunk[], taskList: readonly { id: string; title: string }[],
  { from = -Infinity, to = Infinity, finishedOnly = true, names = true, shortest = SHORTEST }: { from?: number; to?: number; finishedOnly?: boolean; names?: boolean; shortest?: number } = {},
): FocusEvent[] {
  const titles = new Map(taskList.map(task => [task.id, task.title.trim()]));
  const blocks = new Map<string, LoggedChunk[]>();
  for (const chunk of chunks) {
    if (chunk.kind !== "focus") continue;
    const id = chunk.segId ?? chunk.id;
    const block = blocks.get(id);
    if (block) block.push(chunk); else blocks.set(id, [chunk]);
  }
  const events: FocusEvent[] = [];
  for (const [id, block] of blocks) {
    const completed = block.some(chunk => chunk.completed);
    if (finishedOnly && !completed) continue;
    const stretches: { start: number; end: number; tasks: Set<string> }[] = [];
    for (const chunk of [...block].sort((a, b) => a.start - b.start)) {
      if (chunk.ms <= 0) continue;
      const end = chunk.start + chunk.ms, last = stretches.at(-1), name = names && chunk.taskId ? titles.get(chunk.taskId) : "";
      const current = last && chunk.start - last.end <= JOIN_GAP ? last : stretches[stretches.push({ start: chunk.start, end, tasks: new Set() }) - 1];
      current.end = Math.max(current.end, end);
      if (name) current.tasks.add(name);
    }
    stretches.filter(s => s.end - s.start >= shortest).forEach((s, i) => {
      if (s.end < from || s.start > to) return;
      events.push({ id: i ? `${id}-${i + 1}` : id, start: s.start, end: s.end, title: s.tasks.size ? `Focus: ${[...s.tasks].join(", ")}` : "Focus", completed });
    });
  }
  return events.sort((a, b) => a.start - b.start);
}

const stamp = (at: number) => new Date(at).toISOString().replace(/\.\d+/, "").replace(/[-:]/g, "");
const escapeText = (text: string) => text.replace(/[\\;,]/g, "\\$&").replace(/\r\n|[\r\n]/g, "\\n").replace(/\p{Cc}/gu, "");
/** RFC 5545: lines hold at most 75 bytes, and a longer one carries on after a space. Never splits a character. */
function fold(line: string): string {
  const encoder = new TextEncoder(), rows: string[] = [];
  let row = "", size = 0;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > 75) { rows.push(row); row = " "; size = 1; }
    row += char; size += bytes;
  }
  return [...rows, row].join("\r\n");
}

/** An .ics file. Ids stay the same between exports, so a calendar that matches them updates instead of doubling up. */
export function calendarFile(events: readonly FocusEvent[]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kitestring//Focus history//EN", "CALSCALE:GREGORIAN",
    ...events.flatMap(event => ["BEGIN:VEVENT", `UID:${escapeText(event.id)}@kitestring`, `DTSTAMP:${stamp(event.end)}`,
      `DTSTART:${stamp(event.start)}`, `DTEND:${stamp(event.end)}`, `SUMMARY:${escapeText(event.title)}`, "TRANSP:TRANSPARENT", "END:VEVENT"]),
    "END:VCALENDAR", ""].map(fold).join("\r\n");
}
