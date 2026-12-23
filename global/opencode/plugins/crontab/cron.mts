// cron.mts — the 5-field cron expression of Claude Code's CronCreate, in local time, with no I/O.
//
// Fields: minute hour day-of-month month day-of-week (0-7, 0 and 7 are Sunday). Each field takes `*`,
// a number, a range `a-b`, a step `*/n` or `a-b/n`, and comma lists of those. As in standard cron, when
// both day-of-month and day-of-week are restricted, a day matching EITHER of them matches.

interface Field { values: Set<number>; any: boolean }
export interface Cron { minute: Field; hour: Field; dom: Field; month: Field; dow: Field }

const LIMITS: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

function parseField(text: string, [low, high]: [number, number]): Field | null {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!match) return null;
    const from = match[1] === "*" ? low : Number(match[2]);
    const to = match[1] === "*" ? high : match[3] !== undefined ? Number(match[3]) : match[4] !== undefined ? high : from;
    const step = match[4] !== undefined ? Number(match[4]) : 1;
    if (from < low || to > high || from > to || step < 1) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return { values, any: text === "*" };
}

/** The parsed expression, or null when it is not a valid 5-field cron. */
export function parseCron(expression: unknown): Cron | null {
  if (typeof expression !== "string") return null;
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const fields = parts.map((part, index) => parseField(part, LIMITS[index]));
  if (fields.some((field) => field === null)) return null;
  const [minute, hour, dom, month, dow] = fields as Field[];
  if (dow.values.has(7)) dow.values.add(0);
  return { minute, hour, dom, month, dow };
}

/** Whether the local minute of `date` matches. */
export function matches(cron: Cron, date: Date): boolean {
  if (!cron.minute.values.has(date.getMinutes()) || !cron.hour.values.has(date.getHours())) return false;
  if (!cron.month.values.has(date.getMonth() + 1)) return false;
  const domOk = cron.dom.values.has(date.getDate());
  const dowOk = cron.dow.values.has(date.getDay());
  if (cron.dom.any || cron.dow.any) return domOk && dowOk;
  return domOk || dowOk;
}

/** Looking further back than this is pointless: a missed run is run once, not once per missed minute. */
const LOOK_BACK_MINUTES = 7 * 24 * 60;

/** Whether a matching minute fell after `since` and at or before `now` (both epoch ms). */
export function matchedBetween(cron: Cron, since: number, now: number): boolean {
  const start = Math.max(since, now - LOOK_BACK_MINUTES * 60_000);
  const cursor = new Date(now);
  cursor.setSeconds(0, 0);
  for (let steps = 0; cursor.getTime() > start && steps <= LOOK_BACK_MINUTES; steps += 1) {
    if (matches(cron, cursor)) return true;
    cursor.setMinutes(cursor.getMinutes() - 1);
  }
  return false;
}

/** The next matching minute after `now`, or null when none comes within a year. */
export function nextMatch(cron: Cron, now: number): number | null {
  const cursor = new Date(now);
  cursor.setSeconds(0, 0);
  for (let steps = 0; steps < 366 * 24 * 60; steps += 1) {
    cursor.setMinutes(cursor.getMinutes() + 1);
    if (matches(cron, cursor)) return cursor.getTime();
  }
  return null;
}
