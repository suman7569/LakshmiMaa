import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError, TickChange } from "../messages";
import type { Mode, StreamStatus } from "../types/stream";
import type { PageClient } from "./pageClient";
import { TickStore } from "./tickStore";

class FakeClient implements PageClient {
  tickListener?: (full: boolean, items: TickChange[]) => void;
  statusListener?: (status: StreamStatus) => void;
  errorListener?: (error: AppError) => void;
  lists: { token: number; mode: Mode }[][] = [];
  request = vi.fn();
  setSubscriptions(items: { token: number; mode: Mode }[]) {
    this.lists.push(items);
  }
  onTicks(listener: (full: boolean, items: TickChange[]) => void) {
    this.tickListener = listener;
    return () => undefined;
  }
  onStatus(listener: (status: StreamStatus) => void) {
    this.statusListener = listener;
    return () => undefined;
  }
  onSubscribeError(listener: (error: AppError) => void) {
    this.errorListener = listener;
    return () => undefined;
  }
  getStatus(): StreamStatus {
    return "idle";
  }
  getSubscribeError(): AppError | undefined {
    return undefined;
  }
  ticks(full: boolean, items: TickChange[]) {
    this.tickListener?.(full, items);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("tick store", () => {
  it("two components share one token and highest mode wins", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    const listenerOne = vi.fn();
    const listenerTwo = vi.fn();
    const releaseOne = store.use(1, "ltp", listenerOne);
    const releaseTwo = store.use(1, "full", listenerTwo);
    vi.advanceTimersByTime(20);
    expect(client.lists.at(-1)).toEqual([{ token: 1, mode: "full" }]);
    releaseTwo();
    vi.advanceTimersByTime(20);
    expect(client.lists.at(-1)).toEqual([{ token: 1, mode: "ltp" }]);
    releaseOne();
    vi.advanceTimersByTime(20);
    expect(client.lists.at(-1)).toEqual([]);
  });

  it("Strict Mode sends one subscribe and leaves one use", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    const releaseOne = store.use(1, "ltp", () => undefined);
    releaseOne();
    const releaseTwo = store.use(1, "ltp", () => undefined);
    vi.advanceTimersByTime(20);
    expect(client.lists).toEqual([[{ token: 1, mode: "ltp" }]]);
    releaseTwo();
  });

  it("merges, removes null fields, removes ltp null and ignores unknown", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    const listener = vi.fn();
    store.use(1, "full", listener);
    client.ticks(true, [
      {
        token: 1,
        ltp: 10,
        receivedAt: 1,
        volume: 100,
        depth: { buy: [], sell: [] },
      },
    ]);
    const first = store.getTick(1);
    client.ticks(false, [{ token: 1, ltp: 11, receivedAt: 2, volume: null }]);
    const second = store.getTick(1);
    expect(second).toEqual({
      token: 1,
      ltp: 11,
      receivedAt: 2,
      depth: { buy: [], sell: [] },
    });
    expect(first).not.toBe(second);
    expect(first).toMatchObject({ volume: 100 });
    client.ticks(false, [{ token: 1, ltp: null }]);
    expect(store.getTick(1)).toBeUndefined();
    client.ticks(false, [{ token: 2, volume: 20 }]);
    expect(store.getTick(2)).toBeUndefined();
  });

  it("ticks are never changed in place", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    store.use(1, "full", () => undefined);
    client.ticks(true, [{ token: 1, ltp: 10, receivedAt: 1 }]);
    const old = store.getTick(1);
    client.ticks(false, [{ token: 1, ltp: 11, receivedAt: 2 }]);
    expect(store.getTick(1)).not.toBe(old);
    expect(old).toEqual({ token: 1, ltp: 10, receivedAt: 1 });
  });

  it("full true replaces the whole tick", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    store.use(1, "full", () => undefined);
    client.ticks(true, [{ token: 1, ltp: 10, receivedAt: 1, volume: 100 }]);
    client.ticks(true, [{ token: 1, ltp: 20, receivedAt: 2 }]);
    expect(store.getTick(1)).toEqual({
      token: 1,
      ltp: 20,
      receivedAt: 2,
    });
  });

  it("loginNeeded removes all ticks", () => {
    const client = new FakeClient();
    const store = new TickStore(client);
    store.use(1, "ltp", () => undefined);
    client.ticks(true, [{ token: 1, ltp: 10, receivedAt: 1 }]);
    client.statusListener?.("loginNeeded");
    expect(store.getTick(1)).toBeUndefined();
  });
});
