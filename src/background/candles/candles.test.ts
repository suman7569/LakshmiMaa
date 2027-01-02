import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { openDB } from "idb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CandleRequest, CandleResult } from "../../shared/types/candles";
import { createFakeHistory, ist } from "../../test/fakeHistory";

const kite = vi.hoisted(() => ({ getHistorical: vi.fn() }));
const list = vi.hoisted(() => ({
  ensureInstruments: vi.fn(),
  getById: vi.fn(),
}));
const pages = vi.hoisted(() => ({ isPageOpen: vi.fn() }));
vi.mock("../kite/client", () => kite);
vi.mock("../instruments", () => list);
vi.mock("../pages/ports", () => pages);

const SHARE = "NSE:INFY";
const OPTION = "NFO:NIFTY26DEC26000CE";
let history: ReturnType<typeof createFakeHistory>;
let candles: typeof import("./index");
// Loaded with the worker, because instanceof needs the same class.
let KiteApiError: typeof import("../kite/errors").KiteApiError;

/** A new worker: nothing in memory, the same saved data. */
async function restart() {
  vi.resetModules();
  candles = await import("./index");
  ({ KiteApiError } = await import("../kite/errors"));
}

function at(text: string) {
  vi.setSystemTime(ist(text));
}

function ask(
  from: string,
  to: string,
  more: Partial<CandleRequest> = {},
): CandleRequest {
  return {
    instrumentId: SHARE,
    interval: "5minute",
    from: ist(from),
    to: ist(to),
    ...more,
  };
}

function asked(): string[] {
  return history.requests.map((request) => `${request.from} > ${request.to}`);
}

function expectSorted(result: CandleResult) {
  const times = result.candles.map((candle) => candle.time);
  expect(times).toEqual(Array.from(new Set(times)).sort((a, b) => a - b));
}

async function editSaved(
  key: [string, string, string],
  change: (record: Record<string, unknown>) => void,
) {
  const database = await openDB("lakshmi-candles");
  const record = await database.get("candles", key);
  change(record);
  await database.put("candles", record);
  database.close();
}

async function saved(key: [string, string, string]) {
  const database = await openDB("lakshmi-candles");
  const record = await database.get("candles", key);
  database.close();
  return record;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Friday, after the market.
  at("2026-12-18 18:00");
  globalThis.indexedDB = new IDBFactory();
  history = createFakeHistory();
  kite.getHistorical.mockReset().mockImplementation(history.getHistorical);
  list.ensureInstruments
    .mockReset()
    .mockResolvedValue([{ exchange: "NSE", state: "ready" }]);
  list.getById
    .mockReset()
    .mockImplementation(async (id: string) => ({ id, token: 408065 }));
  pages.isPageOpen.mockReset().mockReturnValue(false);
  await restart();
});

describe("first and repeated requests", () => {
  it("returns sorted candles that start at 9:15 AM IST", async () => {
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-16"));
    expect(result).toMatchObject({
      complete: true,
      source: "network",
      missing: [],
    });
    expect(result.error).toBeUndefined();
    expect(result.candles).toHaveLength(150);
    expect(result.candles[0]).toEqual({
      time: ist("2026-12-14 09:15"),
      open: 100,
      high: 102,
      low: 98,
      close: 101,
      volume: 10,
      oi: null,
    });
    expectSorted(result);
    expect(asked()).toEqual(["2026-12-14 00:00:00 > 2026-12-15 23:59:59"]);
  });

  it("uses only saved data for a completed range, also after a restart", async () => {
    const first = await candles.getCandles(ask("2026-12-07", "2026-12-16"));
    history.reset();
    list.getById.mockClear();
    await restart();
    const onProgress = vi.fn();
    const second = await candles.getCandles(ask("2026-12-07", "2026-12-16"), {
      onProgress,
    });
    expect(second.source).toBe("cache");
    expect(second.complete).toBe(true);
    expect(second.candles).toEqual(first.candles);
    expect(history.requests).toHaveLength(0);
    expect(list.getById).not.toHaveBeenCalled();
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("keeps the exact start and end of the range", async () => {
    const result = await candles.getCandles(
      ask("2026-12-14 09:20", "2026-12-14 09:30"),
    );
    expect(result.candles.map((candle) => candle.time)).toEqual([
      ist("2026-12-14 09:20"),
      ist("2026-12-14 09:25"),
    ]);
  });

  it("keeps the short last 60-minute candle and invents none", async () => {
    history.answer = async (rows) => rows.filter((_, index) => index !== 2);
    const result = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { interval: "60minute" }),
    );
    expect(result.candles).toHaveLength(6);
    expect(result.candles.at(-1)?.time).toBe(ist("2026-12-14 15:15"));
    expect(result.complete).toBe(true);
  });

  it("downloads only the missing dates when a range grows", async () => {
    await candles.getCandles(ask("2026-12-09", "2026-12-11"));
    history.reset();
    const result = await candles.getCandles(ask("2026-12-07", "2026-12-12"));
    expect(asked()).toEqual([
      "2026-12-11 00:00:00 > 2026-12-11 23:59:59",
      "2026-12-07 00:00:00 > 2026-12-08 23:59:59",
    ]);
    expect(result.source).toBe("mixed");
    expect(result.candles).toHaveLength(375);
    expectSorted(result);
  });

  it("fills a gap in the middle and shows saved data first", async () => {
    await candles.getCandles(ask("2026-12-07", "2026-12-08"));
    await candles.getCandles(ask("2026-12-09", "2026-12-10"));
    history.reset();
    const steps: CandleResult[] = [];
    const result = await candles.getCandles(ask("2026-12-07", "2026-12-10"), {
      onProgress: (step) => steps.push(step),
    });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      source: "cache",
      complete: false,
      missing: [{ from: ist("2026-12-08"), to: ist("2026-12-09") }],
    });
    expect(steps[0]?.candles).toHaveLength(150);
    expect(asked()).toEqual(["2026-12-08 00:00:00 > 2026-12-08 23:59:59"]);
    expect(result.candles).toHaveLength(225);
  });

  it("never asks for the future", async () => {
    const later = await candles.getCandles(ask("2026-12-21", "2026-12-25"));
    expect(later).toMatchObject({ candles: [], complete: true, missing: [] });
    await candles.getCandles(ask("2026-12-18", "2026-12-25"));
    expect(asked()).toEqual(["2026-12-18 00:00:00 > 2026-12-18 23:59:59"]);
  });

  it("asks for OI on NFO and BFO only", async () => {
    const option = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: OPTION }),
    );
    expect(history.requests[0]).toMatchObject({ oi: true });
    expect(option.candles[0]?.oi).toBe(500);
    await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(history.requests[1]).not.toHaveProperty("oi");
  });

  it("rejects a wrong request", async () => {
    for (const wrong of [
      ask("2026-12-15", "2026-12-15"),
      ask("2026-12-15", "2026-12-16", { instrumentId: "INFY" }),
      ask("2026-12-15", "2026-12-16", { interval: "2minute" as never }),
      { ...ask("2026-12-15", "2026-12-16"), to: NaN },
    ]) {
      await expect(candles.getCandles(wrong)).rejects.toMatchObject({
        code: "invalidInput",
      });
    }
    expect(history.requests).toHaveLength(0);
  });
});

describe("limits of Kite", () => {
  it.each([
    ["minute", 60],
    ["5minute", 100],
    ["15minute", 200],
    ["60minute", 400],
  ] as const)("%s: one request for %i days", async (interval, days) => {
    const to = ist("2026-12-15");
    const from = to - days * 86_400_000;
    const exact = await candles.getCandles({
      instrumentId: SHARE,
      interval,
      from,
      to,
    });
    expect(history.requests).toHaveLength(1);
    expect(exact.complete).toBe(true);

    await candles.clearCandles();
    history.reset();
    const over = await candles.getCandles({
      instrumentId: SHARE,
      interval,
      from: from - 86_400_000,
      to,
    });
    expect(history.requests).toHaveLength(2);
    // The newest part comes first.
    expect(history.requests[0]?.to).toBe("2026-12-14 23:59:59");
    expect(over.complete).toBe(true);
    expectSorted(over);
  });

  it("splits daily candles by full years inside 2,000 days", async () => {
    const result = await candles.getCandles(
      ask("2012-03-01", "2026-12-18", { interval: "day" }),
    );
    expect(result.complete).toBe(true);
    expectSorted(result);
    expect(history.requests.length).toBeLessThanOrEqual(4);
    for (const { from, to } of history.requests) {
      const days =
        (ist(to.slice(0, 10)) - ist(from.slice(0, 10))) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(2_000);
    }
  });

  it("shows the newest part first", async () => {
    const steps: CandleResult[] = [];
    await candles.getCandles(
      ask("2026-08-03", "2026-12-15", { interval: "minute" }),
      { onProgress: (step) => steps.push(step) },
    );
    expect(steps[0]?.candles.at(-1)?.time).toBe(ist("2026-12-14 15:29"));
    expect(steps[0]?.complete).toBe(false);
  });
});

describe("days without candles", () => {
  it("saves weekends and holidays and does not ask again", async () => {
    history.holidays.add("2026-12-10");
    await candles.getCandles(ask("2026-12-10", "2026-12-14"));
    await candles.getCandles(ask("2026-12-12", "2026-12-14"));
    const holiday = await candles.getCandles(ask("2026-12-10", "2026-12-11"));
    expect(holiday).toMatchObject({
      candles: [],
      complete: true,
      source: "cache",
    });
    expect(history.requests).toHaveLength(1);
  });

  it("joins missing days across a saved weekend", async () => {
    await candles.getCandles(ask("2026-12-12", "2026-12-14"));
    history.reset();
    await candles.getCandles(ask("2026-12-11", "2026-12-15"));
    expect(asked()).toEqual(["2026-12-11 00:00:00 > 2026-12-14 23:59:59"]);
  });

  it("returns a special weekend session", async () => {
    history.openWeekends.add("2026-12-13");
    const result = await candles.getCandles(ask("2026-12-12", "2026-12-14"));
    expect(result.candles).toHaveLength(75);
  });

  it("does not save a failed day as empty", async () => {
    history.answer = async () => {
      throw new KiteApiError("kiteDown", "historical", true);
    };
    const failed = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(failed).toMatchObject({
      complete: false,
      candles: [],
      error: { code: "kiteDown", retryable: true },
      missing: [{ from: ist("2026-12-14"), to: ist("2026-12-15") }],
    });
    history.answer = async (rows) => rows;
    const again = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(again.candles).toHaveLength(75);
  });

  it("does not replace saved candles with an empty answer", async () => {
    at("2026-12-17 11:00");
    await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    at("2026-12-18 11:00");
    history.answer = async () => [];
    await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    const record = await saved([SHARE, "5minute", "2026-12-17"]);
    expect(record.candles.length).toBeGreaterThan(0);
    expect(record.final).toBe(false);
  });
});

describe("today", () => {
  it("reads again from the last two candles and replaces them", async () => {
    at("2026-12-18 10:02");
    const first = await candles.getCandles(ask("2026-12-17", "2026-12-19"));
    expect(first.candles.at(-1)?.time).toBe(ist("2026-12-18 10:00"));
    history.reset();
    history.price = () => 110;
    at("2026-12-18 10:11");
    const second = await candles.getCandles(ask("2026-12-17", "2026-12-19"));
    expect(asked()).toEqual(["2026-12-18 09:55:00 > 2026-12-18 23:59:59"]);
    expect(second.source).toBe("mixed");
    expect(second.complete).toBe(true);
    const open = (time: string) =>
      second.candles.find((candle) => candle.time === ist(time))?.open;
    expect(open("2026-12-18 09:50")).toBe(100);
    expect(open("2026-12-18 09:55")).toBe(110);
    expect(open("2026-12-18 10:10")).toBe(110);
    expectSorted(second);
  });

  it("downloads the day once more the next day, then never again", async () => {
    at("2026-12-17 10:00");
    await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    expect((await saved([SHARE, "5minute", "2026-12-17"])).final).toBe(false);
    at("2026-12-18 08:00");
    history.reset();
    const next = await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    expect(asked()).toEqual(["2026-12-17 00:00:00 > 2026-12-17 23:59:59"]);
    expect(next.candles).toHaveLength(75);
    expect(next.source).toBe("network");
    await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    expect(history.requests).toHaveLength(1);
    expect((await saved([SHARE, "5minute", "2026-12-17"])).final).toBe(true);
  });

  it("does not make a day final when the download crosses midnight", async () => {
    at("2026-12-17 23:59");
    history.answer = async (rows) => {
      at("2026-12-18 00:01");
      return rows;
    };
    await candles.getCandles(ask("2026-12-17", "2026-12-18"));
    expect((await saved([SHARE, "5minute", "2026-12-17"])).final).toBe(false);
  });

  it("returns today's saved candles when the refresh fails", async () => {
    at("2026-12-18 10:02");
    await candles.getCandles(ask("2026-12-18", "2026-12-19"));
    history.answer = async () => {
      throw new KiteApiError("network", "historical", true);
    };
    const result = await candles.getCandles(ask("2026-12-18", "2026-12-19"));
    expect(result.candles).toHaveLength(10);
    expect(result).toMatchObject({
      complete: false,
      source: "cache",
      missing: [{ from: ist("2026-12-18 09:55"), to: ist("2026-12-19") }],
    });
  });
});

describe("daily candles", () => {
  it("does not download finished days of this year again", async () => {
    await candles.getCandles(
      ask("2026-06-01", "2026-12-18", { interval: "day" }),
    );
    expect(history.requests).toHaveLength(1);
    const again = await candles.getCandles(
      ask("2026-02-01", "2026-12-18", { interval: "day" }),
    );
    expect(history.requests).toHaveLength(1);
    expect(again.source).toBe("cache");
  });

  it("adds the days since the last download", async () => {
    at("2026-12-10 11:00");
    await candles.getCandles(
      ask("2026-11-01", "2026-12-11", { interval: "day" }),
    );
    at("2026-12-18 11:00");
    history.reset();
    const result = await candles.getCandles(
      ask("2026-11-01", "2026-12-19", { interval: "day" }),
    );
    expect(history.requests).toHaveLength(1);
    expect(history.requests[0]?.from.slice(0, 7)).toBe("2026-12");
    expect(result.candles.at(-1)?.time).toBe(ist("2026-12-18"));
    expectSorted(result);
  });

  it("makes last year final in the new year", async () => {
    await candles.getCandles(
      ask("2026-11-01", "2026-12-19", { interval: "day" }),
    );
    at("2027-01-04 08:00");
    history.reset();
    await candles.getCandles(
      ask("2026-11-01", "2027-01-01", { interval: "day" }),
    );
    expect(history.requests).toHaveLength(1);
    await candles.getCandles(
      ask("2026-11-01", "2027-01-01", { interval: "day" }),
    );
    expect(history.requests).toHaveLength(1);
  });

  it.each([
    ["the same year", "2026-12-10 11:00", "2026-12-18 11:00", "2026-01-01"],
    ["a new year", "2027-01-01 11:00", "2027-02-10 11:00", "2026-01-01"],
  ])(
    "clears the share after a split in %s",
    async (_name, before, after, from) => {
      history.price = () => 200;
      at(before);
      await candles.getCandles(ask("2026-12-01", "2026-12-03"));
      await candles.getCandles({
        ...ask(from, "2026-01-02", { interval: "day" }),
        to: Date.now(),
      });
      await candles.getCandles(
        ask("2026-12-01", "2026-12-03", { instrumentId: "NSE:TCS" }),
      );
      history.price = () => 100;
      at(after);
      const result = await candles.getCandles({
        ...ask(from, "2026-01-02", { interval: "day" }),
        to: Date.now(),
      });
      expect(result.complete).toBe(true);
      expect(new Set(result.candles.map((candle) => candle.open))).toEqual(
        new Set([100]),
      );
      // The old intraday candles of this share are gone, others are not.
      expect(await saved([SHARE, "5minute", "2026-12-01"])).toBeUndefined();
      expect(await saved(["NSE:TCS", "5minute", "2026-12-01"])).toBeDefined();
    },
  );

  it("finds a split when only an older year is added", async () => {
    history.price = () => 200;
    at("2026-12-10 11:00");
    await candles.getCandles(
      ask("2026-01-01", "2026-03-01", { interval: "day" }),
    );
    history.price = () => 100;
    at("2026-12-18 11:00");
    const result = await candles.getCandles(
      ask("2025-01-01", "2026-03-01", { interval: "day" }),
    );
    expect(result.complete).toBe(true);
    expect(new Set(result.candles.map((candle) => candle.open))).toEqual(
      new Set([100]),
    );
  });

  it("does not clear anything when today's candle moves", async () => {
    at("2026-12-18 11:00");
    await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    const day = ask("2026-12-01", "2026-12-19", { interval: "day" });
    await candles.getCandles(day);
    history.price = (name) => (name === "2026-12-18" ? 120 : 100);
    const result = await candles.getCandles(day);
    expect(result.candles.at(-1)?.open).toBe(120);
    expect(await saved([SHARE, "5minute", "2026-12-14"])).toBeDefined();
  });
});

describe("contracts", () => {
  it("does not mix an old and a new contract with the same token", async () => {
    history.price = () => 50;
    const old = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: "NFO:OLD" }),
    );
    history.price = () => 900;
    const fresh = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: "NFO:NEW" }),
    );
    expect(old.candles[0]?.open).toBe(50);
    expect(fresh.candles[0]?.open).toBe(900);
    const oldAgain = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: "NFO:OLD" }),
    );
    expect(oldAgain.candles[0]?.open).toBe(50);
  });

  it("returns saved data of an expired contract and explains the rest", async () => {
    await candles.getCandles(
      ask("2026-12-14", "2026-12-16", { instrumentId: OPTION }),
    );
    history.reset();
    list.getById.mockResolvedValue(null);
    const all = await candles.getCandles(
      ask("2026-12-14", "2026-12-16", { instrumentId: OPTION }),
    );
    expect(all.complete).toBe(true);
    const more = await candles.getCandles(
      ask("2026-12-14", "2026-12-18", { instrumentId: OPTION }),
    );
    expect(more.candles).toHaveLength(150);
    expect(more).toMatchObject({
      complete: false,
      error: { code: "instrumentNotListed" },
      missing: [{ from: ist("2026-12-16"), to: ist("2026-12-18") }],
    });
    expect(history.requests).toHaveLength(0);
  });

  it("does not use an expired token from an old instrument list", async () => {
    list.ensureInstruments.mockResolvedValue([
      { exchange: "NFO", state: "stale", problem: "download" },
    ]);
    list.getById.mockResolvedValue({ token: 1, expiry: "2026-12-17" });
    const result = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: OPTION }),
    );
    expect(result.error?.code).toBe("instrumentNotListed");
    expect(history.requests).toHaveLength(0);
  });

  it.each([
    ["notLoggedIn", "notLoggedIn"],
    ["download", "instrumentList"],
  ])("explains a missing list: %s", async (problem, code) => {
    list.ensureInstruments.mockResolvedValue([
      { exchange: "NSE", state: "error", problem },
    ]);
    list.getById.mockResolvedValue(null);
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(result.error?.code).toBe(code);
    expect(result.complete).toBe(false);
  });
});

describe("failures", () => {
  it("returns good parts when one part fails", async () => {
    history.answer = async (rows, request) => {
      if (request.to.startsWith("2026-12-14")) {
        return rows;
      }
      throw new KiteApiError("timeout", "historical", true);
    };
    const request = ask("2026-08-17", "2026-12-15", { interval: "minute" });
    const result = await candles.getCandles(request);
    expect(history.requests).toHaveLength(2);
    expect(result.error?.code).toBe("timeout");
    expect(result.missing).toEqual([
      { from: request.from, to: ist("2026-10-16") },
    ]);
    expect(result.candles.length).toBeGreaterThan(1_000);
    // Only the failed part is downloaded next time.
    history.answer = async (rows) => rows;
    history.reset();
    const again = await candles.getCandles(request);
    expect(history.requests).toHaveLength(1);
    expect(again.complete).toBe(true);
  });

  it("explains a plan without historical data and stops asking", async () => {
    history.answer = async () => {
      throw new KiteApiError("permissionMissing", "historical", false, 403);
    };
    const result = await candles.getCandles(
      ask("2024-01-01", "2026-12-15", { interval: "minute" }),
    );
    expect(result.error).toEqual({
      code: "permissionMissing",
      message: "Your Kite Connect plan does not include historical data.",
      retryable: false,
    });
    expect(history.requests.length).toBeLessThanOrEqual(3);
  });

  it("returns good rows, but does not save a day with a bad one", async () => {
    history.answer = async (rows) =>
      rows.map((row, index) => (index === 3 ? { ...row, high: 1 } : row));
    const request = ask("2026-12-14", "2026-12-16");
    const result = await candles.getCandles(request);
    expect(result.candles).toHaveLength(149);
    expect(result).toMatchObject({
      complete: false,
      error: { code: "badResponse" },
      missing: [{ from: ist("2026-12-14"), to: ist("2026-12-15") }],
    });
    history.answer = async (rows) => rows;
    history.reset();
    expect((await candles.getCandles(request)).candles).toHaveLength(150);
    expect(asked()).toEqual(["2026-12-14 00:00:00 > 2026-12-14 23:59:59"]);
  });

  it("sorts rows and keeps one of two equal times", async () => {
    history.answer = async (rows) => [
      ...[...rows].reverse(),
      { ...rows[0]!, close: 99 },
    ];
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(result.candles).toHaveLength(75);
    expect(result.candles[0]?.close).toBe(99);
    expectSorted(result);
  });

  it("does not save a day when a time cannot be read", async () => {
    history.answer = async (rows) => [
      ...rows,
      { ...rows[0]!, timestamp: "soon" },
    ];
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(result.complete).toBe(false);
    expect(await saved([SHARE, "5minute", "2026-12-14"])).toBeUndefined();
  });

  it.each([
    [
      "a candle without a price",
      (record: Record<string, unknown>) => {
        (record.candles as { open: unknown }[])[4]!.open = "x";
      },
    ],
    [
      "no candle list",
      (record: Record<string, unknown>) => {
        delete record.candles;
      },
    ],
    [
      "a download time in the future",
      (record: Record<string, unknown>) => {
        record.fetchedAt = Date.now() + 1_000;
      },
    ],
  ])("downloads a damaged record again: %s", async (_name, damage) => {
    await candles.getCandles(ask("2026-12-14", "2026-12-16"));
    await editSaved([SHARE, "5minute", "2026-12-14"], damage);
    history.reset();
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-16"));
    expect(asked()).toEqual(["2026-12-14 00:00:00 > 2026-12-14 23:59:59"]);
    expect(result.candles).toHaveLength(150);
    expect(result.complete).toBe(true);
  });

  it("still returns candles when the storage cannot be opened", async () => {
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("broken", "UnknownError");
    });
    await restart();
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    expect(result.candles).toHaveLength(75);
    expect(result).toMatchObject({
      complete: true,
      error: { code: "storage" },
    });
  });

  it("makes room and saves again when the disk is full", async () => {
    await candles.getCandles(ask("2026-12-07", "2026-12-12"));
    at("2026-12-18 19:00");
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    const result = await candles.getCandles(
      ask("2026-12-14", "2026-12-15", { instrumentId: "NSE:TCS" }),
    );
    put.mockRestore();
    expect(result.error).toBeUndefined();
    expect(await saved(["NSE:TCS", "5minute", "2026-12-14"])).toBeDefined();
    expect(await saved([SHARE, "5minute", "2026-12-07"])).toBeUndefined();
    expect(await saved([SHARE, "5minute", "2026-12-11"])).toBeDefined();
  });

  it("returns candles and a message when the disk stays full", async () => {
    await candles.getCandleStorageInfo();
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });
    const result = await candles.getCandles(ask("2026-12-14", "2026-12-15"));
    put.mockRestore();
    expect(result.candles).toHaveLength(75);
    expect(result.error?.code).toBe("storageFull");
  });
});

describe("shared requests and cancel", () => {
  function hold() {
    const waiting: (() => void)[] = [];
    const signals: AbortSignal[] = [];
    history.answer = (rows, _request, signal) =>
      new Promise((resolve, reject) => {
        signals.push(signal!);
        signal?.addEventListener("abort", () =>
          reject(new KiteApiError("cancelled", "historical", false)),
        );
        waiting.push(() => resolve(rows));
      });
    return {
      signals,
      count: (value: number) =>
        vi.waitFor(() => expect(waiting).toHaveLength(value)),
      release: () => waiting.splice(0).forEach((next) => next()),
    };
  }

  it("downloads overlapping ranges of two screens once", async () => {
    const gate = hold();
    const one = candles.getCandles(ask("2026-12-07", "2026-12-10"));
    const two = candles.getCandles(ask("2026-12-09", "2026-12-12"));
    await gate.count(2);
    expect(asked().sort()).toEqual([
      "2026-12-07 00:00:00 > 2026-12-09 23:59:59",
      "2026-12-10 00:00:00 > 2026-12-11 23:59:59",
    ]);
    gate.release();
    expect((await one).candles).toHaveLength(225);
    expect((await two).candles).toHaveLength(225);
    expect((await two).complete).toBe(true);
  });

  it("does nothing when it is cancelled before the start", async () => {
    await expect(
      candles.getCandles(ask("2026-12-07", "2026-12-10"), {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(history.requests).toHaveLength(0);
  });

  it("stops waiting requests and reports nothing after a cancel", async () => {
    const gate = hold();
    const controller = new AbortController();
    const onProgress = vi.fn();
    const old = candles.getCandles(
      ask("2024-01-01", "2026-12-10", { interval: "minute" }),
      { signal: controller.signal, onProgress },
    );
    await gate.count(3);
    controller.abort();
    await expect(old).rejects.toMatchObject({ code: "cancelled" });
    expect(gate.signals.every((signal) => signal.aborted)).toBe(true);
    gate.release();
    history.answer = async (rows) => rows;
    const fresh = await candles.getCandles(
      ask("2026-12-07", "2026-12-08", { instrumentId: "NSE:TCS" }),
    );
    expect(fresh.complete).toBe(true);
    expect(history.requests).toHaveLength(4);
    expect(onProgress).not.toHaveBeenCalled();
  });

  it("keeps a shared request alive for the other screen", async () => {
    const gate = hold();
    const controller = new AbortController();
    const request = ask("2026-12-07", "2026-12-10");
    const one = candles.getCandles(request, { signal: controller.signal });
    const two = candles.getCandles(request);
    await gate.count(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(one).rejects.toMatchObject({ code: "cancelled" });
    expect(gate.signals[0]?.aborted).toBe(false);
    gate.release();
    expect((await two).complete).toBe(true);
    expect(history.requests).toHaveLength(1);
  });

  it("ignores a cancel after the end", async () => {
    const controller = new AbortController();
    const request = ask("2026-12-07", "2026-12-10");
    await candles.getCandles(request, { signal: controller.signal });
    controller.abort();
    const again = await candles.getCandles(request);
    expect(again).toMatchObject({ source: "cache", complete: true });
  });

  it("reuses saved parts when the worker stopped halfway", async () => {
    const request = ask("2026-08-17", "2026-12-15", { interval: "minute" });
    history.answer = (rows, { to }) =>
      to.startsWith("2026-12-14")
        ? Promise.resolve(rows)
        : new Promise(() => {});
    const saw = new Promise<void>((resolve) => {
      void candles.getCandles(request, { onProgress: () => resolve() });
    });
    await saw;
    history.answer = async (rows) => rows;
    history.reset();
    await restart();
    const result = await candles.getCandles(request);
    expect(asked()).toEqual(["2026-08-17 00:00:00 > 2026-10-15 23:59:59"]);
    expect(result.complete).toBe(true);
  });

  it("does not save half a day when storage is cleared meanwhile", async () => {
    at("2026-12-18 10:02");
    const request = ask("2026-12-18", "2026-12-19");
    await candles.getCandles(request);
    const gate = hold();
    const refresh = candles.getCandles(request);
    await gate.count(1);
    await candles.clearCandles();
    gate.release();
    expect((await refresh).candles).toHaveLength(10);
    expect(await saved([SHARE, "5minute", "2026-12-18"])).toBeUndefined();
  });

  it("is not stopped by a broken progress listener", async () => {
    const result = await candles.getCandles(
      ask("2026-08-17", "2026-12-15", { interval: "minute" }),
      {
        onProgress: () => {
          throw new Error("page bug");
        },
      },
    );
    expect(result.complete).toBe(true);
  });
});

describe("storage", () => {
  it("counts and clears one instrument or all", async () => {
    await candles.getCandles(ask("2026-12-14", "2026-12-16"));
    await candles.getCandles(
      ask("2026-12-14", "2026-12-16", { instrumentId: "NSE:INFYBEES" }),
    );
    const both = await candles.getCandleStorageInfo();
    expect(both.instruments).toBe(2);
    expect(both.bytes).toBeGreaterThan(10_000);
    await candles.clearCandles(SHARE);
    expect((await candles.getCandleStorageInfo()).instruments).toBe(1);
    expect(
      await saved(["NSE:INFYBEES", "5minute", "2026-12-14"]),
    ).toBeDefined();
    await candles.clearCandles();
    expect(await candles.getCandleStorageInfo()).toEqual({
      bytes: 0,
      instruments: 0,
    });
  });

  it("removes the least recently used first, but not for an open page", async () => {
    const day = (instrumentId: string) =>
      ask("2026-12-14", "2026-12-15", { instrumentId });
    pages.isPageOpen.mockImplementation((id: string) => id === "open");
    at("2026-12-18 12:00");
    await candles.getCandles(day("NSE:OPEN"), { pageId: "open" });
    await candles.getCandles(day("NSE:CLOSED"), { pageId: "closed" });
    at("2026-12-18 12:10");
    await candles.getCandles(day("NSE:NEWER"));
    await candles.getCandles(day("NSE:USED"));
    at("2026-12-18 12:20");
    await candles.getCandles(day("NSE:CLOSED"));
    const store = await import("./store");
    const { isInUse } = await import("./usage");
    await vi.waitFor(async () => {
      const database = await openDB("lakshmi-candles");
      const usage = await database.get("usage", [
        "NSE:CLOSED",
        "5minute",
        "2026-12-14",
      ]);
      database.close();
      expect(usage.lastUsedAt).toBeGreaterThanOrEqual(ist("2026-12-18 12:20"));
    });
    const { bytes } = await candles.getCandleStorageInfo();
    await store.trimRecords(bytes / 2, isInUse);
    const left = await Promise.all(
      ["OPEN", "CLOSED", "NEWER", "USED"].map((name) =>
        saved([`NSE:${name}`, "5minute", "2026-12-14"]),
      ),
    );
    expect(left.map(Boolean)).toEqual([true, true, false, false]);
  });

  it("reads more saved days than one batch", async () => {
    const request = ask("2024-06-03", "2026-12-15", { interval: "60minute" });
    const first = await candles.getCandles(request);
    await restart();
    const again = await candles.getCandles(request);
    expect(again.source).toBe("cache");
    expect(again.candles).toEqual(first.candles);
  });
});
