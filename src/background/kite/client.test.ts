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

  it("returns empty quotes without a call and splits 501 quotes", async () => {
    const client = await import("./client");
    const fetchMock = vi.fn(async (url: string) => {
      void url;
      return response({ data: {} });
    });

    vi.stubGlobal("fetch", fetchMock);
    await expect(client.getQuotes([])).resolves.toEqual({});
    expect(fetchMock).not.toHaveBeenCalled();
    const instruments = Array.from(
      { length: 501 },
      (_, index) => `NSE:${index}`,
    );
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("i=NSE%3A0&") && url.includes("i=NSE%3A499")) {
        return response({ data: {} }, 501);
      }
      return response({ data: {} });
    });
    vi.useFakeTimers();
    const quotes = client.getQuotes(instruments);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(quotes).resolves.toEqual({});
    vi.useRealTimers();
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
});

function response(
  textOrJson: unknown,
  status = 200,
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
    headers: new Headers(),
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
