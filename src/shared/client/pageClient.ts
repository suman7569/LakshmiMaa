import {
  requestDefinitions,
  type RequestDefinition,
  workerMessageSchema,
  type AppError,
  type PageMessage,
  type RequestInput,
  type RequestName,
  type RequestOutput,
  type TickChange,
  type WorkerMessage,
} from "../messages";
import type { Mode, StreamStatus } from "../types/stream";
import { PageRequestError } from "./errors";

type RequestOptions = { signal?: AbortSignal; timeoutMs?: number };
type OpenRequest = {
  id: string;
  name: RequestName;
  payload: unknown;
  resolve: (value: unknown) => void;
  reject: (error: PageRequestError) => void;
  timeout: ReturnType<typeof setTimeout>;
  abortListener: (() => void) | undefined;
  signal: AbortSignal | undefined;
  repeated: boolean;
  safe: boolean;
};
type TickListener = (full: boolean, items: TickChange[]) => void;
type StatusListener = (status: StreamStatus) => void;
type ErrorListener = (error: AppError) => void;

export type PageClient = {
  request<N extends RequestName>(
    name: N,
    payload: RequestInput<N>,
    options?: RequestOptions,
  ): Promise<RequestOutput<N>>;
  setSubscriptions(items: { token: number; mode: Mode }[]): void;
  onTicks(listener: TickListener): () => void;
  onStatus(listener: StatusListener): () => void;
  onSubscribeError(listener: ErrorListener): () => void;
  getStatus(): StreamStatus;
  getSubscribeError(): AppError | undefined;
};

export function createPageClient(
  definitions: Record<
    string,
    RequestDefinition<unknown, unknown>
  > = requestDefinitions,
): PageClient {
  let port: chrome.runtime.Port | undefined;
  let generation = 0;
  let ready = false;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectIndex = 0;
  let stopped = false;
  let listenersAdded = false;
  let hidden = document.hidden;
  let pageHide = false;
  let status: StreamStatus = "idle";
  let subscribeError: AppError | undefined;
  const pageId = crypto.randomUUID();
  const open = new Map<string, OpenRequest>();
  const tickListeners = new Set<TickListener>();
  const statusListeners = new Set<StatusListener>();
  const errorListeners = new Set<ErrorListener>();
  let subscriptions: { token: number; mode: Mode }[] = [];
  let lastSentSubscriptions: { token: number; mode: Mode }[] = [];

  function ensureListeners(): void {
    if (listenersAdded) {
      return;
    }

    function storageChanged(
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void {
      if (
        areaName === "session" &&
        "kiteStatus" in changes &&
        (changes.kiteStatus?.newValue as { state?: string } | undefined)
          ?.state === "connected"
      ) {
        status = "idle";
        connect();
      }
    }
    listenersAdded = true;
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("pagehide", pageHidden);
    window.addEventListener("pageshow", pageShown);
    chrome.storage.onChanged.addListener(storageChanged);
  }

  function post(
    target: chrome.runtime.Port,
    message: PageMessage | WorkerMessage,
  ): void {
    try {
      target.postMessage(message);
    } catch {
      drop(target);
    }
  }

  function drop(target: chrome.runtime.Port): void {
    if (port !== target) {
      return;
    }
    lostConnection();
    try {
      target.disconnect();
    } catch {
      // The port is already gone.
    }
  }

  function lostConnection(): void {
    port = undefined;
    ready = false;
    clearTimeout(readyTimer);
    for (const entry of open.values()) {
      if (entry.safe && !entry.repeated) {
        entry.repeated = true;
      } else {
        finish(
          entry,
          undefined,
          error("connectionLost", "Connection lost.", false),
        );
      }
    }
    if (open.size || subscriptions.length) {
      if (status !== "loginNeeded") {
        status = "reconnecting";
      }
      for (const listener of statusListeners) {
        listener(status);
      }
      scheduleReconnect();
    }
  }

  function request<N extends RequestName>(
    name: N,
    payload: RequestInput<N>,
    options: RequestOptions = {},
  ): Promise<RequestOutput<N>> {
    ensureListeners();
    if (options.signal?.aborted) {
      return Promise.reject(
        new PageRequestError("cancelled", "Request cancelled.", false),
      );
    }
    if (stopped) {
      return Promise.reject(
        new PageRequestError(
          "extensionUpdated",
          "Extension updated. Reload this page.",
          false,
        ),
      );
    }
    const id = crypto.randomUUID();
    const timeoutMs = options.timeoutMs ?? 30_000;
    const definition = definitions[name]!;
    return new Promise<RequestOutput<N>>((resolve, reject) => {
      const entry: OpenRequest = {
        id,
        name,
        payload,
        resolve: (value) => resolve(value as RequestOutput<N>),
        reject,
        timeout: setTimeout(() => {
          finish(
            entry,
            undefined,
            error("timeout", "Request timed out.", true),
          );
          if (port && ready) {
            post(port, { kind: "cancel", id });
          }
        }, timeoutMs),
        repeated: false,
        safe: definition.safeToRepeat,
        abortListener: undefined,
        signal: options.signal,
      };
      open.set(id, entry);
      const abort = () => {
        finish(
          entry,
          undefined,
          error("cancelled", "Request cancelled.", false),
        );
        if (port && ready) {
          post(port, { kind: "cancel", id });
        }
      };
      entry.abortListener = abort;
      options.signal?.addEventListener("abort", abort, { once: true });
      connect();
      sendRequest(entry);
    });
  }

  function connect(): void {
    if (stopped || port || pageHide) {
      return;
    }
    if (status === "loginNeeded" && open.size === 0 && subscriptions.length) {
      return;
    }
    try {
      if (!chrome.runtime.id) {
        extensionUpdated();
        return;
      }
      let next: chrome.runtime.Port;
      try {
        next = chrome.runtime.connect({ name: "page" });
      } catch {
        extensionUpdated();
        return;
      }
      port = next;
      ready = false;
      generation += 1;
      const currentGeneration = generation;
      next.onMessage.addListener((message: unknown) => {
        if (port !== next || generation !== currentGeneration) {
          return;
        }
        receive(message);
      });
      next.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port !== next || generation !== currentGeneration) {
          return;
        }
        lostConnection();
      });
      post(next, {
        kind: "hello",
        protocol: 1,
        pageId,
      });
      if (hidden) {
        post(next, { kind: "visibility", visible: false });
      }
      if (subscriptions.length) {
        post(next, { kind: "subscribe", items: subscriptions });
      }
      for (const entry of open.values()) {
        sendRequest(entry);
      }
      readyTimer = setTimeout(() => {
        if (port === next && !ready) {
          try {
            next.disconnect();
          } catch {
            // The port is already gone.
          }
          port = undefined;
          scheduleReconnect();
        }
      }, 5_000);
    } catch {
      extensionUpdated();
    }
  }

  function receive(message: unknown): void {
    const parsed = workerMessageSchema.safeParse(message);
    if (!parsed.success) {
      return;
    }
    const data = parsed.data as WorkerMessage;
    if (data.kind === "ready") {
      ready = true;
      clearTimeout(readyTimer);
      reconnectIndex = 0;
      for (const entry of open.values()) {
        sendRequest(entry);
      }
      return;
    }
    if (data.kind === "reply") {
      const entry = open.get(data.id);
      if (!entry) {
        return;
      }
      open.delete(data.id);
      clearTimeout(entry.timeout);
      if (entry.abortListener) {
        entry.signal?.removeEventListener("abort", entry.abortListener);
        entry.abortListener = undefined;
      }
      if (data.ok) {
        entry.resolve(data.data);
      } else {
        entry.reject(
          error(data.error.code, data.error.message, data.error.retryable),
        );
      }
      return;
    }
    if (data.kind === "ticks") {
      for (const listener of tickListeners) {
        listener(data.full, data.items);
      }
    } else if (data.kind === "streamStatus") {
      status = data.status;
      for (const listener of statusListeners) {
        listener(status);
      }
    } else if (data.kind === "subscribeError") {
      subscribeError = data.error;
      for (const listener of errorListeners) {
        listener(data.error);
      }
    }
  }

  function sendRequest(entry: OpenRequest): void {
    if (!port || !ready) {
      return;
    }
    post(port, {
      kind: "request",
      id: entry.id,
      name: entry.name,
      payload: entry.payload,
    });
  }

  function scheduleReconnect(): void {
    if (reconnectTimer || stopped || pageHide) {
      return;
    }
    const waits = [0, 250, 500, 1_000, 2_000];
    const wait = waits[Math.min(reconnectIndex, waits.length - 1)]!;
    reconnectIndex += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, wait);
  }

  function extensionUpdated(): void {
    stopped = true;
    clearTimeout(reconnectTimer);
    clearTimeout(readyTimer);
    for (const entry of open.values()) {
      finish(
        entry,
        undefined,
        error(
          "extensionUpdated",
          "Extension updated. Reload this page.",
          false,
        ),
      );
    }
  }

  function finish(
    entry: OpenRequest,
    value: unknown,
    failure?: PageRequestError,
  ): void {
    if (!open.has(entry.id)) {
      return;
    }
    open.delete(entry.id);
    clearTimeout(entry.timeout);
    if (entry.abortListener) {
      entry.signal?.removeEventListener("abort", entry.abortListener);
      entry.abortListener = undefined;
    }
    if (failure) {
      entry.reject(failure);
    } else {
      entry.resolve(value);
    }
  }

  function visibilityChanged(): void {
    hidden = document.hidden;
    if (port && ready) {
      post(port, { kind: "visibility", visible: !hidden });
    }
  }

  function pageHidden(): void {
    pageHide = true;
    clearTimeout(reconnectTimer);
    clearTimeout(readyTimer);
    try {
      port?.disconnect();
    } catch {
      // The port is already gone.
    }
    port = undefined;
    ready = false;
  }

  function pageShown(event: PageTransitionEvent): void {
    pageHide = false;
    if (event.persisted && subscriptions.length) {
      connect();
    }
  }

  function setSubscriptions(items: { token: number; mode: Mode }[]): void {
    ensureListeners();
    subscriptions = items;
    if (sameSubscriptions(lastSentSubscriptions, items)) {
      return;
    }
    lastSentSubscriptions = items;
    if (port && ready) {
      post(port, { kind: "subscribe", items });
    } else if (items.length) {
      connect();
    }
  }

  return {
    request,
    setSubscriptions,
    onTicks(listener) {
      tickListeners.add(listener);
      return () => tickListeners.delete(listener);
    },
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onSubscribeError(listener) {
      errorListeners.add(listener);
      return () => errorListeners.delete(listener);
    },
    getStatus: () => status,
    getSubscribeError: () => subscribeError,
  };
}

function sameSubscriptions(
  a: { token: number; mode: Mode }[],
  b: { token: number; mode: Mode }[],
): boolean {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const other = b[index];
      return item.token === other?.token && item.mode === other.mode;
    })
  );
}

function error(
  code: string,
  message: string,
  retryable: boolean,
): PageRequestError {
  return new PageRequestError(code, message, retryable);
}
