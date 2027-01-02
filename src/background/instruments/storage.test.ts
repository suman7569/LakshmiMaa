import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storeMocks = vi.hoisted(() => ({
  readMetaAndLookup: vi.fn(),
  readMeta: vi.fn(),
  saveExchange: vi.fn(),
}));
vi.mock("./store", () => storeMocks);
const clientMocks = vi.hoisted(() => ({
  getInstrumentsCsv: vi.fn(),
}));
vi.mock("../kite/client", () => clientMocks);
const authMocks = vi.hoisted(() => ({
  getApiSession: vi.fn(),
}));
vi.mock("../auth", () => authMocks);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T04:30:00Z"));
  storeMocks.readMetaAndLookup.mockReset();
  storeMocks.readMeta.mockReset();
  storeMocks.saveExchange.mockReset();
  clientMocks.getInstrumentsCsv.mockReset();
  authMocks.getApiSession.mockReset();
  storeMocks.readMetaAndLookup.mockResolvedValue({});
  storeMocks.readMeta.mockResolvedValue(undefined);
  authMocks.getApiSession.mockResolvedValue({
    apiKey: "key",
    accessToken: "token",
    createdAt: 1,
  });
});

describe("instrument storage failures", () => {
  it("reports storageFull for QuotaExceededError", async () => {
    clientMocks.getInstrumentsCsv.mockResolvedValue(
      "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange\n1,1,RELIANCE,RELIANCE,0,,0,0.1,1,EQ,NSE,NSE",
    );
    storeMocks.saveExchange.mockRejectedValue(
      new DOMException("full", "QuotaExceededError"),
    );
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "error", problem: "storageFull" },
    ]);
  });

  it("storageFull four calls make one download and original problem", async () => {
    clientMocks.getInstrumentsCsv.mockResolvedValue(
      "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange\n1,1,RELIANCE,RELIANCE,0,,0,0.1,1,EQ,NSE,NSE",
    );
    storeMocks.saveExchange.mockRejectedValue(
      new DOMException("full", "QuotaExceededError"),
    );
    const loader = await import("./loader");
    const statuses = [];
    for (let index = 0; index < 4; index += 1) {
      statuses.push(await loader.ensureInstruments(["NSE"]));
    }
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(1);
    expect(statuses.flat().map((status) => status.problem)).toEqual([
      "storageFull",
      "storageFull",
      "storageFull",
      "storageFull",
    ]);
  });

  it("storage failure original problem", async () => {
    clientMocks.getInstrumentsCsv.mockResolvedValue(
      "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange\n1,1,RELIANCE,RELIANCE,0,,0,0.1,1,EQ,NSE,NSE",
    );
    storeMocks.saveExchange.mockRejectedValue(
      new DOMException("storage", "UnknownError"),
    );
    const loader = await import("./loader");
    const first = await loader.ensureInstruments(["NSE"]);
    const second = await loader.ensureInstruments(["NSE"]);
    expect(first[0]?.problem).toBe("storage");
    expect(second[0]?.problem).toBe("storage");
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(1);
  });
});
