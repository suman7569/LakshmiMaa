import { describe, expect, it } from "vitest";
import { StreamError } from "./errors";
import {
  clearSent,
  difference,
  getDesired,
  markSent,
  removeOwner,
  setSubscriptions,
} from "./subscriptions";

describe("stream subscriptions", () => {
  it("joins owners, higher mode and exact differences", () => {
    clearSent();
    removeOwner("a");
    removeOwner("b");
    setSubscriptions("a", [
      { token: 408065, mode: "ltp" },
      { token: 408066, mode: "quote" },
    ]);
    setSubscriptions("b", [
      { token: 408065, mode: "full" },
      { token: 408069, mode: "ltp" },
    ]);
    expect(getDesired()).toEqual(
      new Map([
        [408065, "full"],
        [408066, "quote"],
        [408069, "ltp"],
      ]),
    );
    markSent(new Map([[408065, "ltp"]]));
    expect(difference(getDesired())).toEqual({
      unsubscribe: [],
      subscribe: [408066, 408069],
      mode: [
        { mode: "full", tokens: [408065] },
        { mode: "quote", tokens: [408066] },
        { mode: "ltp", tokens: [408069] },
      ],
    });
    setSubscriptions("b", []);
    expect(getDesired().get(408065)).toBe("ltp");
    // 408065 was already sent as ltp, so nothing is sent for it.
    expect(difference(getDesired())).toEqual({
      unsubscribe: [],
      subscribe: [408066],
      mode: [{ mode: "quote", tokens: [408066] }],
    });
  });

  it("3001 throws and exactly 3000 works", () => {
    clearSent();
    removeOwner("a");
    const items = Array.from({ length: 3001 }, (_, index) => ({
      token: 1_000_192 + index * 256 + 1,
      mode: "ltp" as const,
    }));
    expect(() => setSubscriptions("a", items)).toThrow(StreamError);
    expect(getDesired().size).toBe(0);
    setSubscriptions("a", items.slice(0, 3000));
    expect(getDesired().size).toBe(3000);
  });

  it("invalid token, segment and mode throw before change", () => {
    clearSent();
    removeOwner("a");
    setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    expect(() => setSubscriptions("a", [{ token: 0, mode: "ltp" }])).toThrow(
      StreamError,
    );
    expect(() => setSubscriptions("a", [{ token: 3, mode: "ltp" }])).toThrow(
      StreamError,
    );
    for (const token of [-255, 1.5, Number.NaN, 2 ** 32 + 1]) {
      expect(() => setSubscriptions("a", [{ token, mode: "ltp" }])).toThrow(
        StreamError,
      );
    }
    expect(() =>
      setSubscriptions("a", [{ token: 408065, mode: "toString" as "ltp" }]),
    ).toThrow(StreamError);
    expect(() =>
      setSubscriptions("a", [{ token: 408065, mode: "unknown" as "ltp" }]),
    ).toThrow(StreamError);
    expect(getDesired().get(408065)).toBe("ltp");
  });
});
