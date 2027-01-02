import { MAX_DAYS_PER_REQUEST } from "../../shared/config/candles";
import type {
  Candle,
  CandleRequest,
  Interval,
} from "../../shared/types/candles";
import type { CandleRecord } from "./store";
import {
  DAY_MS,
  periodEnd,
  periodsIn,
  periodStart,
  startOfIstDay,
} from "./time";

/** One saved period that is missing or can still change. */
export type Need = {
  period: string;
  from: number;
  to: number;
  /** Set when only the end of a saved period has to be read again. */
  base?: CandleRecord;
};

/** One Kite request. Needs are oldest first. */
export type PlannedPart = {
  from: number;
  to: number;
  needs: Need[];
  /** Settled saved candles in the same range, used to find price changes. */
  compare: Candle[];
};

// Daily parts get a few extra days on both sides to compare prices.
const COMPARE_REACH_DAYS = 15;

/** Nothing after today can exist yet. */
export function usefulEnd(to: number, now: number): number {
  return Math.min(to, startOfIstDay(now) + DAY_MS);
}

export function findNeeds(
  request: CandleRequest,
  records: Map<string, CandleRecord>,
  now: number,
): Need[] {
  const { interval } = request;
  const todayEnd = startOfIstDay(now) + DAY_MS;
  const needs: Need[] = [];
  for (const period of periodsIn(
    interval,
    request.from,
    usefulEnd(request.to, now),
  )) {
    const record = records.get(period);
    if (record?.final) {
      continue;
    }
    const start = periodStart(interval, period);
    const end = Math.min(periodEnd(interval, period), todayEnd);
    const whole: Need = { period, from: start, to: end };
    if (!record) {
      needs.push(whole);
      continue;
    }
    if (interval === "day") {
      // Days before the download day were already over when we saved them.
      if (Math.min(request.to, end) <= settledUntil(record)) {
        continue;
      }
    } else if (end !== todayEnd) {
      // Saved while that day was still running: read it once more in full.
      needs.push(whole);
      continue;
    }
    const last = record.candles.at(-2) ?? record.candles.at(-1);
    needs.push(last ? { ...whole, from: last.time, base: record } : whole);
  }
  return needs;
}

export function planParts(
  interval: Interval,
  needs: Need[],
  records: Map<string, CandleRecord>,
  comparePrices: boolean,
): PlannedPart[] {
  const maxDays =
    MAX_DAYS_PER_REQUEST[interval] -
    (interval === "day" ? 2 * (COMPARE_REACH_DAYS + 1) : 0);
  const parts: PlannedPart[] = [];
  let part: PlannedPart | undefined;
  for (const need of [...needs].reverse()) {
    const next = part?.needs[0];
    if (
      part &&
      next &&
      onlyEmptyBetween(interval, need, next, records) &&
      part.to - need.from <= maxDays * DAY_MS
    ) {
      // The part now covers all of `next`, so its saved start is not needed.
      part.needs[0] = {
        period: next.period,
        from: periodStart(interval, next.period),
        to: next.to,
      };
      part.needs.unshift(need);
      part.from = need.from;
    } else {
      part = { from: need.from, to: need.to, needs: [need], compare: [] };
      parts.push(part);
    }
  }
  if (interval === "day" && comparePrices) {
    for (const planned of parts) {
      addComparison(planned, records);
    }
  }
  return parts;
}

/** Saved weekends and holidays may sit inside one request. */
function onlyEmptyBetween(
  interval: Interval,
  older: Need,
  newer: Need,
  records: Map<string, CandleRecord>,
): boolean {
  return periodsIn(
    interval,
    periodEnd(interval, older.period),
    periodStart(interval, newer.period),
  ).every((period) => records.get(period)?.candles.length === 0);
}

function addComparison(
  part: PlannedPart,
  records: Map<string, CandleRecord>,
): void {
  const reach = COMPARE_REACH_DAYS * DAY_MS;
  const settled = Array.from(records.values())
    .flatMap((record) =>
      record.candles.filter((candle) => candle.time < settledUntil(record)),
    )
    .sort((a, b) => a.time - b.time);
  const before = settled.filter(
    (candle) => candle.time < part.from && candle.time >= part.from - reach,
  );
  const after = settled.filter(
    (candle) => candle.time >= part.to && candle.time < part.to + reach,
  );
  part.from = (before.at(-2) ?? before.at(-1))?.time ?? part.from;
  const lastAfter = after[1] ?? after[0];
  part.to = lastAfter ? lastAfter.time + DAY_MS : part.to;
  part.compare = settled.filter(
    (candle) => candle.time >= part.from && candle.time < part.to,
  );
}

function settledUntil(record: CandleRecord): number {
  return record.final ? Infinity : startOfIstDay(record.fetchedAt);
}
