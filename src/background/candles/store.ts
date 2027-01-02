import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Candle, Interval } from "../../shared/types/candles";
import { isCandle, mergeCandles } from "./check";
import type { Need } from "./plan";
import { periodEnd, periodStart } from "./time";

export type RecordKey = [
  instrumentId: string,
  interval: Interval,
  period: string,
];
export type CandleRecord = {
  key: RecordKey;
  candles: Candle[];
  /** True when the download started after the period had ended. */
  final: boolean;
  fetchedAt: number;
};
// Kept apart from the candles, so that reading a chart or measuring storage
// never has to rewrite or load the candles themselves.
type UsageRecord = { key: RecordKey; bytes: number; lastUsedAt: number };

interface Schema extends DBSchema {
  candles: { key: RecordKey; value: CandleRecord };
  usage: { key: RecordKey; value: UsageRecord };
}

// Chrome gives no size per record and compresses the data on disk. With
// 375,000 minute candles it used 40 bytes for each, so this is a little high.
const BYTES_PER_CANDLE = 45;
const BYTES_PER_RECORD = 200;
const TOUCH_AFTER_MS = 60_000;
const READ_BATCH = 500;

let dbPromise: Promise<IDBPDatabase<Schema>> | undefined;

function db(): Promise<IDBPDatabase<Schema>> {
  if (!dbPromise) {
    const opening = openDB<Schema>("lakshmi-candles", 1, {
      upgrade(database) {
        database.createObjectStore("candles", { keyPath: "key" });
        database.createObjectStore("usage", { keyPath: "key" });
      },
      terminated() {
        dbPromise = undefined;
      },
    });
    dbPromise = opening;
    opening.catch(() => {
      if (dbPromise === opening) {
        dbPromise = undefined;
      }
    });
  }
  return dbPromise;
}

/** Saved periods in the range. Damaged records are left out. */
export async function readRecords(
  instrumentId: string,
  interval: Interval,
  first: string,
  last: string,
  now: number,
): Promise<Map<string, CandleRecord>> {
  const database = await db();
  const found = new Map<string, CandleRecord>();
  const end: RecordKey = [instrumentId, interval, last];
  let range = IDBKeyRange.bound([instrumentId, interval, first], end);
  for (;;) {
    const keys = await database.getAllKeys("candles", range, READ_BATCH);
    const records = await database.getAll("candles", range, READ_BATCH);
    for (const record of records) {
      if (isGoodRecord(record, now)) {
        found.set(record.key[2], record);
      }
    }
    const lastKey = keys.at(-1);
    if (!lastKey || keys.length < READ_BATCH || lastKey[2] >= last) {
      return found;
    }
    range = IDBKeyRange.bound(lastKey, end, true);
  }
}

function isGoodRecord(record: CandleRecord, now: number): boolean {
  if (
    !Array.isArray(record.candles) ||
    typeof record.final !== "boolean" ||
    !Number.isFinite(record.fetchedAt) ||
    // Saved while the computer clock was wrong: `final` cannot be trusted.
    record.fetchedAt > now
  ) {
    return false;
  }
  const [, interval, period] = record.key;
  let previous = periodStart(interval, period) - 1;
  const end = periodEnd(interval, period);
  for (const candle of record.candles) {
    if (!isCandle(candle) || candle.time <= previous || candle.time >= end) {
      return false;
    }
    previous = candle.time;
  }
  return true;
}

/**
 * Saves downloaded periods in one transaction and returns the joined candles.
 * It never replaces newer data, and never saves only the end of a period.
 */
export async function savePeriods(
  instrumentId: string,
  interval: Interval,
  periods: { need: Need; candles: Candle[] }[],
  fetchedAt: number,
): Promise<void> {
  const database = await db();
  const tx = database.transaction(["candles", "usage"], "readwrite");
  const done = tx.done;
  void done.catch(() => undefined);
  try {
    for (const { need, candles } of periods) {
      const key: RecordKey = [instrumentId, interval, need.period];
      const saved = await tx.objectStore("candles").get(key);
      const good = saved && isGoodRecord(saved, Date.now()) ? saved : undefined;
      if (
        (good && good.fetchedAt > fetchedAt) ||
        // The saved start was cleared while the end was downloading.
        (need.base && !good) ||
        // An empty answer must not delete candles we already have.
        (good && good.candles.length > 0 && candles.length === 0)
      ) {
        continue;
      }
      const all =
        need.base && good ? mergeCandles(good.candles, candles) : candles;
      await tx.objectStore("candles").put({
        key,
        candles: all,
        final: fetchedAt >= periodEnd(interval, need.period),
        fetchedAt,
      });
      await tx.objectStore("usage").put({
        key,
        bytes: BYTES_PER_RECORD + all.length * BYTES_PER_CANDLE,
        lastUsedAt: Date.now(),
      });
    }
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The transaction has already stopped.
    }
    throw error;
  }
  await done;
}

export async function touchRecords(keys: RecordKey[]): Promise<void> {
  const tx = (await db()).transaction("usage", "readwrite");
  const now = Date.now();
  for (const key of keys) {
    const usage = await tx.store.get(key);
    if (usage && now - usage.lastUsedAt > TOUCH_AFTER_MS) {
      await tx.store.put({ ...usage, lastUsedAt: now });
    }
  }
  await tx.done;
}

export async function clearRecords(instrumentId?: string): Promise<void> {
  const tx = (await db()).transaction(["candles", "usage"], "readwrite");
  // In IndexedDB an array sorts after every string, so [id, []] is the end.
  const range =
    instrumentId === undefined
      ? undefined
      : IDBKeyRange.bound([instrumentId], [instrumentId, []]);
  for (const name of ["candles", "usage"] as const) {
    const store = tx.objectStore(name);
    await (range ? store.delete(range) : store.clear());
  }
  await tx.done;
}

export async function readStorageInfo(): Promise<{
  bytes: number;
  instruments: number;
}> {
  const all = await (await db()).getAll("usage");
  return {
    bytes: all.reduce((sum, usage) => sum + usage.bytes, 0),
    instruments: new Set(all.map((usage) => usage.key[0])).size,
  };
}

/** Removes the least recently used records until `limit` is kept. */
export async function trimRecords(
  limit: number,
  isInUse: (instrumentId: string, interval: Interval) => boolean,
): Promise<void> {
  const database = await db();
  const all = await database.getAll("usage");
  let bytes = all.reduce((sum, usage) => sum + usage.bytes, 0);
  if (bytes <= limit) {
    return;
  }
  const tx = database.transaction(["candles", "usage"], "readwrite");
  for (const usage of all.sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
    if (bytes <= limit) {
      break;
    }
    if (isInUse(usage.key[0], usage.key[1])) {
      continue;
    }
    await tx.objectStore("candles").delete(usage.key);
    await tx.objectStore("usage").delete(usage.key);
    bytes -= usage.bytes;
  }
  await tx.done;
}
