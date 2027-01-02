import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KiteApiError } from "../kite/errors";

const clientMocks = vi.hoisted(() => ({ getInstrumentsCsv: vi.fn() }));
vi.mock("../kite/client", () => clientMocks);
const authMocks = vi.hoisted(() => ({ getApiSession: vi.fn() }));
vi.mock("../auth", () => authMocks);

const HEADER =
  "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange";
const EQUITY = "1,1,RELIANCE,RELIANCE,0,,0,0.1,1,EQ,NSE,NSE";
const NFO_FUT = "1,1,NIFTY27JANFUT,NIFTY,0,2027-01-25,0,0.1,65,FUT,NFO-FUT,NFO";

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T04:30:00Z"));
  clientMocks.getInstrumentsCsv.mockReset();
  authMocks.getApiSession.mockReset();
  authMocks.getApiSession.mockResolvedValue({
    apiKey: "key",
    accessToken: "token",
    createdAt: 1,
  });
});

describe("instrument loader", () => {
  it("current data makes no Kite call after module reload", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-current");
    await store.saveExchange("NSE", "2027-01-02", [equity("RELIANCE", 1)], 0);
    vi.resetModules();
    const storeReload = await import("./store");
    await storeReload.setDatabaseNameForTests("oc05-current");
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "ready" },
    ]);
    expect(clientMocks.getInstrumentsCsv).not.toHaveBeenCalled();
  });

  it("current data ensure reads only meta", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-meta-only");
    await store.saveExchange("NSE", "2027-01-02", [equity("OLD", 1)], 0);
    const transaction = vi.spyOn(IDBDatabase.prototype, "transaction");
    const loader = await import("./loader");
    await loader.ensureInstruments(["NSE"]);
    expect(transaction).toHaveBeenCalledWith("meta", "readonly");
    expect(transaction).not.toHaveBeenCalledWith(
      ["meta", "lookups"],
      "readonly",
    );
    transaction.mockRestore();
  });

  it("data saved at 7 AM is used at 8:29 and downloaded at 8:30", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-day-switch");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    clientMocks.getInstrumentsCsv.mockResolvedValue(`${HEADER}\n${EQUITY}`);
    const loader = await import("./loader");
    vi.setSystemTime(new Date("2027-01-02T02:59:00Z"));
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "ready", dataDay: "2027-01-01" },
    ]);
    expect(clientMocks.getInstrumentsCsv).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2027-01-02T03:00:00Z"));
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "ready", dataDay: "2027-01-02" },
    ]);
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(1);
  });

  it("two calls at once make one download per exchange", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-shared");
    clientMocks.getInstrumentsCsv.mockResolvedValue(`${HEADER}\n${EQUITY}`);
    const loader = await import("./loader");
    const [a, b] = await Promise.all([
      loader.ensureInstruments(["NSE"]),
      loader.ensureInstruments(["NSE"]),
    ]);
    expect(a[0]?.state).toBe("ready");
    expect(b[0]?.state).toBe("ready");
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(1);
  });

  it("failed download keeps stale data with its date", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-stale");
    await store.saveExchange("NSE", "2027-01-01", [equity("RELIANCE", 1)], 0);
    clientMocks.getInstrumentsCsv.mockRejectedValue(new Error("blocked"));
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      {
        state: "stale",
        dataDay: "2027-01-01",
        problem: "download",
      },
    ]);
  });

  it("one failed exchange does not block another", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-independent");
    clientMocks.getInstrumentsCsv.mockImplementation(async (exchange) => {
      if (exchange === "NSE") {
        throw new Error("blocked");
      }
      return `${HEADER}\n${NFO_FUT}`;
    });
    const loader = await import("./loader");
    const statuses = await loader.ensureInstruments(["NSE", "NFO"]);
    expect(statuses.map((status) => status.state)).toEqual(["error", "ready"]);
  });

  it("60 second wait and a new login retries at once", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-cooldown");
    clientMocks.getInstrumentsCsv.mockRejectedValueOnce(new Error("blocked"));
    const loader = await import("./loader");
    await loader.ensureInstruments(["NSE"]);
    await loader.ensureInstruments(["NSE"]);
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(1);
    clientMocks.getInstrumentsCsv.mockRejectedValueOnce(
      new KiteApiError("notLoggedIn", "instruments", false),
    );
    authMocks.getApiSession.mockResolvedValue({
      apiKey: "key",
      accessToken: "newtoken",
      createdAt: 2,
    });

    await loader.ensureInstruments(["NSE"]);
    expect(clientMocks.getInstrumentsCsv).toHaveBeenCalledTimes(2);
  });

  it("empty file is badFile", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-empty");
    await store.saveExchange("NSE", "2027-01-01", [equity("RELIANCE", 1)], 0);
    clientMocks.getInstrumentsCsv.mockResolvedValue(`${HEADER}\n`);
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "stale", problem: "badFile" },
    ]);
  });

  it("far fewer rows are badFile", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-fewer");
    await store.saveExchange(
      "NSE",
      "2027-01-01",
      Array.from({ length: 100 }, (_, index) => equity(`T${index}`, index + 1)),
      0,
    );
    clientMocks.getInstrumentsCsv.mockResolvedValue(`${HEADER}\n${EQUITY}`);
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "stale", problem: "badFile" },
    ]);
  });

  it("too many bad rows are badFile", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-ratios");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    clientMocks.getInstrumentsCsv.mockResolvedValue(
      `${HEADER}\n${EQUITY}\nbad,3,BAD,BAD,0,,0,0.1,1,EQ,NSE,NSE`,
    );
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "stale", problem: "badFile" },
    ]);
  });
});

function equity(symbol: string, token: number) {
  return {
    id: `NSE:${symbol}`,
    token,
    exchange: "NSE" as const,
    symbol,
    name: symbol,
    segment: "NSE",
    type: "EQ" as const,
    expiry: null,
    strike: null,
    lotSize: 1,
    tickSize: 0.1,
  };
}
