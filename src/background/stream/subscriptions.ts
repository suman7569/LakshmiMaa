import type { Mode } from "../../shared/types/stream";
import { StreamError } from "./errors";

export type SubscriptionItem = { token: number; mode: Mode };
export type SubscriptionPlan = {
  unsubscribe: number[];
  subscribe: number[];
  mode: { mode: Mode; tokens: number[] }[];
};
const MODE_RANK = { ltp: 1, quote: 2, full: 3 } as const;
const OWNERS = new Map<string, Map<number, Mode>>();
let sent = new Map<number, Mode>();

export function setSubscriptions(
  ownerId: string,
  items: SubscriptionItem[],
): void {
  const next = new Map<number, Mode>();
  for (const item of items) {
    if (
      !Number.isInteger(item.token) ||
      item.token <= 0 ||
      ![1, 2, 4, 5, 9].includes(item.token & 0xff) ||
      !(item.mode in MODE_RANK)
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
}

export function currentSent(): Map<number, Mode> {
  return new Map(sent);
}

export function removeOwner(ownerId: string): void {
  OWNERS.delete(ownerId);
}

export function getDesired(): Map<number, Mode> {
  return highest(OWNERS);
}

export function difference(
  desired: Map<number, Mode>,
  current: Map<number, Mode> = sent,
): SubscriptionPlan {
  const unsubscribe: number[] = [];
  const subscribe: number[] = [];
  const mode: { mode: Mode; tokens: number[] }[] = [];
  for (const token of current.keys()) {
    if (!desired.has(token)) {
      unsubscribe.push(token);
    }
  }
  for (const [token, modeValue] of desired) {
    const old = current.get(token);
    if (!old) {
      subscribe.push(token);
      mode.push({ mode: modeValue, tokens: [token] });
    } else if (old !== modeValue) {
      mode.push({ mode: modeValue, tokens: [token] });
    }
  }
  const grouped = new Map<Mode, number[]>();
  for (const item of mode) {
    grouped.set(item.mode, [...(grouped.get(item.mode) ?? []), ...item.tokens]);
  }
  return {
    unsubscribe,
    subscribe,
    mode: Array.from(grouped, ([modeValue, tokens]) => ({
      mode: modeValue,
      tokens,
    })),
  };
}

export function markSent(desired: Map<number, Mode>): void {
  sent = new Map(desired);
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
