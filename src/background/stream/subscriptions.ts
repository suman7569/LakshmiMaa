import type { Mode } from "../../shared/types/stream";
import { StreamError } from "./errors";

export type SubscriptionItem = { token: number; mode: Mode };
export type SubscriptionPlan = {
  unsubscribe: number[];
  subscribe: number[];
  mode: { mode: Mode; tokens: number[] }[];
};
const MODE_RANK = { ltp: 1, quote: 2, full: 3 } as const;
const MAX_TOKEN = 0xffffffff;
const OWNERS = new Map<string, Map<number, Mode>>();
let sent = new Map<number, Mode>();
let desired = new Map<number, Mode>();

export function setSubscriptions(
  ownerId: string,
  items: SubscriptionItem[],
): void {
  const next = new Map<number, Mode>();
  for (const item of items) {
    if (
      !Number.isInteger(item.token) ||
      item.token <= 0 ||
      item.token > MAX_TOKEN ||
      ![1, 2, 4, 5, 9].includes(item.token & 0xff) ||
      !Object.hasOwn(MODE_RANK, item.mode)
    ) {
      throw new StreamError("invalidSubscription");
    }

    const old = next.get(item.token);
    if (!old || MODE_RANK[item.mode] > MODE_RANK[old]) {
      next.set(item.token, item.mode);
    }
  }

  const trial = new Map(OWNERS);
  if (next.size === 0) {
    trial.delete(ownerId);
  } else {
    trial.set(ownerId, next);
  }

  const combined = highest(trial);
  if (combined.size > 3000) {
    throw new StreamError("tooManyInstruments");
  }
  if (next.size === 0) {
    OWNERS.delete(ownerId);
  } else {
    OWNERS.set(ownerId, next);
  }
  desired = combined;
}

export function removeOwner(ownerId: string): void {
  OWNERS.delete(ownerId);
  desired = highest(OWNERS);
}

/** Highest mode for each token. Rebuilt only when subscriptions change. */
export function getDesired(): ReadonlyMap<number, Mode> {
  return desired;
}

export function difference(
  next: ReadonlyMap<number, Mode>,
  current: ReadonlyMap<number, Mode> = sent,
): SubscriptionPlan {
  const unsubscribe = Array.from(current.keys()).filter(
    (token) => !next.has(token),
  );
  const subscribe: number[] = [];
  const modes = new Map<Mode, number[]>();
  for (const [token, mode] of next) {
    const old = current.get(token);
    if (!old) {
      subscribe.push(token);
    }
    if (old !== mode) {
      const tokens = modes.get(mode) ?? [];
      tokens.push(token);
      modes.set(mode, tokens);
    }
  }
  return {
    unsubscribe,
    subscribe,
    mode: Array.from(modes, ([mode, tokens]) => ({ mode, tokens })),
  };
}

export function markSent(next: ReadonlyMap<number, Mode>): void {
  sent = new Map(next);
}

export function clearSent(): void {
  sent = new Map();
}

function highest(owners: Map<string, Map<number, Mode>>): Map<number, Mode> {
  const result = new Map<number, Mode>();
  for (const items of owners.values()) {
    for (const [token, mode] of items) {
      const old = result.get(token);
      if (!old || MODE_RANK[mode] > MODE_RANK[old]) {
        result.set(token, mode);
      }
    }
  }
  return result;
}
