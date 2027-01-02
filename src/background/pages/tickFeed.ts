import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import type {
  AppError,
  TickChange,
  WorkerMessage,
} from "../../shared/messages";
import { toAppError } from "./errors";

export type TickSource = {
  setSubscriptions(
    ownerId: string,
    items: { token: number; mode: Mode }[],
  ): void;
  removeOwner(ownerId: string): void;
  getLatest(token: number): Tick | undefined;
  onTicks(callback: (ticks: Tick[]) => void): () => void;
  onStatus(callback: (status: StreamStatus) => void): () => void;
};

type Feed = {
  subscribe(items: { token: number; mode: Mode }[]): void;
  visibility(visible: boolean): void;
  close(removeOwner?: boolean): void;
};

type GlobalState = {
  feeds: Set<FeedState>;
  unsubscribe: () => void;
};
type FeedState = {
  pageId: string;
  source: TickSource;
  send: (message: WorkerMessage) => void;
  items: Map<number, Mode>;
  lastSent: Map<number, TickChange>;
  pending: Set<number>;
  visible: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
  statusUnsubscribe?: () => void;
};

const VISIBLE_MS = 500;
const HIDDEN_MS = 2_000;
const globals = new WeakMap<TickSource, GlobalState>();

export function createTickFeed(
  source: TickSource,
  pageId: string,
  send: (message: WorkerMessage) => void,
): Feed {
  const state: FeedState = {
    pageId,
    source,
    send,
    items: new Map(),
    lastSent: new Map(),
    pending: new Set(),
    visible: true,
    timer: undefined,
    closed: false,
  };
  let global = globals.get(source);
  if (!global) {
    const next: GlobalState = {
      feeds: new Set(),
      unsubscribe: () => undefined,
    };
    next.unsubscribe = source.onTicks((ticks) => {
      for (const feed of next.feeds) {
        receiveTicks(feed, ticks);
      }
    });
    global = next;
    globals.set(source, next);
  }
  global.feeds.add(state);
  state.statusUnsubscribe = source.onStatus(() => {
    if (!state.closed) {
      checkAll(state);
    }
  });

  return {
    subscribe(items) {
      subscribe(state, items);
    },
    visibility(visible) {
      visibility(state, visible);
    },
    close(removeOwner = true) {
      close(state, global!, removeOwner);
    },
  };
}

function subscribe(
  state: FeedState,
  items: { token: number; mode: Mode }[],
): void {
  if (state.closed) {
    return;
  }
  const next = normalize(items);
  const old = state.items;
  try {
    state.source.setSubscriptions(`page:${state.pageId}`, items);
  } catch (error) {
    const appError: AppError = toAppError(error);
    state.send({ kind: "subscribeError", error: appError });
    return;
  }
  const initial: TickChange[] = [];
  for (const [token, mode] of next) {
    if (old.get(token) !== mode) {
      const latest = state.source.getLatest(token);
      if (latest) {
        const change = fieldsFor(latest, mode, true);
        initial.push(change);
        state.lastSent.set(token, change);
      }
    }
  }
  for (const token of old.keys()) {
    if (!next.has(token)) {
      state.lastSent.delete(token);
    }
  }
  state.items = next;
  if (initial.length) {
    state.send({ kind: "ticks", full: true, items: initial });
  }
}

function normalize(items: { token: number; mode: Mode }[]) {
  const result = new Map<number, Mode>();
  const rank = { ltp: 1, quote: 2, full: 3 };
  for (const item of items) {
    const old = result.get(item.token);
    if (!old || rank[item.mode] > rank[old]) {
      result.set(item.token, item.mode);
    }
  }
  return result;
}

function receiveTicks(state: FeedState, ticks: Tick[]): void {
  if (state.closed) {
    return;
  }
  for (const tick of ticks) {
    if (state.items.has(tick.token) && hasChanged(state, tick.token)) {
      state.pending.add(tick.token);
    }
  }
  schedule(state);
}

function checkAll(state: FeedState): void {
  for (const token of state.items.keys()) {
    const mode = state.items.get(token)!;
    const previous = state.lastSent.get(token);
    const latest = state.source.getLatest(token);
    if (
      !latest
        ? previous && previous.ltp !== null
        : changedFields(latest, mode, previous) !== undefined
    ) {
      state.pending.add(token);
    }
  }
  schedule(state);
}

function visibility(state: FeedState, visible: boolean): void {
  if (state.closed) {
    return;
  }
  if (state.visible === visible) {
    return;
  }
  state.visible = visible;
  if (!visible && state.pending.size && state.timer) {
    clearTimeout(state.timer);
    state.timer = undefined;
    schedule(state);
  }
  if (visible && state.pending.size) {
    clearTimeout(state.timer);
    state.timer = undefined;
    flush(state);
  }
}

function schedule(state: FeedState): void {
  if (state.closed || state.timer || !state.pending.size) {
    return;
  }
  const delay = state.visible ? VISIBLE_MS : HIDDEN_MS;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    flush(state);
  }, delay);
}

function flush(state: FeedState): void {
  const items: TickChange[] = [];
  for (const token of state.pending) {
    const mode = state.items.get(token);
    if (!mode) {
      continue;
    }
    const latest = state.source.getLatest(token);
    const previous = state.lastSent.get(token);
    if (!latest) {
      if (previous && previous.ltp !== null) {
        items.push({ token, ltp: null });
        state.lastSent.set(token, { token, ltp: null });
      }
      continue;
    }
    const change = changedFields(latest, mode, previous);
    if (change) {
      items.push(change);
      state.lastSent.set(token, {
        ...previous,
        ...change,
      });
    }
  }
  state.pending.clear();
  if (items.length) {
    state.send({ kind: "ticks", full: false, items });
  }
  schedule(state);
}

function changedFields(
  tick: Tick,
  mode: Mode,
  previous: TickChange | undefined,
): TickChange | undefined {
  const fields = fieldNames(mode);
  const change: TickChange = { token: tick.token };
  let changed = false;
  for (const field of fields) {
    if (field === "receivedAt") {
      continue;
    }
    const current = tick[field];
    const old = previous?.[field];
    if (current === undefined) {
      if (old !== undefined && old !== null) {
        (change as Record<string, unknown>)[field] = null;
        changed = true;
      }
    } else if (
      current !== old &&
      (field !== "depth" || !depthEqual(current, old))
    ) {
      (change as Record<string, unknown>)[field] = current;
      changed = true;
    }
  }
  if (!changed) {
    return undefined;
  }
  change.receivedAt = tick.receivedAt;
  return change;
}

function fieldsFor(tick: Tick, mode: Mode, full: boolean): TickChange {
  const change: TickChange = { token: tick.token };
  for (const field of fieldNames(mode)) {
    const value = tick[field];
    if (value !== undefined) {
      (change as Record<string, unknown>)[field] = value;
    }
  }
  if (full) {
    return change;
  }

  return change;
}

function hasChanged(state: FeedState, token: number): boolean {
  const mode = state.items.get(token);
  if (!mode) {
    return false;
  }
  const latest = state.source.getLatest(token);
  return (
    latest !== undefined &&
    changedFields(latest, mode, state.lastSent.get(token)) !== undefined
  );
}

function depthEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (
    !left ||
    !right ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return false;
  }
  const a = left as { buy?: unknown[]; sell?: unknown[] };
  const b = right as { buy?: unknown[]; sell?: unknown[] };
  return (
    JSON.stringify(a.buy) === JSON.stringify(b.buy) &&
    JSON.stringify(a.sell) === JSON.stringify(b.sell)
  );
}

function fieldNames(mode: Mode): (keyof Omit<Tick, "token">)[] {
  const base: (keyof Omit<Tick, "token">)[] = ["ltp", "receivedAt"];
  if (mode === "ltp") {
    return base;
  }
  const quote: (keyof Omit<Tick, "token">)[] = [
    ...base,
    "lastQuantity",
    "averagePrice",
    "volume",
    "buyQuantity",
    "sellQuantity",
    "open",
    "high",
    "low",
    "close",
  ];
  if (mode === "quote") {
    return quote;
  }
  return [...quote, "oi", "lastTradeTime", "exchangeTime", "depth"];
}

function close(
  state: FeedState,
  global: GlobalState,
  removeOwner = true,
): void {
  if (state.closed) {
    return;
  }
  state.closed = true;
  clearTimeout(state.timer);
  state.statusUnsubscribe?.();
  global.feeds.delete(state);
  if (removeOwner) {
    state.source.removeOwner(`page:${state.pageId}`);
  }
  if (global.feeds.size === 0) {
    global.unsubscribe();
    globals.delete(state.source);
  }
}
