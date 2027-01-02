import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({
  getApiSession: vi.fn(),
  endSessionIfToken: vi.fn(),
}));
vi.mock("../auth", () => authMocks);

const sessionStorage: Record<string, unknown> = {};
const storageGet = vi.fn(async (key: string) =>
  Object.hasOwn(sessionStorage, key) ? { [key]: sessionStorage[key] } : {},
);
const storageSet = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(sessionStorage, items);
});

describe("Kite API client setup", () => {
  it("returns camelCase positions from the real schema", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          data: {
            net: [
              {
                tradingsymbol: "TEST",
                exchange: "NSE",
                product: "CNC",
                instrument_token: 123,
                quantity: 1,
                overnight_quantity: 2,
                multiplier: 3,
                average_price: 4,
                close_price: 5,
                last_price: 6,
                value: 7,
                pnl: 8,
                m2m: 9,
                unrealised: 10,
                realised: 11,
                buy_quantity: 12,
                buy_price: 13,
                buy_value: 14,
                buy_m2m: 15,
                sell_quantity: 16,
                sell_price: 17,
                sell_value: 18,
                sell_m2m: 19,
                day_buy_quantity: 20,
                day_buy_price: 21,
                day_buy_value: 22,
                day_sell_quantity: 23,
                day_sell_price: 24,
                day_sell_value: 25,
                unknown: "ignored",
              },
            ],
            day: [],
          },
        }),
      ),
    );
    await expect(client.getPositions()).resolves.toMatchObject({
      net: [
        {
          tradingSymbol: "TEST",
          exchange: "NSE",
          product: "CNC",
          instrumentToken: 123,
          quantity: 1,
          averagePrice: 4,
          daySellValue: 25,
        },
      ],
    });
  });

  it("rejects wrong candle types as badResponse", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          data: {
            candles: [[123, 1, 2, 3, 4, 5]],
          },
        }),
      ),
    );
    await expect(
      client.getHistorical({
        instrumentToken: "NSE:1",
        interval: "day",
        from: "2027-01-01",
        to: "2027-01-02",
      }),
    ).rejects.toMatchObject({ code: "badResponse" });
  });
});

beforeEach(() => {
  vi.useRealTimers();
  vi.resetModules();
  authMocks.getApiSession.mockReset();
  authMocks.endSessionIfToken.mockReset();
  authMocks.getApiSession.mockResolvedValue({
    apiKey: "testkey12345678",
    accessToken: "testtoken",
    createdAt: 1,
  });
  for (const key of Object.keys(sessionStorage)) {
    delete sessionStorage[key];
  }
  storageGet.mockClear();
  storageSet.mockClear();
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: storageGet,
        set: storageSet,
      },
    },
  });
});

it("getQuotes alone gives tokenExpired on TokenException", async () => {
  const client = await import("./client");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      response(
        {
          error_type: "TokenException",
          message: "expired",
        },
        401,
      ),
    ),
  );
  await expect(client.getQuotes(["NSE:1"])).rejects.toMatchObject({
    code: "tokenExpired",
  });
});

it("five different requests across all queues give tokenExpired", async () => {
  const client = await import("./client");
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/user/profile")) {
      return response(
        {
          error_type: "TokenException",
          message: "expired",
        },
        401,
      );
    }
    return new Promise<ReturnType<typeof response>>((_resolve, reject) =>
      init.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      ),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const requests = [
    client.getProfile(),
    client.getPositions(),
    client.getHistorical({
      instrumentToken: "NSE:1",
      interval: "day",
      from: "2027-01-01",
      to: "2027-01-02",
    }),
    client.getQuotes(["NSE:1"]),
    client.getInstrumentsCsv("NSE"),
  ];
  const errors = (await Promise.all(
    requests.map((request) =>
      request.catch((value) => value as { code: string }),
    ),
  )) as { code: string }[];
  expect(errors.map((error) => error.code)).toEqual([
    "tokenExpired",
    "tokenExpired",
    "tokenExpired",
    "tokenExpired",
    "tokenExpired",
  ]);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("all queues work after a new login", async () => {
  const client = await import("./client");
  authMocks.getApiSession.mockResolvedValue({
    apiKey: "testkey12345678",
    accessToken: "newtoken",
    createdAt: 2,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/user/profile")) {
        return response({
          data: {
            user_id: "new",
            user_name: "New",
            user_shortname: "N",
            email: "new@example.test",
            broker: "ZERODHA",
            exchanges: ["NSE"],
            products: ["CNC"],
            order_types: ["MARKET"],
          },
        });
      }
      if (url.endsWith("/portfolio/positions")) {
        return response({ data: { net: [], day: [] } });
      }
      if (url.includes("/instruments/historical/")) {
        return response({ data: { candles: [] } });
      }
      if (url.includes("/quote?")) {
        return response({ data: {} });
      }
      return response(
        "instrument_token,tradingsymbol,name\n123,testsymbol,Test",
      );
    }),
  );
  await expect(client.getProfile()).resolves.toMatchObject({ userId: "new" });
  await expect(client.getPositions()).resolves.toEqual({ net: [], day: [] });
  await expect(
    client.getHistorical({
      instrumentToken: "NSE:1",
      interval: "day",
      from: "2027-01-01",
      to: "2027-01-02",
    }),
  ).resolves.toEqual([]);
  await expect(client.getQuotes(["NSE:1"])).resolves.toEqual({});
  await expect(client.getInstrumentsCsv("NSE")).resolves.toContain(
    "instrument_token",
  );
});

describe("Kite API client", () => {
  it("has api.kite.trade only in transport", () => {
    const files = scanSource("src");
    const matches = files.filter((file) =>
      readFileSync(file, "utf8").includes("api.kite.trade"),
    );
    expect(matches).toEqual(["src/background/kite/transport.ts"]);
  });

  it("returns profile JSON and CSV success", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/user/profile")) {
          return response({
            data: {
              user_id: "testuser",
              user_name: "Test User",
              user_shortname: "Test",
              email: "fake@example.test",
              broker: "ZERODHA",
              exchanges: ["NSE"],
              products: ["CNC"],
              order_types: ["MARKET"],
              extra: "ignored",
            },
          });
        }
        return response(
          "instrument_token,tradingsymbol,name\n123,testsymbol,Test",
        );
      }),
    );
    await expect(client.getProfile()).resolves.toMatchObject({
      userId: "testuser",
      email: "fake@example.test",
    });
    await expect(client.getInstrumentsCsv("NSE")).resolves.toContain(
      "instrument_token",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("name,tradingsymbol\nTest,test", 200)),
    );
    await expect(client.getInstrumentsCsv("NSE")).rejects.toMatchObject({
      code: "badResponse",
    });
  });

  it("returns empty quotes without a call", async () => {
    const client = await import("./client");
    const fetchMock = vi.fn(async (url: string) => {
      void url;
      return response({ data: {} });
    });

    vi.stubGlobal("fetch", fetchMock);
    await expect(client.getQuotes([])).resolves.toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a 20 second instruments download does not delay getProfile", async () => {
    const client = await import("./client");
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        if (url.endsWith("/user/profile")) {
          return Promise.resolve(
            response({
              data: {
                user_id: "testuser",
                user_name: "Test",
                user_shortname: "Test",
                email: "fake@example.test",
                broker: "ZERODHA",
                exchanges: ["NSE"],
                products: ["CNC"],
                order_types: ["MARKET"],
              },
            }),
          );
        }
        return Promise.resolve({
          status: 200,
          ok: true,
          headers: new Headers(),
          text: () =>
            new Promise<string>((resolve) => {
              init.signal?.addEventListener(
                "abort",
                () => {
                  throw new Error("body aborted");
                },
                { once: true },
              );
              setTimeout(
                () => resolve("instrument_token,tradingsymbol\n1,T"),
                20_000,
              );
            }),
        });
      }),
    );
    const instruments = client.getInstrumentsCsv("NSE");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const profile = client.getProfile();
    await vi.advanceTimersByTimeAsync(110);
    await expect(profile).resolves.toMatchObject({ userId: "testuser" });
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(instruments).resolves.toContain("instrument_token");
    vi.useRealTimers();
  });

  it("splits 501 unique instruments plus duplicates into 500 and 1 requests", async () => {
    const client = await import("./client");
    const instruments = Array.from(
      { length: 501 },
      (_, index) => `NSE:${index}`,
    );
    const fetchMock = vi.fn(async (url: string) => {
      const data: Record<string, unknown> = {};
      const params = new URL(url).searchParams.getAll("i");
      for (const instrument of params) {
        data[instrument] = { last_price: Number(instrument.split(":")[1]) };
      }
      return response({ data });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await client.getQuotes([...instruments, "NSE:0", "NSE:500"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      new URL(fetchMock.mock.calls[0]?.[0] as string).searchParams.getAll("i"),
    ).toHaveLength(500);
    expect(
      new URL(fetchMock.mock.calls[1]?.[0] as string).searchParams.getAll("i"),
    ).toHaveLength(1);
    expect(result["NSE:500"]).toEqual({ lastPrice: 500 });
  });

  it("makes HTTP 501 unknown with no retry", async () => {
    const client = await import("./client");
    const fetchMock = vi.fn(async () => response({ message: "bad" }, 501));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client.getQuotes(["NSE:0", "NSE:1"])).rejects.toMatchObject({
      code: "unknown",
      status: 501,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads optional quote open interest from oi", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          data: {
            "NSE:1": { last_price: 10, oi: 123 },
            "NSE:2": { last_price: 20 },
          },
        }),
      ),
    );
    await expect(client.getQuotes(["NSE:1", "NSE:2"])).resolves.toEqual({
      "NSE:1": { lastPrice: 10, oi: 123 },
      "NSE:2": { lastPrice: 20 },
    });
  });

  it("maps documented quote fields and net_change to netChange", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          data: {
            "NSE:1": {
              last_price: 10,
              net_change: 2,
              last_trade_time: "2027-01-01",
              last_quantity: 3,
              average_price: 9,
              buy_quantity: 4,
              sell_quantity: 5,
              oi_day_high: 6,
              oi_day_low: 7,
              lower_circuit_limit: 8,
              upper_circuit_limit: 11,
              depth: {
                buy: [{ price: 9, quantity: 2, orders: 1 }],
                sell: [{ price: 10, quantity: 3, orders: 2 }],
              },
            },
          },
        }),
      ),
    );
    await expect(client.getQuotes(["NSE:1"])).resolves.toEqual({
      "NSE:1": {
        lastPrice: 10,
        netChange: 2,
        lastTradeTime: "2027-01-01",
        lastQuantity: 3,
        averagePrice: 9,
        buyQuantity: 4,
        sellQuantity: 5,
        oiDayHigh: 6,
        oiDayLow: 7,
        lowerCircuitLimit: 8,
        upperCircuitLimit: 11,
        depth: {
          buy: [{ price: 9, quantity: 2, orders: 1 }],
          sell: [{ price: 10, quantity: 3, orders: 2 }],
        },
      },
    });
  });

  it("maps every error row and keeps secrets out of errors", async () => {
    const client = await import("./client");
    authMocks.getApiSession.mockResolvedValueOnce(null);
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "notLoggedIn",
    });

    authMocks.getApiSession.mockResolvedValue({
      apiKey: "testkey12345678",
      accessToken: "testtoken",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          {
            error_type: "TokenException",
            message: "testsecret12345678",
          },
          401,
        ),
      ),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "tokenExpired",
    });
    expect(authMocks.endSessionIfToken).toHaveBeenCalledWith("testtoken");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          {
            error_type: "PermissionException",
            message: "testsecret12345678",
          },
          403,
        ),
      ),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "permissionMissing",
    });
    sessionStorage.kitePermissionBlocks = {
      createdAt: 1,
      endpoints: ["profile"],
    };
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "permissionMissing",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ message: "bad" }, 400)),
    );
    sessionStorage.kitePermissionBlocks = [];
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "badRequest",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("<html>", 200)),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "badResponse",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response("", 200)),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "badResponse",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ data: {} }, 200)),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "badResponse",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({}, 500)),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "unknown",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ message: "bad" }, 502)),
    );
    vi.useFakeTimers();
    const down = client.getProfile();
    const downAssertion = expect(down).rejects.toMatchObject({
      code: "kiteDown",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await downAssertion;
    vi.useRealTimers();
  });

  it("ties permission blocks to createdAt, not the token", async () => {
    const client = await import("./client");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          {
            error_type: "PermissionException",
            message: "missing permission",
          },
          403,
        ),
      ),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "permissionMissing",
    });

    authMocks.getApiSession.mockResolvedValue({
      apiKey: "testkey12345678",
      accessToken: "newtoken",
      createdAt: 1,
    });
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "permissionMissing",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    authMocks.getApiSession.mockResolvedValue({
      apiKey: "testkey12345678",
      accessToken: "newtoken",
      createdAt: 2,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ message: "bad" }, 400)),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "badRequest",
    });
  });

  it("shares identical calls and cancellation does not affect another caller", async () => {
    const client = await import("./client");
    let resolveFetch:
      ((value: ReturnType<typeof response>) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<ReturnType<typeof response>>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    const controller = new AbortController();
    const first = client.getProfile({ signal: controller.signal });
    const second = client.getProfile();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    resolveFetch?.(
      response({
        data: {
          user_id: "testuser",
          user_name: "Test",
          user_shortname: "Test",
          email: "fake@example.test",
          broker: "ZERODHA",
          exchanges: ["NSE"],
          products: ["CNC"],
          order_types: ["MARKET"],
        },
      }),
    );
    await expect(second).resolves.toMatchObject({ userId: "testuser" });
  });

  it("maps 429, failed fetch and timeout with three tries", async () => {
    const client = await import("./client");
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ message: "busy" }, 429)),
    );
    const limited = client.getProfile();
    const limitedAssertion = expect(limited).rejects.toMatchObject({
      code: "rateLimited",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await limitedAssertion;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("blocked"))),
    );
    const network = client.getProfile();
    const networkAssertion = expect(network).rejects.toMatchObject({
      code: "network",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await networkAssertion;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            ),
          ),
      ),
    );
    const timeout = client.getProfile();
    const timeoutAssertion = expect(timeout).rejects.toMatchObject({
      code: "timeout",
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await timeoutAssertion;
    vi.useRealTimers();
  });

  it("does not send a cancelled waiting request", async () => {
    const client = await import("./client");
    const controller = new AbortController();
    const pending = client.getProfile({ signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });

  it("all callers cancelling removes the shared entry and starts fresh", async () => {
    const client = await import("./client");
    let fetches = 0;
    let resolveFirst:
      ((value: ReturnType<typeof response>) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        fetches += 1;
        if (fetches === 1) {
          return new Promise<ReturnType<typeof response>>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(
          response({
            data: {
              user_id: "testuser",
              user_name: "Test",
              user_shortname: "Test",
              email: "fake@example.test",
              broker: "ZERODHA",
              exchanges: ["NSE"],
              products: ["CNC"],
              order_types: ["MARKET"],
            },
          }),
        );
      }),
    );
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = client.getProfile({ signal: firstController.signal });
    const second = client.getProfile({ signal: secondController.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    firstController.abort();
    secondController.abort();
    await expect(first).rejects.toMatchObject({ code: "cancelled" });
    await expect(second).rejects.toMatchObject({ code: "cancelled" });
    await expect(client.getProfile()).resolves.toMatchObject({
      userId: "testuser",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    resolveFirst?.(response({ data: {} }));
  });

  it("uses real endpoint names for cancellation errors", async () => {
    const client = await import("./client");
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.getProfile({ signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled", endpoint: "profile" });
  });

  it("uses the real endpoint when cancellation happens during retry sleep", async () => {
    const client = await import("./client");
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ message: "down" }, 503)),
    );
    const request = client.getProfile({ signal: controller.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(request).rejects.toMatchObject({
      code: "cancelled",
      endpoint: "profile",
    });
  });

  it("pauses 429 without Retry-After for 1 then 2 seconds", async () => {
    const client = await import("./client");
    vi.useFakeTimers();
    const starts: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        starts.push(Date.now());
        return response({ message: "busy" }, 429);
      }),
    );
    const request = client.getProfile();
    const assertion = expect(request).rejects.toMatchObject({
      code: "rateLimited",
    });
    await vi.advanceTimersByTimeAsync(4_000);
    await assertion;
    expect(starts).toHaveLength(3);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1_000);
    expect(starts[1]! - starts[0]!).toBeLessThan(1_200);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(1_000);
    expect(starts[2]! - starts[1]!).toBeLessThan(2_200);
    vi.useRealTimers();
  });

  it("parses Retry-After seconds and dates and pauses over 20 seconds", async () => {
    const client = await import("./client");
    vi.useFakeTimers();
    const starts: number[] = [];
    const values = ["2", new Date(Date.now() + 5_000).toUTCString(), "30"];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        starts.push(Date.now());
        const value = values.shift();
        return response(
          { message: "busy" },
          429,
          value ? { "Retry-After": value } : undefined,
        );
      }),
    );
    const request = client.getProfile();
    const assertion = expect(request).rejects.toMatchObject({
      code: "rateLimited",
    });
    await vi.advanceTimersByTimeAsync(40_000);
    await assertion;
    expect(starts).toHaveLength(3);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(2_000);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(2_000);
    vi.useRealTimers();
  });

  it("makes exactly three fetches for 429, 503, network and timeout", async () => {
    const client = await import("./client");
    vi.useFakeTimers();
    const cases = [
      () => response({ message: "busy" }, 429),
      () => response({ message: "down" }, 503),
      () => Promise.reject(new Error("blocked")),
      () =>
        new Promise<ReturnType<typeof response>>((_resolve, reject) =>
          setTimeout(
            () => reject(new DOMException("Aborted", "AbortError")),
            15_000,
          ),
        ),
    ];
    for (const makeResponse of cases) {
      const fetchMock = vi.fn(makeResponse);
      vi.stubGlobal("fetch", fetchMock);
      const request = client.getProfile();
      const assertion = expect(request).rejects.toBeInstanceOf(Error);
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    }
    vi.useRealTimers();
  });

  it("keeps a late old-token TokenException from removing a new session", async () => {
    const client = await import("./client");
    authMocks.getApiSession.mockResolvedValue({
      apiKey: "testkey12345678",
      accessToken: "oldtoken",
      createdAt: 1,
    });
    authMocks.endSessionIfToken.mockImplementation(async (token: string) => {
      expect(token).toBe("oldtoken");
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          {
            error_type: "TokenException",
            message: "late old token",
          },
          401,
        ),
      ),
    );
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "tokenExpired",
    });
    expect(authMocks.endSessionIfToken).toHaveBeenCalledWith("oldtoken");
  });

  it("never exposes key or token in error message, stack or JSON", async () => {
    const client = await import("./client");
    const secret = "testsecret12345678";
    const token = "testtoken";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response(
          {
            error_type: "TokenException",
            message: `${secret} ${token}`,
          },
          401,
        ),
      ),
    );
    const error = (await client.getProfile().catch((value) => value)) as Error;
    expect(String(error)).not.toContain(secret);
    expect(String(error)).not.toContain(token);
    expect(error.stack).not.toContain(secret);
    expect(error.stack).not.toContain(token);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(JSON.stringify(error)).not.toContain(token);
  });
});

function response(
  textOrJson: unknown,
  status = 200,
  headers?: Record<string, string>,
): {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  headers: Headers;
} {
  const text =
    typeof textOrJson === "string" ? textOrJson : JSON.stringify(textOrJson);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    headers: new Headers(headers),
  };
}

function scanSource(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...scanSource(path));
    } else if (
      /\.(?:ts|tsx)$/u.test(entry.name) &&
      !/\.test\.(?:ts|tsx)$/u.test(entry.name)
    ) {
      files.push(path);
    }
  }
  return files;
}
