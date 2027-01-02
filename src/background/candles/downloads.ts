import { CANDLE_STORAGE_LIMIT_BYTES } from "../../shared/config/candles";
import type { AppError } from "../../shared/messages";
import type { Candle, Interval } from "../../shared/types/candles";
import { getHistorical } from "../kite/client";
import { mergeCandles, pricesChanged, readRows } from "./check";
import { badRows, historyError, isStorageFull, saveError } from "./errors";
import type { Need, PlannedPart } from "./plan";
import {
  clearRecords,
  readStorageInfo,
  savePeriods,
  trimRecords,
} from "./store";
import { periodOf, toKiteTime } from "./time";
import { isInUse, seriesOf } from "./usage";

export type PartResult =
  | {
      kind: "done";
      candles: Map<string, Candle[]>;
      badPeriods: Set<string>;
      error?: AppError;
    }
  | { kind: "failed"; error: AppError }
  /** Old prices were cleared. The caller must start again. */
  | { kind: "pricesChanged" };

/** One Kite request. Several callers can wait for the same part. */
export type Part = {
  instrumentId: string;
  interval: Interval;
  plan: PlannedPart;
  users: number;
  finished: boolean;
  controller: AbortController;
  result?: Promise<PartResult>;
};

const openParts = new Map<string, Set<Part>>();
const finishedParts = new Map<string, number>();
const priceResets = new Map<string, number>();

/** Changes when a part ends, so that a caller knows its read is too old. */
export function finishedCount(
  instrumentId: string,
  interval: Interval,
): number {
  return finishedParts.get(seriesOf(instrumentId, interval)) ?? 0;
}

export function priceResetCount(instrumentId: string): number {
  return priceResets.get(instrumentId) ?? 0;
}

export function findOpenPart(
  instrumentId: string,
  interval: Interval,
  need: Need,
): Part | undefined {
  for (const part of openParts.get(seriesOf(instrumentId, interval)) ?? []) {
    if (
      part.plan.needs.some(
        (open) =>
          open.period === need.period &&
          open.from <= need.from &&
          open.to >= need.to,
      )
    ) {
      return part;
    }
  }
  return undefined;
}

export function openPart(
  instrumentId: string,
  interval: Interval,
  plan: PlannedPart,
): Part {
  const part: Part = {
    instrumentId,
    interval,
    plan,
    users: 0,
    finished: false,
    controller: new AbortController(),
  };
  const series = seriesOf(instrumentId, interval);
  const list = openParts.get(series) ?? new Set<Part>();
  openParts.set(series, list);
  list.add(part);
  return part;
}

/** Starts the part, or joins it when another caller has started it. */
export function runPart(part: Part, token: number): Promise<PartResult> {
  part.result ??= download(part, token)
    .catch((error: unknown): PartResult => ({
      kind: "failed",
      error: historyError(error),
    }))
    .finally(() => close(part));
  return part.result;
}

/** The last caller that leaves an unfinished part also stops its request. */
export function leavePart(part: Part): void {
  part.users -= 1;
  if (part.users <= 0 && !part.finished) {
    part.controller.abort();
    close(part);
  }
}

function close(part: Part): void {
  if (part.finished) {
    return;
  }
  part.finished = true;
  const series = seriesOf(part.instrumentId, part.interval);
  const list = openParts.get(series);
  list?.delete(part);
  if (list?.size === 0) {
    openParts.delete(series);
  }
  finishedParts.set(series, (finishedParts.get(series) ?? 0) + 1);
}

async function download(part: Part, token: number): Promise<PartResult> {
  const { instrumentId, interval, plan } = part;
  const withOi = /^(NFO|BFO):/.test(instrumentId);
  // The start counts, not the end: a download that crosses midnight must not
  // make the old day final.
  const startedAt = Date.now();
  const rows = await getHistorical(
    {
      instrumentToken: String(token),
      interval,
      from: toKiteTime(plan.from),
      // Kite includes `to`, and our range does not.
      to: toKiteTime(plan.to - 1_000),
      ...(withOi ? { oi: true } : {}),
    },
    { signal: part.controller.signal },
  );
  const read = readRows(rows, withOi);
  if (pricesChanged(plan.compare, read.candles)) {
    await clearRecords(instrumentId);
    priceResets.set(instrumentId, priceResetCount(instrumentId) + 1);
    return { kind: "pricesChanged" };
  }

  const fresh = new Map<string, Candle[]>();
  for (const candle of read.candles) {
    const period = periodOf(interval, candle.time);
    const list = fresh.get(period) ?? [];
    fresh.set(period, list);
    list.push(candle);
  }
  const badPeriods = new Set(
    read.unreadable
      ? plan.needs.map((need) => need.period)
      : read.badTimes.map((time) => periodOf(interval, time)),
  );
  const periods = plan.needs.map((need) => ({
    need,
    candles: (fresh.get(need.period) ?? []).filter(
      (candle) => candle.time >= need.from && candle.time < need.to,
    ),
  }));
  // A day with a bad row is shown but not saved, so it is downloaded again.
  const problem = await save(
    instrumentId,
    interval,
    periods.filter(({ need }) => !badPeriods.has(need.period)),
    startedAt,
  );
  const hasBadPeriod = plan.needs.some((need) => badPeriods.has(need.period));
  const error = hasBadPeriod ? badRows : problem;
  return {
    kind: "done",
    candles: new Map(
      periods.map(({ need, candles }) => [
        need.period,
        need.base ? mergeCandles(need.base.candles, candles) : candles,
      ]),
    ),
    badPeriods,
    ...(error ? { error } : {}),
  };
}

async function save(
  instrumentId: string,
  interval: Interval,
  periods: { need: Need; candles: Candle[] }[],
  startedAt: number,
): Promise<AppError | undefined> {
  try {
    try {
      await savePeriods(instrumentId, interval, periods, startedAt);
    } catch (error) {
      if (!isStorageFull(error)) {
        throw error;
      }
      // The disk can be full below our own limit: make room and try once more.
      const { bytes } = await readStorageInfo();
      await trimRecords(
        Math.min(bytes, CANDLE_STORAGE_LIMIT_BYTES) * 0.75,
        isInUse,
      );
      await savePeriods(instrumentId, interval, periods, startedAt);
    }
    return undefined;
  } catch (error) {
    return saveError(error);
  }
}
