import type { Candle } from "../../shared/types/candles";
import type { KiteCandle } from "../kite/client";
import { parseKiteTime } from "./time";

export type ReadRows = {
  candles: Candle[];
  /** Times of rows that had a good time but impossible values. */
  badTimes: number[];
  /** True when a row's time could not be read, so its day is unknown. */
  unreadable: boolean;
};

export function readRows(rows: KiteCandle[], withOi: boolean): ReadRows {
  const byTime = new Map<number, Candle>();
  const badTimes: number[] = [];
  let unreadable = false;
  for (const row of rows) {
    const time = parseKiteTime(row.timestamp);
    if (time === null) {
      unreadable = true;
      continue;
    }
    const candle: Candle = {
      time,
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
      oi: withOi ? (row.oi ?? null) : null,
    };
    if (isCandle(candle)) {
      // Kite can repeat a row. The later one is the newer one.
      byTime.set(time, candle);
    } else {
      badTimes.push(time);
    }
  }
  return { candles: sorted(byTime), badTimes, unreadable };
}

// Open or close slightly outside high and low is kept: that is what the
// exchange data says, and we must not change or hide it.
export function isCandle(value: unknown): value is Candle {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candle = value as Record<keyof Candle, unknown>;
  return (
    Number.isSafeInteger(candle.time) &&
    isAmount(candle.open) &&
    isAmount(candle.high) &&
    isAmount(candle.low) &&
    isAmount(candle.close) &&
    isAmount(candle.volume) &&
    (candle.oi === null || isAmount(candle.oi)) &&
    (candle.high as number) >= (candle.low as number)
  );
}

function isAmount(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Joins two lists. A newer candle replaces an older one at the same time. */
export function mergeCandles(older: Candle[], newer: Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const candle of older) {
    byTime.set(candle.time, candle);
  }
  for (const candle of newer) {
    byTime.set(candle.time, candle);
  }
  return sorted(byTime);
}

function sorted(byTime: Map<number, Candle>): Candle[] {
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/** True when a settled candle now has other prices, as after a split. */
export function pricesChanged(saved: Candle[], fresh: Candle[]): boolean {
  const byTime = new Map(fresh.map((candle) => [candle.time, candle]));
  return saved.some((old) => {
    const now = byTime.get(old.time);
    return (
      now !== undefined &&
      (["open", "high", "low", "close"] as const).some(
        // Ignore rounding: more than one paisa and more than 0.1 percent.
        (field) =>
          Math.abs(now[field] - old[field]) >
          Math.max(0.011, old[field] * 0.001),
      )
    );
  });
}
