import { CANDLE_STORAGE_LIMIT_BYTES } from "../../shared/config/candles";
import type { AppError } from "../../shared/messages";
import type {
  Candle,
  CandleRequest,
  CandleResult,
  Interval,
  TimeRange,
} from "../../shared/types/candles";
import type { Exchange } from "../../shared/types/instruments";
import { ensureInstruments, getById } from "../instruments";
import { istToday } from "../instruments/dataDay";
import { KiteApiError } from "../kite/errors";
import { RequestError } from "../pages/errors";
import {
  findOpenPart,
  finishedCount,
  leavePart,
  openPart,
  priceResetCount,
  runPart,
  type Part,
} from "./downloads";
import { historyError, listUnavailable, notListed } from "./errors";
import { findNeeds, planParts, usefulEnd, type Need } from "./plan";
import {
  clearRecords,
  readRecords,
  readStorageInfo,
  touchRecords,
  trimRecords,
  type CandleRecord,
} from "./store";
import { periodEnd, periodOf, periodsIn, periodStart } from "./time";
import { isInUse, seriesOf, startUse } from "./usage";

export type CandleOptions = {
  signal?: AbortSignal;
  onProgress?: (result: CandleResult) => void;
  /** Page that shows the candles. They are kept while that page is open. */
  pageId?: string;
};

const INTERVALS: Record<Interval, true> = {
  minute: true,
  "3minute": true,
  "5minute": true,
  "10minute": true,
  "15minute": true,
  "30minute": true,
  "60minute": true,
  day: true,
};
const PARTS_AT_ONCE = 3;
const MAX_FAILED_PARTS = 3;
const MAX_PRICE_RESETS = 2;
// After one of these, every other part would fail in the same way.
const STOP_CODES = new Set([
  "notLoggedIn",
  "tokenExpired",
  "permissionMissing",
  "cancelled",
]);

/**
 * Returns saved candles and downloads only what is missing or can still
 * change. Problems are reported in the result. It rejects only for a wrong
 * request, or with the code `cancelled` after an abort.
 */
export async function getCandles(
  request: CandleRequest,
  options: CandleOptions = {},
): Promise<CandleResult> {
  checkRequest(request);
  const { instrumentId, interval } = request;
  const { signal } = options;
  throwIfCancelled(signal);
  const endUse = startUse(seriesOf(instrumentId, interval), options.pageId);
  try {
    for (let attempt = 0; ; attempt += 1) {
      const resets = priceResetCount(instrumentId);
      const result = await load(request, options, attempt < MAX_PRICE_RESETS);
      throwIfCancelled(signal);
      if (
        result &&
        (priceResetCount(instrumentId) === resets ||
          attempt >= MAX_PRICE_RESETS)
      ) {
        return result;
      }
    }
  } finally {
    endUse();
  }
}

export async function clearCandles(instrumentId?: string): Promise<void> {
  await clearRecords(instrumentId);
}

export async function getCandleStorageInfo(): Promise<{
  bytes: number;
  instruments: number;
}> {
  return readStorageInfo();
}

/** Returns null when old prices were cleared and the work must start again. */
async function load(
  request: CandleRequest,
  { signal, onProgress }: CandleOptions,
  comparePrices: boolean,
): Promise<CandleResult | null> {
  const { instrumentId, interval } = request;
  const now = Date.now();
  const wanted = new Set(
    periodsIn(interval, request.from, usefulEnd(request.to, now)),
  );
  let saved = await readSaved(request, now);
  throwIfCancelled(signal);
  let needs = findNeeds(request, saved.records, now);

  const candles = new Map<string, Candle[]>();
  const open = new Map<string, Need>();
  let error: AppError | undefined;
  let cacheUsed = false;
  let networkUsed = false;
  const takeSaved = () => {
    candles.clear();
    open.clear();
    for (const period of wanted) {
      const record = saved.records.get(period);
      if (record) {
        candles.set(period, record.candles);
      }
    }
    for (const need of needs) {
      open.set(need.period, need);
    }
    // A saved day that is replaced in full does not count as used.
    cacheUsed = Array.from(candles.keys()).some(
      (period) => !open.has(period) || open.get(period)?.base,
    );
  };
  const result = (): CandleResult => {
    const missing = missingRanges(request, open);
    return {
      candles: joinCandles(request, wanted, candles),
      complete: missing.length === 0,
      source: !networkUsed ? "cache" : cacheUsed ? "mixed" : "network",
      missing,
      ...(error ? { error } : {}),
    };
  };
  const report = () => {
    if (!onProgress || signal?.aborted) {
      return;
    }
    try {
      onProgress(result());
    } catch {
      // A broken listener must not stop the download.
    }
  };
  takeSaved();
  keepFresh(request, saved.records, wanted);
  if (needs.length === 0) {
    return result();
  }
  if (Array.from(candles.values()).some((list) => list.length > 0)) {
    report();
  }

  let token: number;
  try {
    token = await untilCancelled(findToken(instrumentId), signal);
  } catch (caught) {
    throwIfCancelled(signal);
    error = historyError(caught);
    return result();
  }
  // Another caller may have finished a part since we read the storage. From
  // here to the loop below nothing waits, so no part can slip in between.
  while (saved.finished !== finishedCount(instrumentId, interval)) {
    saved = await readSaved(request, now);
    throwIfCancelled(signal);
    needs = findNeeds(request, saved.records, now);
    takeSaved();
  }

  const parts = new Set<Part>();
  const own = needs.filter((need) => {
    const part = findOpenPart(instrumentId, interval, need);
    if (part) {
      parts.add(part);
    }
    return !part;
  });
  for (const plan of planParts(
    interval,
    own,
    saved.records,
    comparePrices && /^(NSE|BSE):/.test(instrumentId),
  )) {
    parts.add(openPart(instrumentId, interval, plan));
  }
  for (const part of parts) {
    part.users += 1;
  }
  const waiting = Array.from(parts).sort((a, b) => b.plan.to - a.plan.to);

  let failed = 0;
  let stopped = false;
  let restart = false;
  const work = async () => {
    for (let part = waiting.shift(); part && !stopped; part = waiting.shift()) {
      const outcome = await untilCancelled(runPart(part, token), signal);
      if (outcome.kind === "pricesChanged") {
        restart = true;
        stopped = true;
        return;
      }
      if (outcome.kind === "failed") {
        error = outcome.error;
        failed += 1;
        stopped ||=
          failed >= MAX_FAILED_PARTS || STOP_CODES.has(outcome.error.code);
        continue;
      }
      networkUsed = true;
      error ??= outcome.error;
      for (const [period, list] of outcome.candles) {
        if (wanted.has(period)) {
          candles.set(period, list);
          if (!outcome.badPeriods.has(period)) {
            open.delete(period);
          }
        }
      }
      if (open.size > 0 && !restart) {
        report();
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: PARTS_AT_ONCE }, work));
  } finally {
    for (const part of parts) {
      leavePart(part);
    }
    void trimRecords(CANDLE_STORAGE_LIMIT_BYTES, isInUse).catch(
      () => undefined,
    );
  }
  return restart ? null : result();
}

async function readSaved(
  { instrumentId, interval, from, to }: CandleRequest,
  now: number,
): Promise<{ records: Map<string, CandleRecord>; finished: number }> {
  const finished = finishedCount(instrumentId, interval);
  let first = periodOf(interval, from);
  let last = periodOf(interval, Math.max(from, to - 1));
  if (interval === "day") {
    // The years next to the range are needed to compare prices.
    first = periodOf(interval, periodStart(interval, first) - 1);
    last = periodOf(interval, periodEnd(interval, last));
  }
  try {
    return {
      records: await readRecords(instrumentId, interval, first, last, now),
      finished,
    };
  } catch {
    // Broken storage must not stop a chart. Saving reports the problem.
    return { records: new Map(), finished };
  }
}

function keepFresh(
  { instrumentId, interval }: CandleRequest,
  records: Map<string, CandleRecord>,
  wanted: Set<string>,
): void {
  const used = Array.from(records.keys()).filter((period) =>
    wanted.has(period),
  );
  if (used.length > 0) {
    void touchRecords(
      used.map((period) => [instrumentId, interval, period]),
    ).catch(() => undefined);
  }
}

async function findToken(instrumentId: string): Promise<number> {
  const exchange = instrumentId.split(":")[0] as Exchange;
  const [status] = await ensureInstruments([exchange]);
  const instrument = await getById(instrumentId);
  const current = status?.state === "ready";
  // With an old list, the token of an expired contract can already belong to
  // a new one.
  const expired =
    !current && instrument?.expiry && instrument.expiry < istToday();
  if (instrument && !expired) {
    return instrument.token;
  }
  if (current || expired) {
    throw notListed;
  }
  throw status?.problem === "notLoggedIn"
    ? new KiteApiError("notLoggedIn", "historical", false)
    : listUnavailable;
}

function joinCandles(
  { from, to }: CandleRequest,
  wanted: Set<string>,
  candles: Map<string, Candle[]>,
): Candle[] {
  const joined: Candle[] = [];
  for (const period of wanted) {
    for (const candle of candles.get(period) ?? []) {
      if (candle.time >= from && candle.time < to) {
        joined.push(candle);
      }
    }
  }
  return joined;
}

function missingRanges(
  request: CandleRequest,
  open: Map<string, Need>,
): TimeRange[] {
  const ranges: TimeRange[] = [];
  for (const need of open.values()) {
    const from = Math.max(need.from, request.from);
    const to = Math.min(need.to, request.to);
    const last = ranges.at(-1);
    if (last && last.to === from) {
      last.to = to;
    } else if (from < to) {
      ranges.push({ from, to });
    }
  }
  return ranges;
}

function checkRequest(request: CandleRequest): void {
  const { instrumentId, interval, from, to } = request;
  if (
    !/^(NSE|NFO|BSE|BFO):./.test(instrumentId) ||
    !Object.hasOwn(INTERVALS, interval) ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    from >= to
  ) {
    throw new RequestError(
      "invalidInput",
      "The candle request was invalid.",
      false,
    );
  }
}

function cancelled(): KiteApiError {
  return new KiteApiError("cancelled", "historical", false);
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw cancelled();
  }
}

function untilCancelled<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  throwIfCancelled(signal);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener("abort", stop, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}
