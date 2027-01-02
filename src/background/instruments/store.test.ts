import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDB } from "idb";
import type { Instrument } from "../../shared/types/instruments";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T04:30:00Z"));
});

describe("instrument real store", () => {
  it("put QuotaExceededError keeps old version usable", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-real-quota");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(function () {
        throw new DOMException("full", "QuotaExceededError");
      });
    await expect(
      store.saveExchange("NSE", "2027-01-02", [equity("NEW", 2)], 0),
    ).rejects.toMatchObject({ name: "QuotaExceededError" });
    spy.mockRestore();
    const lookups = await import("./lookups");
    await expect(lookups.getById("NSE:OLD")).resolves.toMatchObject({
      token: 1,
    });
  });

  it("leftovers are gone after next successful load", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-stop-next");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    await expect(
      store.saveExchange(
        "NSE",
        "2027-01-02",
        [equity("NEW", 2)],
        0,
        async () => {
          throw new Error("stop");
        },
      ),
    ).rejects.toThrow("stop");
    await store.saveExchange("NSE", "2027-01-02", [equity("NEW", 2)], 0);
    const database = await openDB("oc05-stop-next", 2);
    const keys = await database
      .transaction("groups", "readonly")
      .objectStore("groups")
      .getAllKeys();
    expect(keys).toHaveLength(1);
    expect((keys[0] as [string, string, string])[2]).toBe("0");
    database.close();
  });

  it("delete failure after switch returns ready and cleanup next load", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-delete-failure");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "delete")
      .mockImplementationOnce(function () {
        throw new DOMException("delete", "UnknownError");
      });

    await expect(
      store.saveExchange("NSE", "2027-01-02", [equity("NEW", 2)], 0),
    ).resolves.toBeUndefined();
    spy.mockRestore();
    await store.cleanup("NSE");
    const lookups = await import("./lookups");
    await expect(lookups.getById("NSE:NEW")).resolves.toMatchObject({
      token: 2,
    });
    await expect(lookups.getById("NSE:OLD")).resolves.toBeNull();
  });

  it("commit error only keeps old version usable", async () => {
    const store = await import("./store");
    await store.setDatabaseNameForTests("oc05-commit");
    await store.saveExchange("NSE", "2027-01-01", [equity("OLD", 1)], 0);
    await store.setTransactionForTests((storeNames, mode, original) => {
      if (
        Array.isArray(storeNames) &&
        storeNames.includes("groups") &&
        storeNames.includes("lookups")
      ) {
        return {
          done: Promise.reject(new DOMException("commit", "UnknownError")),
          objectStore: () => ({
            put: vi.fn(async () => undefined),
          }),
        };
      }
      return original(storeNames, mode);
    });
    await expect(
      store.saveExchange("NSE", "2027-01-02", [equity("NEW", 2)], 0),
    ).rejects.toMatchObject({ name: "UnknownError" });
    await store.setTransactionForTests();
    const lookups = await import("./lookups");
    await expect(lookups.getById("NSE:OLD")).resolves.toMatchObject({
      token: 1,
    });
  });
});

function equity(symbol: string, token: number): Instrument {
  return {
    id: `NSE:${symbol}`,
    token,
    exchange: "NSE",
    symbol,
    name: symbol,
    segment: "NSE",
    type: "EQ",
    expiry: null,
    strike: null,
    lotSize: 1,
    tickSize: 0.1,
  };
}
