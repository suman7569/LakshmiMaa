import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Instrument } from "../../shared/types/instruments";

const clientMocks = vi.hoisted(() => ({
  getInstrumentsCsv: vi.fn(),
}));
vi.mock("../kite/client", () => clientMocks);

function instrument(
  exchange: "NSE" | "NFO" | "BSE" | "BFO",
  symbol: string,
  token: number,
  type: Instrument["type"],
  name = symbol,
  expiry: string | null = null,
  strike: number | null = null,
  lotSize = 1,
): Instrument {
  return {
    id: `${exchange}:${symbol}`,
    token,
    exchange,
    symbol,
    name,
    segment:
      type === "CE" || type === "PE"
        ? exchange === "NFO"
          ? "NFO-OPT"
          : "BFO-OPT"
        : type === "FUT"
          ? exchange === "NFO"
            ? "NFO-FUT"
            : "BFO-FUT"
          : exchange,
    type,
    expiry,
    strike,
    lotSize,
    tickSize: 0.05,
  };
}

beforeEach(() => {
  vi.resetModules();
  clientMocks.getInstrumentsCsv.mockReset();
});

describe("instrument lookups", () => {
  it("chain, expiries, underlyings, search and token/id lookups", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-lookups");
    const today = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    const yesterday = new Date(
      Date.now() + 5.5 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000,
    )
      .toISOString()
      .slice(0, 10);
    const nse = [
      instrument("NSE", "NIFTY 50", 50, "INDEX", "NIFTY 50"),
      instrument("NSE", "RELIANCE", 10, "EQ", "RELIANCE INDUSTRIES"),
    ];
    const nfo = [
      instrument(
        "NFO",
        "NIFTY2710512425CE",
        100,
        "CE",
        "NIFTY",
        today,
        1242.5,
        65,
      ),
      instrument(
        "NFO",
        "NIFTY2710525300PE",
        101,
        "PE",
        "NIFTY",
        today,
        1242.5,
        65,
      ),
      instrument(
        "NFO",
        "NIFTY2710525400CE",
        102,
        "CE",
        "NIFTY",
        today,
        25400,
        65,
      ),
      instrument(
        "NFO",
        "NIFTY2710525300CEOLD",
        103,
        "CE",
        "NIFTY",
        yesterday,
        25300,
        65,
      ),
      instrument("NFO", "RELIANCE27CE", 104, "CE", "RELIANCE", today, 100, 1),
      instrument(
        "NFO",
        "RELIANCE27CEOLD",
        105,
        "CE",
        "RELIANCE",
        yesterday,
        100,
        1,
      ),
      instrument("NFO", "MISSING27CE", 106, "CE", "MISSING", today, 100, 1),
    ];
    await store.saveExchange("NSE", "2027-01-02", nse, 0);
    await store.saveExchange("NFO", "2027-01-02", nfo, 0);
    await store.saveExchange("BSE", "2027-01-02", [], 0);
    await store.saveExchange("BFO", "2027-01-02", [], 0);
    const lookups = await import("./lookups");
    await expect(lookups.getExpiries("NFO", "NIFTY")).resolves.toEqual([today]);
    await expect(
      lookups.getChain("NFO", "NIFTY", today),
    ).resolves.toMatchObject({
      spot: { id: "NSE:NIFTY 50" },
      rows: [
        { strike: 1242.5, call: { token: 100 }, put: { token: 101 } },
        { strike: 25400, call: { token: 102 }, put: null },
      ],
    });
    await expect(
      lookups.getChain("NFO", "NIFTY", yesterday),
    ).resolves.toBeNull();
    await expect(lookups.getUnderlyings()).resolves.toMatchObject([
      { id: "NSE:NIFTY 50" },
      { id: "NSE:RELIANCE" },
    ]);
    await expect(lookups.search("reliance")).resolves.toMatchObject([
      { id: "NSE:RELIANCE" },
      { id: "NFO:RELIANCE27CE" },
    ]);
    await expect(lookups.getById("NSE:RELIANCE")).resolves.toMatchObject({
      token: 10,
    });
    await expect(lookups.getByToken(10)).resolves.toMatchObject({
      id: "NSE:RELIANCE",
    });
  });

  it("same token points to newer contract and old id is gone", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-token");
    await store.saveExchange(
      "NSE",
      "2027-01-01",
      [instrument("NSE", "OLD", 123, "EQ")],
      0,
    );
    await store.saveExchange(
      "NSE",
      "2027-01-02",
      [instrument("NSE", "NEW", 123, "EQ")],
      0,
    );
    await store.saveExchange("BSE", "2027-01-02", [], 0);
    await store.saveExchange("NFO", "2027-01-02", [], 0);
    await store.saveExchange("BFO", "2027-01-02", [], 0);
    const lookups = await import("./lookups");
    await expect(lookups.getByToken(123)).resolves.toMatchObject({
      id: "NSE:NEW",
    });
    await expect(lookups.getById("NSE:OLD")).resolves.toBeNull();
  });

  it("stop after groups keeps old data and cleanup removes leftovers", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-stop");
    await store.saveExchange(
      "NSE",
      "2027-01-02",
      [instrument("NSE", "OLD", 1, "EQ")],
      0,
    );
    await expect(
      store.saveExchange(
        "NSE",
        "2027-01-02",
        [instrument("NSE", "NEW", 2, "EQ")],
        0,
        async () => {
          throw new Error("stop");
        },
      ),
    ).rejects.toThrow("stop");
    const lookups = await import("./lookups");
    await expect(lookups.getById("NSE:OLD")).resolves.toMatchObject({
      token: 1,
    });
    await store.cleanup("NSE");
    await expect(lookups.getById("NSE:OLD")).resolves.toMatchObject({
      token: 1,
    });
  });

  it("getExpiries works when the spot exchange failed", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-expiries");
    await store.saveExchange(
      "NFO",
      "2027-01-02",
      [instrument("NFO", "NIFTY27CE", 1, "CE", "NIFTY", "2027-01-25", 100, 65)],
      0,
    );
    const lookups = await import("./lookups");
    await expect(lookups.getExpiries("NFO", "NIFTY")).resolves.toEqual([
      "2027-01-25",
    ]);
  });
});
