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
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
    expect(signal?.aborted).toBe(true);
  });
});
