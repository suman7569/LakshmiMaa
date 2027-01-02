import { useCallback, useMemo, useSyncExternalStore } from "react";
import type {
  AppError,
  RequestInput,
  RequestName,
  RequestOutput,
} from "../messages";
import type { KiteStatus } from "../types/kite";
import type { Mode, StreamStatus, Tick } from "../types/stream";
import { PageRequestError } from "./errors";
import { getKiteStatus, subscribeKiteStatus } from "./kiteStatusStore";
import { client, tickStore } from "./shared";
import { higherMode } from "./tickStore";

/** The latest tick of one token. undefined as token uses nothing. */
export function useTick(
  token: number | undefined,
  mode: Mode,
): Tick | undefined {
  const subscribe = useCallback(
    (listener: () => void) =>
      token === undefined
        ? () => undefined
        : tickStore.use(token, mode, listener),
    [token, mode],
  );
  return useSyncExternalStore(subscribe, () =>
    token === undefined ? undefined : tickStore.getTick(token),
  );
}

/** The latest ticks of a list. A new array with the same content is fine. */
export function useTicks(
  items: readonly { token: number; mode: Mode }[],
): ReadonlyMap<number, Tick> {
  const key = JSON.stringify(items.map(({ token, mode }) => [token, mode]));
  const view = useMemo(() => createTicksView(key), [key]);
  return useSyncExternalStore(view.subscribe, view.getSnapshot);
}

export function useStreamStatus(): StreamStatus {
  return useSyncExternalStore(tickStore.onStatus, tickStore.getStatus);
}

/** Why the last subscription failed, or that the extension was updated. */
export function useSubscribeError(): AppError | undefined {
  return useSyncExternalStore(tickStore.onProblem, tickStore.getProblem);
}

export function useKiteStatus(): KiteStatus | undefined {
  return useSyncExternalStore(subscribeKiteStatus, getKiteStatus);
}

export type RequestState<T> = {
  data: T | undefined;
  error: PageRequestError | undefined;
  loading: boolean;
};

/** Sends the request when the component mounts or the payload changes. */
export function useRequest<N extends RequestName>(
  name: N,
  payload: RequestInput<N>,
): RequestState<RequestOutput<N>> & { retry: () => void } {
  // Compared by content, so an inline object does not send it again.
  const key = JSON.stringify(payload);
  const view = useMemo(
    () => createRequestView(name, JSON.parse(key) as RequestInput<N>),
    [name, key],
  );
  const state = useSyncExternalStore(view.subscribe, view.getSnapshot);
  return { ...state, retry: view.retry };
}

function createTicksView(key: string) {
  const items = JSON.parse(key) as [number, Mode][];
  const modes = new Map<number, Mode>();
  for (const [token, mode] of items) {
    modes.set(token, higherMode(modes.get(token), mode));
  }
  let snapshot: ReadonlyMap<number, Tick> = new Map();

  return {
    subscribe(listener: () => void) {
      const releases = Array.from(modes, ([token, mode]) =>
        tickStore.use(token, mode, listener),
      );
      return () => releases.forEach((release) => release());
    },
    /** Returns the same map until one of its ticks changed. */
    getSnapshot() {
      let known = 0;
      let same = true;
      for (const token of modes.keys()) {
        const tick = tickStore.getTick(token);
        known += tick ? 1 : 0;
        same &&= snapshot.get(token) === tick;
      }
      if (!same || known !== snapshot.size) {
        const next = new Map<number, Tick>();
        for (const token of modes.keys()) {
          const tick = tickStore.getTick(token);
          if (tick) {
            next.set(token, tick);
          }
        }
        snapshot = next;
      }
      return snapshot;
    },
  };
}

function createRequestView<N extends RequestName>(
  name: N,
  payload: RequestInput<N>,
) {
  type State = RequestState<RequestOutput<N>>;
  const listeners = new Set<() => void>();
  let controller: AbortController | undefined;
  let state: State = { data: undefined, error: undefined, loading: true };

  const update = (next: State) => {
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const start = () => {
    controller?.abort();
    const current = new AbortController();
    controller = current;
    client.request(name, payload, { signal: current.signal }).then(
      (data) => {
        if (controller === current) {
          update({ data, error: undefined, loading: false });
        }
      },
      (error: unknown) => {
        if (controller === current && error instanceof PageRequestError) {
          update({ data: state.data, error, loading: false });
        }
      },
    );
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!controller) {
        start();
      }
      return () => {
        listeners.delete(listener);
        // Strict Mode subscribes again at once. Cancel only if nobody does.
        queueMicrotask(() => {
          if (listeners.size === 0) {
            controller?.abort();
            controller = undefined;
          }
        });
      };
    },
    retry() {
      update({ data: state.data, error: undefined, loading: true });
      start();
    },
  };
}
