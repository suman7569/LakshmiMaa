import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storeMocks = vi.hoisted(() => ({
  readMetaAndLookup: vi.fn(),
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
  storeMocks.readMetaAndLookup.mockReset();
  storeMocks.saveExchange.mockReset();
  clientMocks.getInstrumentsCsv.mockReset();
  authMocks.getApiSession.mockReset();
  storeMocks.readMetaAndLookup.mockResolvedValue({});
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
});
