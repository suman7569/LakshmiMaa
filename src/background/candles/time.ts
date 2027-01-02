import type { Interval } from "../../shared/types/candles";

// India has one time zone and no daylight saving, so plain UTC arithmetic is
// enough. Never use local Date methods here: the computer can be anywhere.
const IST_OFFSET = 5.5 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** IST date of a moment, for example 2026-12-31. */
export function istDay(time: number): string {
  return new Date(time + IST_OFFSET).toISOString().slice(0, 10);
}

/** Midnight IST at the start of the day that contains this moment. */
export function startOfIstDay(time: number): number {
  return Math.floor((time + IST_OFFSET) / DAY_MS) * DAY_MS - IST_OFFSET;
}

/** Saved period of a moment: an IST day, or an IST year for daily candles. */
export function periodOf(interval: Interval, time: number): string {
  const day = istDay(time);
  return interval === "day" ? day.slice(0, 4) : day;
}

export function periodStart(interval: Interval, period: string): number {
  const day = interval === "day" ? `${period}-01-01` : period;
  return Date.parse(`${day}T00:00:00Z`) - IST_OFFSET;
}

export function periodEnd(interval: Interval, period: string): number {
  return interval === "day"
    ? periodStart(interval, String(Number(period) + 1))
    : periodStart(interval, period) + DAY_MS;
}

/** All periods that touch the range, oldest first. `to` is not included. */
export function periodsIn(
  interval: Interval,
  from: number,
  to: number,
): string[] {
  const periods: string[] = [];
  let time = from;
  while (time < to) {
    const period = periodOf(interval, time);
    periods.push(period);
    time = periodEnd(interval, period);
  }
  return periods;
}

/** Kite query format, yyyy-mm-dd hh:mm:ss in IST. */
export function toKiteTime(time: number): string {
  return new Date(time + IST_OFFSET)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

/** Reads 2026-12-31T09:15:00+0530. Returns null when it is not a time. */
export function parseKiteTime(text: string): number | null {
  const match =
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})([+-]\d{2}):?(\d{2})$/.exec(text);
  if (!match) {
    return null;
  }
  const time = Date.parse(`${match[1]}${match[2]}:${match[3]}`);
  return Number.isNaN(time) ? null : time;
}
