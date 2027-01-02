import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDB } from "idb";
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T04:30:00Z"));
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

  it("futures are in groups with hasOptions false", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-future-group");
    await store.saveExchange(
      "NFO",
      "2027-01-02",
      [
        instrument(
          "NFO",
          "NIFTY27JANFUT",
          1,
          "FUT",
          "NIFTY",
          "2027-01-25",
          null,
          65,
        ),
      ],
      0,
    );
    const metaLookup = await store.readMetaAndLookup("NFO");
    expect(metaLookup.lookup?.groups).toContainEqual({
      name: "NIFTY",
      expiry: "2027-01-25",
      hasOptions: false,
    });
  });

  it("lot size differs by expiry through getChain", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-lot-expiry");
    const today = "2027-01-02";
    const tomorrow = "2027-01-03";
    await store.saveExchange(
      "NSE",
      "2027-01-02",
      [instrument("NSE", "NIFTY 50", 50, "INDEX", "NIFTY 50")],
      0,
    );
    await store.saveExchange(
      "NFO",
      "2027-01-02",
      [
        instrument("NFO", "NIFTY27CE", 1, "CE", "NIFTY", today, 100, 65),
        instrument("NFO", "NIFTY27PE", 2, "PE", "NIFTY", today, 100, 65),
        instrument("NFO", "NIFTY27CE2", 3, "CE", "NIFTY", tomorrow, 100, 130),
        instrument("NFO", "NIFTY27PE2", 4, "PE", "NIFTY", tomorrow, 100, 130),
      ],
      0,
    );
    const lookups = await import("./lookups");
    await expect(
      lookups.getChain("NFO", "NIFTY", today),
    ).resolves.toMatchObject({
      rows: [{ call: { lotSize: 65 }, put: { lotSize: 65 } }],
    });
    await expect(
      lookups.getChain("NFO", "NIFTY", tomorrow),
    ).resolves.toMatchObject({
      rows: [{ call: { lotSize: 130 }, put: { lotSize: 130 } }],
    });
  });

  it("search exact symbol and exchange order", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-order");
    const rows = [
      instrument("NFO", "TEST", 1, "EQ"),
      instrument("BSE", "TEST", 2, "EQ"),
      instrument("NSE", "TEST", 3, "EQ"),
      instrument("BFO", "TEST", 4, "EQ"),
    ];
    await store.saveExchange("NSE", "2027-01-02", [rows[2]!], 0);
    await store.saveExchange("BSE", "2027-01-02", [rows[1]!], 0);
    await store.saveExchange("NFO", "2027-01-02", [rows[0]!], 0);
    await store.saveExchange("BFO", "2027-01-02", [rows[3]!], 0);
    const lookups = await import("./lookups");
    await expect(lookups.search("test", 50)).resolves.toMatchObject([
      { exchange: "NSE" },
      { exchange: "BSE" },
      { exchange: "NFO" },
      { exchange: "BFO" },
    ]);
  });

  it("search extra spaces, empty text, limits 20 and 50", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-search-limits");
    const rows = Array.from({ length: 60 }, (_, index) =>
      instrument("NSE", `TEST${index}`, index + 1, "EQ", "TEST"),
    );
    await store.saveExchange("NSE", "2027-01-02", rows, 0);
    await store.saveExchange("BSE", "2027-01-02", [], 0);
    await store.saveExchange("NFO", "2027-01-02", [], 0);
    await store.saveExchange("BFO", "2027-01-02", [], 0);
    const lookups = await import("./lookups");
    await expect(lookups.search("   test   ", 20)).resolves.toHaveLength(20);
    await expect(lookups.search("test", 50)).resolves.toHaveLength(50);
    await expect(lookups.search("")).resolves.toEqual([]);
  });

  it("66k cold search and underlyings finish under 2 seconds", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-66k");
    const database = await openDB("oc05-66k", 2, {
      upgrade(db) {
        db.createObjectStore("meta", { keyPath: "exchange" });
        db.createObjectStore("groups", {
          keyPath: ["exchange", "version", "groupKey"],
        });
        db.createObjectStore("lookups", {
          keyPath: ["exchange", "version"],
        });
      },
    });
    const symbols = Array.from({ length: 66_000 }, (_, i) => `S${i}`);
    const positions: number[] = [];
    let offset = 0;
    for (let index = 0; index < symbols.length; index += 1) {
      const start = offset + (index === 0 ? 0 : 1);
      offset = start + symbols[index]!.length;
      positions.push(start, offset);
    }
    const lookup = {
      exchange: "NSE",
      version: "v",
      symbols: symbols.join("\u001f"),
      symbolPositions: Int32Array.from(positions),
      names: symbols.join("\u001f"),
      namePositions: Int32Array.from(positions),
      lowerSymbols: symbols.join("\u001f").toLowerCase(),
      lowerNames: symbols.join("\u001f").toLowerCase(),
      tokens: Int32Array.from({ length: 66_000 }, (_, i) => i + 1),
      exchangeCodes: Uint8Array.from({ length: 66_000 }, () => 0),
      segmentCodes: Uint8Array.from({ length: 66_000 }, () => 0),
      typeCodes: Uint8Array.from({ length: 66_000 }, () => 0),
      expiryCodes: Uint8Array.from({ length: 66_000 }, () => 0),
      distinctExchanges: ["NSE"],
      distinctSegments: ["NSE"],
      distinctTypes: ["EQ"],
      distinctExpiries: [""],
      strikes: Float64Array.from({ length: 66_000 }, () => NaN),
      lotSizes: Float64Array.from({ length: 66_000 }, () => 1),
      tickSizes: Float64Array.from({ length: 66_000 }, () => 0.1),
      groups: [],
      count: 66_000,
    };
    const tx = database.transaction(["meta", "lookups"], "readwrite");
    await tx.objectStore("meta").put({
      exchange: "NSE",
      version: "v",
      dataDay: "2027-01-02",
      count: 66_000,
      badRows: 0,
      savedAt: Date.now(),
    });
    await tx.objectStore("lookups").put(lookup);
    const nfoLookup = {
      ...lookup,
      exchange: "NFO",
      version: "v",
      symbols: "S65999",
      symbolPositions: Int32Array.from([0, 6]),
      names: "S65999",
      namePositions: Int32Array.from([0, 6]),
      lowerSymbols: "s65999",
      lowerNames: "s65999",
      tokens: Int32Array.from([70000]),
      exchangeCodes: Uint8Array.from([0]),
      segmentCodes: Uint8Array.from([0]),
      typeCodes: Uint8Array.from([0]),
      expiryCodes: Uint8Array.from([0]),
      distinctExchanges: ["NFO"],
      distinctSegments: ["NFO-OPT"],
      distinctTypes: ["CE"],
      distinctExpiries: ["2027-01-02"],
      strikes: Float64Array.from([100]),
      lotSizes: Float64Array.from([1]),
      tickSizes: Float64Array.from([0.05]),
      groups: [
        {
          name: "S65999",
          expiry: "2027-01-02",
          hasOptions: true,
        },
      ],
      count: 1,
    };
    await tx.objectStore("meta").put({
      exchange: "NFO",
      version: "v",
      dataDay: "2027-01-02",
      count: 1,
      badRows: 0,
      savedAt: Date.now(),
    });
    await tx.objectStore("lookups").put(nfoLookup);
    for (const exchange of ["BSE", "BFO"] as const) {
      await tx.objectStore("meta").put({
        exchange,
        version: "v",
        dataDay: "2027-01-02",
        count: 0,
        badRows: 0,
        savedAt: Date.now(),
      });
      await tx.objectStore("lookups").put({
        ...lookup,
        exchange,
        symbols: "",
        symbolPositions: Int32Array.from([]),
        names: "",
        namePositions: Int32Array.from([]),
        lowerSymbols: "",
        lowerNames: "",
        tokens: Int32Array.from([]),
        exchangeCodes: Uint8Array.from([]),
        segmentCodes: Uint8Array.from([]),
        typeCodes: Uint8Array.from([]),
        expiryCodes: Uint8Array.from([]),
        distinctExchanges: [exchange],
        distinctSegments: [],
        distinctTypes: [],
        distinctExpiries: [],
        strikes: Float64Array.from([]),
        lotSizes: Float64Array.from([]),
        tickSizes: Float64Array.from([]),
        groups: [],
        count: 0,
      });
    }
    await tx.done;
    database.close();
    const lookups = await import("./lookups");
    const start = performance.now();
    await expect(lookups.search("s65999", 50)).resolves.toMatchObject([
      { exchange: "NSE", symbol: "S65999" },
      { exchange: "NFO", symbol: "S65999" },
    ]);
    const searchMs = performance.now() - start;
    const repeatedStart = performance.now();
    await lookups.search("s65999", 50);
    const repeatedMs = performance.now() - repeatedStart;
    const underStart = performance.now();
    await expect(lookups.getUnderlyings()).resolves.toMatchObject([
      { id: "NSE:S65999" },
    ]);
    const underMs = performance.now() - underStart;
    expect(searchMs).toBeLessThan(2_000);
    expect(repeatedMs).toBeLessThan(2_000);
    expect(underMs).toBeLessThan(2_000);
    process.stdout.write(
      `66k search=${searchMs.toFixed(1)}ms repeated=${repeatedMs.toFixed(1)}ms underlyings=${underMs.toFixed(1)}ms\n`,
    );
  });
});
