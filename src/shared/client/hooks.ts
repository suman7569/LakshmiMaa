import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  AppError,
  RequestInput,
  RequestName,
  RequestOutput,
} from "../messages";
import type { KiteStatus } from "../types/kite";
import type { Mode, StreamStatus, Tick } from "../types/stream";
import { tickStore } from "./index";
import { client } from "./index";
import { PageRequestError } from "./errors";

export function useTick(
  token: number | undefined,
  mode: Mode,
): Tick | undefined {
  const subscribe = useCallback(
    (listener: () => void) =>
      token === undefined
        ? () => undefined
        : tickStore.use(token, mode, () => listener()),
    [token, mode],
  );
  return useSyncExternalStore(subscribe, () =>
    token === undefined ? undefined : tickStore.getTick(token),
  );
}

export function useTicks(
  items: { token: number; mode: Mode }[],
): ReadonlyMap<number, Tick> {
  const key = items.map((item) => `${item.token}:${item.mode}`).join(",");
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const cache = useRef<{ key: string; map: ReadonlyMap<number, Tick> }>({
    key: "",
    map: new Map(),
  });
  const subscribe = useCallback(
    (listener: () => void) => {
      void key;
      const releases = itemsRef.current.map((item) =>
        tickStore.use(item.token, item.mode, () => listener()),
      );
      return () => releases.forEach((release) => release());
    },
    [key],
  );
  const snapshot = useSyncExternalStore(subscribe, () => {
    if (cache.current.key === key) {
      const old = cache.current.map;
      let same = true;
      for (const item of items) {
        if (old.get(item.token) !== tickStore.getTick(item.token)) {
          same = false;
          break;
        }
      }
      const known = items.filter((item) =>
        tickStore.getTick(item.token),
      ).length;
      if (same && old.size === known) {
        return old;
      }
    }
    const map = new Map<number, Tick>();
    for (const item of items) {
      const tick = tickStore.getTick(item.token);
      if (tick) {
        map.set(item.token, tick);
      }
    }
    cache.current = { key, map };
    return map;
  });
  return snapshot;
}

export function useStreamStatus(): StreamStatus {
  return useSyncExternalStore(
    (listener) => tickStore.onStatus(listener),
    () => tickStore.getStatus(),
  );
}

export function useSubscribeError(): AppError | undefined {
  return useSyncExternalStore(
    (listener) => tickStore.onSubscribeError(listener),
    () => tickStore.getSubscribeError(),
  );
}

export function useRequest<N extends RequestName>(
  name: N,
  payload: RequestInput<N>,
): {
  data: RequestOutput<N> | undefined;
  error: PageRequestError | undefined;
  loading: boolean;
  retry: () => void;
} {
  const [state, setState] = useState<{
    data?: RequestOutput<N>;
    error?: PageRequestError;
    loading: boolean;
  }>({ loading: true });
  const attempt = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const run = useCallback(
    (retry = false) => {
      const current = ++attempt.current;
      controller.current?.abort();
      controller.current = new AbortController();
      setState((old) => ({
        ...(retry && old.data !== undefined ? { data: old.data } : {}),
        loading: true,
      }));
      void client
        .request(name, payload, {
          signal: controller.current.signal,
        })
        .then((data) => {
          if (attempt.current === current) {
            setState({ data, loading: false });
          }
        })
        .catch((error: unknown) => {
          if (attempt.current === current) {
            setState({
              error:
                error instanceof PageRequestError
                  ? error
                  : new PageRequestError(
                      "internal",
                      "Something went wrong. Please try again.",
                      false,
                    ),
              loading: false,
            });
          }
        });
    },
    [name, payload],
  );
  useEffect(() => {
    queueMicrotask(() => run());
    return () => {
      attempt.current += 1;
      controller.current?.abort();
    };
  }, [run]);
  return {
    data: state.data,
    error: state.error,
    loading: state.loading,
    retry: () => run(true),
  };
}

export function useKiteStatus(): KiteStatus | undefined {
  const [state, setState] = useState<KiteStatus | undefined>();
  const read = useCallback(async () => {
    const stored = await chrome.storage.session.get("kiteStatus");
    const status = stored.kiteStatus as KiteStatus | undefined;
    setState(status);
  }, []);
  useEffect(() => {
    queueMicrotask(() => void read());
    const changed = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName === "session" && "kiteStatus" in changes) {
        setState(changes.kiteStatus?.newValue as KiteStatus | undefined);
      }
    };
    chrome.storage.onChanged.addListener(changed);
    const timer = setInterval(() => {
      setState((current) =>
        current?.state === "connected" && current.expiresAt <= Date.now()
          ? { state: "loginNeeded", expired: true }
          : current,
      );
    }, 1_000);
    return () => {
      chrome.storage.onChanged.removeListener(changed);
      clearInterval(timer);
    };
  }, [read]);
  return state;
}
