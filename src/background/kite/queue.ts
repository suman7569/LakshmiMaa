import { KiteApiError } from "./errors";

type QueueItem = {
  signal?: AbortSignal;
  endpoint: string;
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
    endpoint = "queue",
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(new KiteApiError("cancelled", endpoint, false));
    }
    return new Promise<T>((resolve, reject) => {
      signal?.addEventListener(
        "abort",
        () => reject(new KiteApiError("cancelled", endpoint, false)),
        { once: true },
      );
      this.items.push({
        ...(signal ? { signal } : {}),
        endpoint,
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
        item.reject(new KiteApiError("cancelled", item.endpoint, false));
        continue;
      }
      let startAt: number;
      while (true) {
        const now = Date.now();
        startAt = Math.max(now, this.nextStart, this.pausedUntil);
        if (startAt <= now) {
          break;
        }
        try {
          await sleep(startAt - now, item.signal, item.endpoint);
        } catch (error) {
          item.reject(error);
          continue;
        }
      }
      if (item.signal?.aborted) {
        item.reject(new KiteApiError("cancelled", item.endpoint, false));
        continue;
      }
      this.nextStart =
        Math.max(startAt, Date.now()) + this.interval + this.safety;
      void Promise.resolve().then(item.task).then(item.resolve, item.reject);
    }
    this.running = false;
  }
}

function sleep(
  ms: number,
  signal?: AbortSignal,
  endpoint = "queue",
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new KiteApiError("cancelled", endpoint, false));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
