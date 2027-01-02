import { describe, expect, it, vi } from "vitest";
import { LIMITS } from "./limits";
import { RequestQueue } from "./queue";

describe("RequestQueue", () => {
  it("starts 20 requests in each queue with even spacing", async () => {
    vi.useFakeTimers();
    const queues = [
      new RequestQueue(LIMITS.general.interval, LIMITS.general.safety),
      new RequestQueue(LIMITS.quote.interval, LIMITS.quote.safety),
      new RequestQueue(LIMITS.historical.interval, LIMITS.historical.safety),
    ];
    for (const queue of queues) {
      const starts: number[] = [];
      const calls = Array.from({ length: 20 }, () =>
        queue.execute(undefined, async () => {
          starts.push(Date.now());
        }),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      await Promise.all(calls);
      expect(starts).toHaveLength(20);
      expect(starts[19]! - starts[0]!).toBeGreaterThanOrEqual(
        (queue as unknown as { interval: number }).interval * 19,
      );
    }
    vi.useRealTimers();
  });

  it("pauses only the requested queue", async () => {
    vi.useFakeTimers();
    const quote = new RequestQueue(1_000, 25);
    const general = new RequestQueue(100, 10);
    quote.pauseUntil(Date.now() + 2_000);
    const quoteCall = quote.execute(undefined, async () => "quote");
    const generalCall = general.execute(undefined, async () => "general");
    await vi.advanceTimersByTimeAsync(500);
    await expect(generalCall).resolves.toBe("general");
    let quoteDone = false;
    void quoteCall.then(() => {
      quoteDone = true;
    });
    expect(quoteDone).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(quoteCall).resolves.toBe("quote");
    vi.useRealTimers();
  });

  it("does not send a cancelled waiting request", async () => {
    vi.useFakeTimers();
    const queue = new RequestQueue(100, 10);
    let resolveFirst: (() => void) | undefined;
    const first = queue.execute(
      undefined,
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const controller = new AbortController();
    let sent = false;
    const waiting = queue.execute(
      controller.signal,
      async () => {
        sent = true;
      },
      "profile",
    );
    controller.abort();
    await expect(waiting).rejects.toMatchObject({
      code: "cancelled",
      endpoint: "profile",
    });
    resolveFirst?.();
    await first;
    expect(sent).toBe(false);
    vi.useRealTimers();
  });

  it("skips cancellation during a slot sleep and runs later items", async () => {
    vi.useFakeTimers();
    const queue = new RequestQueue(100, 25);
    const starts: string[] = [];
    const a = queue.execute(undefined, async () => {
      starts.push("A");
    });
    await a;
    const controller = new AbortController();
    const b = queue.execute(controller.signal, async () => {
      starts.push("B");
    });
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    await expect(b).rejects.toMatchObject({ code: "cancelled" });
    const c = queue.execute(undefined, async () => {
      starts.push("C");
    });
    await vi.advanceTimersByTimeAsync(250);
    await c;
    expect(starts).toEqual(["A", "C"]);
    vi.useRealTimers();
  });

  it("starts the next task without waiting for the previous task to finish", async () => {
    vi.useFakeTimers();
    const queue = new RequestQueue(100, 25);
    let finishA: (() => void) | undefined;
    const a = queue.execute(undefined, () => {
      return new Promise<void>((resolve) => {
        finishA = resolve;
      });
    });
    await vi.advanceTimersByTimeAsync(125);
    const b = queue.execute(undefined, async () => "B");
    await vi.advanceTimersByTimeAsync(125);
    await expect(b).resolves.toBe("B");
    finishA?.();
    await a;
    vi.useRealTimers();
  });

  it("rechecks pauseUntil after a sleep", async () => {
    vi.useFakeTimers();
    const queue = new RequestQueue(100, 25);
    queue.pauseUntil(Date.now() + 500);
    const starts: number[] = [];
    const a = queue.execute(undefined, async () => {
      starts.push(Date.now());
    });
    await vi.advanceTimersByTimeAsync(250);
    queue.pauseUntil(Date.now() + 500);
    await vi.advanceTimersByTimeAsync(500);
    await a;
    expect(starts[0]).toBeGreaterThanOrEqual(750);
    vi.useRealTimers();
  });
});
