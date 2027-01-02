import { KiteApiError } from "./errors";

type QueueItem = {
  signal?: AbortSignal;
  task: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};

export class RequestQueue {
  private readonly interval: number;
  private readonly safety: number;
  private nextStart = 0;
  private pausedUntil = 0;
  private readonly items: QueueItem[] = [];
  private running = false;

  constructor(interval: number, safety: number) {
    this.interval = interval;
    this.safety = safety;
  }

  execute<T>(
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new KiteApiError("cancelled", "queue", false));
    }
    return new Promise<T>((resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => reject(new KiteApiError("cancelled", "queue", false)),
        { once: true },
      );
      this.items.push({
        ...(signal ? { signal } : {}),
        task,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      void this.run();
    });
  }

  pauseUntil(timestamp: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, timestamp);
  }

  private async run(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    while (this.items.length > 0) {
      const item = this.items.shift();
      if (!item) {
        break;
      }
      if (item.signal?.aborted) {
        item.reject(new KiteApiError("cancelled", "queue", false));
        continue;
      }
      const now = Date.now();
      const startAt = Math.max(now, this.nextStart, this.pausedUntil);
      if (startAt > now) {
        await sleep(startAt - now, item.signal);
      }
      if (item.signal?.aborted) {
        item.reject(new KiteApiError("cancelled", "queue", false));
        continue;
      }
      this.nextStart =
        Math.max(startAt, Date.now()) + this.interval + this.safety;
      try {
        item.resolve(await item.task());
      } catch (error) {
        item.reject(error);
      }
    }
    this.running = false;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new KiteApiError("cancelled", "queue", false));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
