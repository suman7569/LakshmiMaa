import type { AppError, TickChange } from "../messages";
import type { Mode, StreamStatus, Tick } from "../types/stream";
import type { PageClient } from "./pageClient";

type Listener = (tick: Tick | undefined) => void;
type Use = { mode: Mode; listeners: Map<Listener, Mode> };

export class TickStore {
  private readonly uses = new Map<number, Use>();
  private readonly ticks = new Map<number, Tick>();
  private subscribeTimer: ReturnType<typeof setTimeout> | undefined;
  private lastSent: { token: number; mode: Mode }[] = [];
  private status: StreamStatus = "idle";
  private subscribeError: AppError | undefined;
  private statusListeners = new Set<() => void>();
  private errorListeners = new Set<() => void>();

  constructor(private readonly client: PageClient) {
    client.onTicks((full, changes) => this.apply(full, changes));
    client.onStatus((status) => {
      this.status = status;
      if (status === "loginNeeded") {
        this.ticks.clear();
        for (const token of this.uses.keys()) {
          this.emitTick(token);
        }
      }
      this.emitStatus();
    });
    client.onSubscribeError((error) => {
      this.subscribeError = error;
      this.emitError();
    });
  }

  use(token: number | undefined, mode: Mode, listener: Listener): () => void {
    if (token === undefined) {
      return () => undefined;
    }
    let use = this.uses.get(token);
    if (!use) {
      use = { mode, listeners: new Map() };
      this.uses.set(token, use);
    } else if (rank(mode) > rank(use.mode)) {
      use.mode = mode;
    }
    use.listeners.set(listener, mode);
    this.scheduleSubscriptions();
    return () => {
      use!.listeners.delete(listener);
      if (use!.listeners.size === 0) {
        this.uses.delete(token);
        this.ticks.delete(token);
        this.scheduleSubscriptions();
        this.emitTick(token);
      } else {
        use!.mode = highestMode(use!.listeners);
        this.scheduleSubscriptions();
      }
    };
  }

  getTick(token: number): Tick | undefined {
    return this.ticks.get(token);
  }

  getStatus(): StreamStatus {
    return this.status;
  }

  getSubscribeError(): AppError | undefined {
    return this.subscribeError;
  }

  onStatus(listener: () => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onSubscribeError(listener: () => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  private scheduleSubscriptions(): void {
    clearTimeout(this.subscribeTimer);
    this.subscribeTimer = setTimeout(() => {
      this.subscribeTimer = undefined;
      const next = Array.from(this.uses, ([token, use]) => ({
        token,
        mode: use.mode,
      }));
      const same =
        next.length === this.lastSent.length &&
        next.every((item, index) => {
          const old = this.lastSent[index];
          return old?.token === item.token && old.mode === item.mode;
        });
      if (same) {
        return;
      }
      this.lastSent = next;
      this.subscribeError = undefined;
      this.emitError();
      this.client.setSubscriptions(next);
    }, 20);
  }

  private apply(full: boolean, changes: TickChange[]): void {
    const changed = new Set<number>();
    for (const change of changes) {
      if (!this.uses.has(change.token)) {
        continue;
      }
      if (full) {
        const tick = tickFrom(change);
        if (tick) {
          this.ticks.set(change.token, tick);
        } else {
          this.ticks.delete(change.token);
        }
      } else {
        const old = this.ticks.get(change.token);
        if (change.ltp === null) {
          this.ticks.delete(change.token);
        } else if (change.ltp !== undefined || old) {
          const next = { ...(old ?? {}), ...change } as Tick;
          if (next.ltp === undefined) {
            continue;
          }
          for (const key of Object.keys(next)) {
            if ((next as Record<string, unknown>)[key] === null) {
              delete (next as Record<string, unknown>)[key];
            }
          }
          this.ticks.set(change.token, next);
        } else {
          continue;
        }
      }
      changed.add(change.token);
    }
    for (const token of changed) {
      this.emitTick(token);
    }
  }

  private emitTick(token: number): void {
    const use = this.uses.get(token);
    if (!use) {
      return;
    }
    for (const listener of use.listeners.keys()) {
      listener(this.ticks.get(token));
    }
  }

  private emitStatus(): void {
    for (const listener of this.statusListeners) {
      listener();
    }
  }

  private emitError(): void {
    for (const listener of this.errorListeners) {
      listener();
    }
  }
}

function rank(mode: Mode): number {
  return mode === "ltp" ? 1 : mode === "quote" ? 2 : 3;
}

function highestMode(listeners: Map<Listener, Mode>): Mode {
  let result: Mode = "ltp";
  for (const mode of listeners.values()) {
    if (rank(mode) > rank(result)) {
      result = mode;
    }
  }
  return result;
}

function tickFrom(change: TickChange): Tick | undefined {
  if (change.ltp === null || change.ltp === undefined) {
    return undefined;
  }
  const result = { ...change } as Tick;
  for (const key of Object.keys(result)) {
    if ((result as Record<string, unknown>)[key] === null) {
      delete (result as Record<string, unknown>)[key];
    }
  }
  return result;
}
