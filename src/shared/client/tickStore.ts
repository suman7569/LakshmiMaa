import type { AppError, TickChange } from "../messages";
import type { Mode, StreamStatus, Tick } from "../types/stream";
import type { PageClient } from "./pageClient";

type Listener = () => void;

const GROUP_MS = 20;
const RANK: Record<Mode, number> = { ltp: 1, quote: 2, full: 3 };

export function higherMode(first: Mode | undefined, second: Mode): Mode {
  return first && RANK[first] >= RANK[second] ? first : second;
}

/** The latest prices of one page, and who on the page needs them. */
export class TickStore {
  private readonly client: PageClient;
  private readonly uses = new Map<number, Map<Listener, Mode>>();
  private readonly ticks = new Map<number, Tick>();
  private readonly statusListeners = new Set<Listener>();
  private readonly problemListeners = new Set<Listener>();
  private groupTimer: ReturnType<typeof setTimeout> | undefined;
  private sent = new Map<number, Mode>();
  private status: StreamStatus = "idle";
  private problem: AppError | undefined;

  constructor(client: PageClient) {
    this.client = client;
    client.onTicks((full, changes) => this.receive(full, changes));
    client.onStatus((status) => {
      this.status = status;
      if (status === "loginNeeded") {
        const tokens = [...this.ticks.keys()];
        this.ticks.clear();
        this.notify(tokens);
      }
      call(this.statusListeners);
    });
    client.onProblem((problem) => {
      this.problem = problem;
      call(this.problemListeners);
    });
  }

  /** Returns a release function. A listener can use many tokens. */
  use(token: number, mode: Mode, listener: Listener): () => void {
    const listeners = this.uses.get(token) ?? new Map<Listener, Mode>();
    listeners.set(listener, mode);
    this.uses.set(token, listeners);
    this.schedule();
    return () => {
      listeners.delete(listener);
      this.schedule();
    };
  }

  readonly getTick = (token: number): Tick | undefined => this.ticks.get(token);
  readonly getStatus = (): StreamStatus => this.status;
  readonly getProblem = (): AppError | undefined => this.problem;
  readonly onStatus = (listener: Listener) =>
    subscribe(this.statusListeners, listener);
  readonly onProblem = (listener: Listener) =>
    subscribe(this.problemListeners, listener);

  /** Waits a moment, so a quick remount keeps its price and sends nothing. */
  private schedule(): void {
    this.groupTimer ??= setTimeout(() => {
      this.groupTimer = undefined;
      this.applyUses();
    }, GROUP_MS);
  }

  private applyUses(): void {
    const next = new Map<number, Mode>();
    for (const [token, listeners] of this.uses) {
      let highest: Mode | undefined;
      for (const mode of listeners.values()) {
        highest = higherMode(highest, mode);
      }
      if (highest) {
        next.set(token, highest);
      } else {
        this.uses.delete(token);
        this.ticks.delete(token);
      }
    }
    const same =
      next.size === this.sent.size &&
      [...next].every(([token, mode]) => this.sent.get(token) === mode);
    if (same) {
      return;
    }
    this.sent = next;
    if (this.problem) {
      this.problem = undefined;
      call(this.problemListeners);
    }
    this.client.setSubscriptions(
      Array.from(next, ([token, mode]) => ({ token, mode })),
    );
  }

  private receive(full: boolean, changes: TickChange[]): void {
    const changed: number[] = [];
    for (const change of changes) {
      const { token } = change;
      if (!this.uses.has(token)) {
        continue;
      }
      const next = merge(full ? undefined : this.ticks.get(token), change);
      if (next) {
        this.ticks.set(token, next);
      } else if (!this.ticks.delete(token)) {
        continue;
      }
      changed.push(token);
    }
    this.notify(changed);
  }

  /** Calls each listener once, also if several of its tokens changed. */
  private notify(tokens: number[]): void {
    const listeners = new Set<Listener>();
    for (const token of tokens) {
      for (const listener of this.uses.get(token)?.keys() ?? []) {
        listeners.add(listener);
      }
    }
    call(listeners);
  }
}

/** A new tick, or undefined if there is no price. null clears a field. */
function merge(old: Tick | undefined, change: TickChange): Tick | undefined {
  const fields = { ...old, ...change };
  if (fields.ltp === undefined || fields.ltp === null) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== null && value !== undefined,
    ),
  ) as Tick;
}

function subscribe(listeners: Set<Listener>, listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function call(listeners: Set<Listener>): void {
  for (const listener of [...listeners]) {
    listener();
  }
}
