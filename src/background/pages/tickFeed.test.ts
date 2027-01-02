import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import type { WorkerMessage } from "../../shared/messages";
import { createTickFeed, type TickSource } from "./tickFeed";

class FakeSource implements TickSource {
  latest = new Map<number, Tick>();
  owners = new Map<string, { token: number; mode: Mode }[]>();
  tickCallbacks = new Set<(ticks: Tick[]) => void>();
  statusCallbacks = new Set<(status: StreamStatus) => void>();
  throwSubscribe = false;
  setSubscriptions(ownerId: string, items: { token: number; mode: Mode }[]) {
    if (this.throwSubscribe) {
      throw new Error("too many");
    }
    this.owners.set(ownerId, items);
  }
  removeOwner(ownerId: string) {
    this.owners.delete(ownerId);
  }
  getLatest(token: number) {
    return this.latest.get(token);
  }
  onTicks(callback: (ticks: Tick[]) => void) {
    this.tickCallbacks.add(callback);
    return () => this.tickCallbacks.delete(callback);
  }
  onStatus(callback: (status: StreamStatus) => void) {
    this.statusCallbacks.add(callback);
    callback("idle");
    return () => this.statusCallbacks.delete(callback);
  }
  emit(ticks: Tick[]) {
    for (const tick of ticks) {
      this.latest.set(tick.token, tick);
    }
    for (const callback of this.tickCallbacks) {
      callback(ticks);
    }
  }
  status(status: StreamStatus) {
    for (const callback of this.statusCallbacks) {
      callback(status);
    }
  }
}

function tick(token: number, ltp: number, receivedAt = 1): Tick {
  return { token, ltp, receivedAt };
}
function sent(messages: WorkerMessage[]) {
  return (message: WorkerMessage) => {
    expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    messages.push(message);
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("tick feed", () => {
  it("sends known values at once with full true", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    expect(messages).toEqual([
      {
        kind: "ticks",
        full: true,
        items: [{ token: 1, ltp: 10, receivedAt: 1 }],
      },
    ]);
  });

  it("sends only a new token when a list grows", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    source.latest.set(2, tick(2, 20));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    feed.subscribe([
      { token: 1, mode: "ltp" },
      { token: 2, mode: "ltp" },
    ]);
    expect(messages).toEqual([
      {
        kind: "ticks",
        full: true,
        items: [{ token: 2, ltp: 20, receivedAt: 1 }],
      },
    ]);
  });

  it("sends nothing for an unchanged list", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    expect(messages).toEqual([]);
  });

  it("sends only changed fields", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10, 1));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    source.emit([{ token: 1, ltp: 11, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(messages).toEqual([
      {
        kind: "ticks",
        full: false,
        items: [{ token: 1, ltp: 11, receivedAt: 2 }],
      },
    ]);
  });

  it("ignores receivedAt alone", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10, 1));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    source.emit([{ token: 1, ltp: 10, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(messages).toEqual([]);
  });

  it("compares depth by values", () => {
    const source = new FakeSource();
    source.latest.set(1, {
      ...tick(1, 10),
      depth: { buy: [{ quantity: 1, price: 9, orders: 1 }], sell: [] },
    });
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "full" }]);
    messages.length = 0;
    source.emit([
      {
        token: 1,
        ltp: 10,
        receivedAt: 2,
        depth: { buy: [{ quantity: 1, price: 9, orders: 1 }], sell: [] },
      },
    ]);
    vi.advanceTimersByTime(500);
    expect(messages).toEqual([]);
  });

  it("sends null for a lost field", () => {
    const source = new FakeSource();
    source.latest.set(1, {
      ...tick(1, 10),
      volume: 100,
    });
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "quote" }]);
    messages.length = 0;
    source.emit([{ token: 1, ltp: 10, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(messages).toEqual([
      {
        kind: "ticks",
        full: false,
        items: [{ token: 1, volume: null, receivedAt: 2 }],
      },
    ]);
  });

  it("sends ltp null after logout", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    source.latest.delete(1);
    source.status("idle");
    vi.advanceTimersByTime(500);
    expect(messages).toEqual([
      { kind: "ticks", full: false, items: [{ token: 1, ltp: null }] },
    ]);
  });

  it("sends only ltp, quote or full fields for each mode", () => {
    const source = new FakeSource();
    source.latest.set(1, {
      ...tick(1, 10),
      volume: 100,
      oi: 50,
      depth: { buy: [], sell: [] },
    });
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    expect(messages[0]).toEqual({
      kind: "ticks",
      full: true,
      items: [{ token: 1, ltp: 10, receivedAt: 1 }],
    });
    messages.length = 0;
    feed.subscribe([{ token: 1, mode: "quote" }]);
    expect(messages[0]?.kind).toBe("ticks");
    expect(messages[0]?.kind === "ticks" && messages[0].items[0]).toEqual({
      token: 1,
      ltp: 10,
      receivedAt: 1,
      volume: 100,
    });
    messages.length = 0;
    feed.subscribe([{ token: 1, mode: "full" }]);
    expect(messages[0]?.kind === "ticks" && messages[0].items[0]).toEqual({
      token: 1,
      ltp: 10,
      receivedAt: 1,
      volume: 100,
      oi: 50,
      depth: { buy: [], sell: [] },
    });
  });

  it("becomes visible and sends waiting changes at once", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    feed.visibility(false);
    source.emit([{ token: 1, ltp: 11, receivedAt: 2 }]);
    vi.advanceTimersByTime(1_999);
    expect(messages).toEqual([]);
    feed.visibility(true);
    expect(messages).toEqual([
      {
        kind: "ticks",
        full: false,
        items: [{ token: 1, ltp: 11, receivedAt: 2 }],
      },
    ]);
  });

  it("keeps the old list after subscribeError", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    messages.length = 0;
    source.throwSubscribe = true;
    feed.subscribe([{ token: 1, mode: "full" }]);
    expect(messages[0]?.kind).toBe("subscribeError");
    source.throwSubscribe = false;
    source.emit([{ token: 1, ltp: 11, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(messages.at(-1)).toEqual({
      kind: "ticks",
      full: false,
      items: [{ token: 1, ltp: 11, receivedAt: 2 }],
    });
  });

  it("leaves no timers after close", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    source.emit([{ token: 1, ltp: 11, receivedAt: 2 }]);
    feed.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores subscribe and visibility after close", () => {
    const source = new FakeSource();
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.close();
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    feed.visibility(false);
    expect(source.owners.has("page:p")).toBe(false);
    expect(messages).toEqual([]);
  });

  it("leaves no timers when nothing changes", () => {
    const source = new FakeSource();
    source.latest.set(1, tick(1, 10));
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe([{ token: 1, mode: "ltp" }]);
    source.emit([{ token: 1, ltp: 10, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(vi.getTimerCount()).toBe(0);
    expect(messages).toHaveLength(1);
  });

  it("limits visible changes to at most two batches per second", () => {
    const source = new FakeSource();
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.subscribe(
      Array.from({ length: 200 }, (_, index) => ({
        token: index + 1,
        mode: "ltp" as const,
      })),
    );
    for (let step = 1; step <= 200; step += 1) {
      const ticks = Array.from({ length: 200 }, (_, index) => ({
        token: index + 1,
        ltp: step,
        receivedAt: step,
      }));
      source.emit(ticks);
      vi.advanceTimersByTime(50);
    }
    const batches = messages.filter((message) => message.kind === "ticks");
    expect(batches.length).toBeLessThanOrEqual(21);
    expect(
      batches.at(-1)?.kind === "ticks" && batches.at(-1)?.items[199],
    ).toEqual({
      token: 200,
      ltp: 200,
      receivedAt: 200,
    });
  });

  it("limits hidden changes to at most one batch every two seconds", () => {
    const source = new FakeSource();
    const messages: WorkerMessage[] = [];
    const feed = createTickFeed(source, "p", sent(messages));
    feed.visibility(false);
    feed.subscribe(
      Array.from({ length: 200 }, (_, index) => ({
        token: index + 1,
        mode: "ltp" as const,
      })),
    );
    for (let step = 1; step <= 200; step += 1) {
      const ticks = Array.from({ length: 200 }, (_, index) => ({
        token: index + 1,
        ltp: step,
        receivedAt: step,
      }));
      source.emit(ticks);
      vi.advanceTimersByTime(50);
    }
    const batches = messages.filter((message) => message.kind === "ticks");
    expect(batches.length).toBeLessThanOrEqual(6);
    expect(
      batches.at(-1)?.kind === "ticks" && batches.at(-1)?.items[199],
    ).toEqual({
      token: 200,
      ltp: 200,
      receivedAt: 200,
    });
  });
});
