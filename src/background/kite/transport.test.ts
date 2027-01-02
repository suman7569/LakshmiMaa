import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "./transport";

afterEach(() => {
  vi.useRealTimers();
});

describe("Kite transport", () => {
  it("aborts instrument headers after 25 seconds", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }),
    );
    const request = apiRequest(
      "/instruments/NSE",
      "testkey",
      "testtoken",
      "instruments",
      60_000,
      undefined,
      25_000,
    );
    const assertion = expect(request).rejects.toMatchObject({
      code: "timeout",
    });
    await vi.advanceTimersByTimeAsync(25_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });

  it("aborts instrument body reads at the 60 second total deadline", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return Promise.resolve({
          status: 200,
          ok: true,
          headers: new Headers(),
          text: () =>
            new Promise<string>((_resolve, reject) => {
              signal?.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            }),
        });
      }),
    );
    const request = apiRequest(
      "/instruments/NSE",
      "testkey",
      "testtoken",
      "instruments",
      60_000,
      undefined,
      25_000,
    );
    const assertion = expect(request).rejects.toMatchObject({
      code: "timeout",
    });
    let settled = false;
    void request.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(59_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });

  it("clears header timeout after headers and allows a 40 second body", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return Promise.resolve({
          status: 200,
          ok: true,
          headers: new Headers(),
          text: () =>
            new Promise<string>((resolve) => {
              signal?.addEventListener(
                "abort",
                () => {
                  throw new Error("body aborted");
                },
                { once: true },
              );
              setTimeout(() => resolve("body"), 40_000);
            }),
        });
      }),
    );
    const request = apiRequest(
      "/instruments/NSE",
      "testkey",
      "testtoken",
      "instruments",
      60_000,
      undefined,
      25_000,
    );
    await vi.advanceTimersByTimeAsync(40_000);
    await expect(request).resolves.toMatchObject({ text: "body" });
  });

  it("does not call fetch for an already aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      apiRequest(
        "/user/profile",
        "testkey",
        "testtoken",
        "profile",
        15_000,
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
