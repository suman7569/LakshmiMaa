import { beforeEach, describe, expect, it, vi } from "vitest";

const loaderMocks = vi.hoisted(() => ({
  ensureInstruments: vi.fn(),
}));
vi.mock("./loader", () => loaderMocks);
const storeMocks = vi.hoisted(() => ({
  readMeta: vi.fn(),
  readMetaAndLookup: vi.fn(),
  readMetaAndLookupCached: vi.fn(),
  readMetaAndGroups: vi.fn(),
}));
vi.mock("./store", () => storeMocks);

const lookup = {
  exchange: "NSE",
  version: "v1",
  symbols: "RELIANCE",
  symbolPositions: Int32Array.from([0, 8]),
  names: "RELIANCE",
  namePositions: Int32Array.from([0, 8]),
  lowerSymbols: "reliance",
  lowerNames: "reliance",
  tokens: Int32Array.from([10]),
  exchangeCodes: Uint8Array.from([0]),
  segmentCodes: Uint8Array.from([0]),
  typeCodes: Uint8Array.from([0]),
  expiryCodes: Uint8Array.from([0]),
  distinctExchanges: ["NSE"],
  distinctSegments: ["NSE"],
  distinctTypes: ["EQ"],
  distinctExpiries: [""],
  strikes: Float64Array.from([NaN]),
  lotSizes: Float64Array.from([1]),
  tickSizes: Float64Array.from([0.1]),
  idMap: { "NSE:RELIANCE": 0 },
  tokenMap: { "10": 0 },
  groups: [],
  count: 1,
};

beforeEach(() => {
  vi.resetModules();
  loaderMocks.ensureInstruments.mockReset();
  loaderMocks.ensureInstruments.mockResolvedValue([]);
  storeMocks.readMeta.mockReset();
  storeMocks.readMetaAndLookup.mockReset();
  storeMocks.readMetaAndLookupCached.mockReset();
  storeMocks.readMetaAndGroups.mockReset();
  storeMocks.readMeta.mockResolvedValue({
    exchange: "NSE",
    version: "v1",
    dataDay: "2027-01-02",
    count: 1,
    badRows: 0,
    savedAt: 1,
  });
  storeMocks.readMetaAndLookup.mockResolvedValue({
    meta: {
      exchange: "NSE",
      version: "v1",
      dataDay: "2027-01-02",
      count: 1,
      badRows: 0,
      savedAt: 1,
    },
    lookup,
  });
  storeMocks.readMetaAndLookupCached.mockImplementation(
    async (_exchange, cached) =>
      cached
        ? {
            meta: {
              exchange: "NSE",
              version: cached.version,
              dataDay: "2027-01-02",
              count: 1,
              badRows: 0,
              savedAt: 1,
            },
            lookup: cached.lookup,
          }
        : {
            meta: {
              exchange: "NSE",
              version: "v1",
              dataDay: "2027-01-02",
              count: 1,
              badRows: 0,
              savedAt: 1,
            },
            lookup,
          },
  );
});

describe("instrument database reads", () => {
  it("cached lookup reads meta once and lookup once", async () => {
    const lookups = await import("./lookups");
    await lookups.getById("NSE:RELIANCE");
    await lookups.getById("NSE:RELIANCE");
    expect(storeMocks.readMetaAndLookupCached).toHaveBeenCalledTimes(2);
  });

  it("new meta version replaces the cached lookup", async () => {
    const lookups = await import("./lookups");
    await lookups.getById("NSE:RELIANCE");
    storeMocks.readMeta.mockResolvedValue({
      exchange: "NSE",
      version: "v2",
      dataDay: "2027-01-03",
      count: 1,
      badRows: 0,
      savedAt: 2,
    });
    storeMocks.readMetaAndLookupCached.mockResolvedValue({
      meta: {
        exchange: "NSE",
        version: "v2",
        dataDay: "2027-01-03",
        count: 1,
        badRows: 0,
        savedAt: 2,
      },
      lookup: { ...lookup, version: "v2" },
    });
    await lookups.getById("NSE:RELIANCE");
    expect(storeMocks.readMetaAndLookupCached).toHaveBeenCalledTimes(2);
  });
});
