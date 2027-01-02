import {
  requestDefinitions,
  workerMessageSchema,
  type AppError,
  type PageMessage,
  type RequestDefinition,
  type RequestInput,
  type RequestName,
  type RequestOutput,
  type TickChange,
  type WorkerMessage,
} from "../messages";
import type { Mode, StreamStatus } from "../types/stream";
import { PageRequestError } from "./errors";

export type RequestOptions = { signal?: AbortSignal; timeoutMs?: number };
type Subscription = { token: number; mode: Mode };
type OpenRequest = {
  message: Extract<PageMessage, { kind: "request" }>;
  safeToRepeat: boolean;
  repeated: boolean;
  resolve: (value: unknown) => void;
  reject: (error: PageRequestError) => void;
};

export type PageClient = {
  request<N extends RequestName>(
    name: N,
    payload: RequestInput<N>,
    options?: RequestOptions,
  ): Promise<RequestOutput<N>>;
  setSubscriptions(items: Subscription[]): void;
  onTicks(listener: (full: boolean, items: TickChange[]) => void): void;
  onStatus(listener: (status: StreamStatus) => void): void;
  onProblem(listener: (error: AppError) => void): void;
};

const REQUEST_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 5_000;
// A connection that lasted this long was good, so the waits start again.
const GOOD_CONNECTION_MS = 5_000;
const WAITS = [0, 250, 500, 1_000, 2_000];

/**
 * One port for the page. It connects on first use and reconnects by itself
 * only while there are open requests or live subscriptions.
 */
export function createPageClient(
  definitions: Record<
    string,
    RequestDefinition<unknown, unknown>
  > = requestDefinitions,
): PageClient {
  const pageId = crypto.randomUUID();
  const open = new Map<string, OpenRequest>();
  const tickListeners: ((full: boolean, items: TickChange[]) => void)[] = [];
  const statusListeners: ((status: StreamStatus) => void)[] = [];
  const problemListeners: ((error: AppError) => void)[] = [];

  let port: chrome.runtime.Port | undefined;
  let connectedAt = 0;
  let ready = false;
  let waitIndex = 0;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let subscriptions: Subscription[] = [];
  let status: StreamStatus = "idle";
  let listening = false;
  // The page is in the back/forward cache.
  let away = false;
  // The extension was updated. Only a page reload helps.
  let stopped = false;

  /** True if a lost connection must come back without a new use. */
  function isNeeded(): boolean {
    // Without a login the worker has no prices. Waking it would be useless.
    return (
      open.size > 0 || (subscriptions.length > 0 && status !== "loginNeeded")
    );
  }

  function connect(): void {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    if (port || away || stopped) {
      return;
    }
    let next: chrome.runtime.Port;
    try {
      if (!chrome.runtime.id) {
        throw new Error("The extension was updated.");
      }
      next = chrome.runtime.connect({ name: "page" });
    } catch {
      stop();
      return;
    }
    port = next;
    connectedAt = Date.now();
    ready = false;
    next.onMessage.addListener((message: unknown) => {
      if (port === next) {
        receive(message);
      }
    });
    next.onDisconnect.addListener(() => {
      // Reading it keeps Chrome from printing a warning.
      void chrome.runtime.lastError;
      if (port === next) {
        connectionLost();
      }
    });
    readyTimer = setTimeout(connectionLost, READY_TIMEOUT_MS);
    // Chrome keeps these until the worker has started.
    post({ kind: "hello", protocol: 1, pageId });
    if (document.hidden) {
      post({ kind: "visibility", visible: false });
    }
    if (subscriptions.length) {
      post({ kind: "subscribe", items: subscriptions });
    }
    for (const { message } of open.values()) {
      post(message);
    }
  }

  function post(message: PageMessage): void {
    try {
      port?.postMessage(message);
    } catch {
      connectionLost();
    }
  }

  function closePort(): void {
    clearTimeout(readyTimer);
    const old = port;
    port = undefined;
    try {
      old?.disconnect();
    } catch {
      // The port is already gone.
    }
  }

  function connectionLost(): void {
    if (!port) {
      return;
    }
    if (ready && Date.now() - connectedAt >= GOOD_CONNECTION_MS) {
      waitIndex = 0;
    }
    closePort();
    for (const entry of [...open.values()]) {
      if (entry.safeToRepeat && !entry.repeated) {
        entry.repeated = true;
      } else {
        entry.reject(
          new PageRequestError(
            "connectionLost",
            "The connection was lost. Please try again.",
            true,
          ),
        );
      }
    }
    if (subscriptions.length && status !== "loginNeeded") {
      setStatus("reconnecting");
    }
    if (isNeeded() && !away) {
      const wait = WAITS[Math.min(waitIndex, WAITS.length - 1)]!;
      waitIndex += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined;
        if (isNeeded()) {
          connect();
        }
      }, wait);
    }
  }

  function stop(): void {
    stopped = true;
    const error = new PageRequestError(
      "extensionUpdated",
      "Extension updated. Reload this page.",
      false,
    );
    for (const entry of [...open.values()]) {
      entry.reject(error);
    }
    setStatus("error");
    emit(problemListeners, {
      code: error.code,
      message: error.message,
      retryable: false,
    });
  }

  function receive(value: unknown): void {
    const parsed = workerMessageSchema.safeParse(value);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data as WorkerMessage;
    switch (message.kind) {
      case "ready":
        ready = true;
        clearTimeout(readyTimer);
        break;
      case "reply": {
        const entry = open.get(message.id);
        if (message.ok) {
          entry?.resolve(message.data);
        } else {
          const { code, message: text, retryable } = message.error;
          entry?.reject(new PageRequestError(code, text, retryable));
        }
        break;
      }
      case "ticks":
        for (const listener of tickListeners) {
          listener(message.full, message.items);
        }
        break;
      case "streamStatus":
        setStatus(message.status);
        break;
      case "subscribeError":
        emit(problemListeners, message.error);
        break;
    }
  }

  function setStatus(next: StreamStatus): void {
    status = next;
    emit(statusListeners, next);
  }

  /** Added on first use, so importing this file has no side effects. */
  function listen(): void {
    if (listening) {
      return;
    }
    listening = true;
    document.addEventListener("visibilitychange", () => {
      post({ kind: "visibility", visible: !document.hidden });
    });
    window.addEventListener("pagehide", () => {
      away = true;
      clearTimeout(reconnectTimer);
      connectionLost();
    });
    window.addEventListener("pageshow", () => {
      away = false;
      if (isNeeded()) {
        connect();
      }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      const change = area === "session" ? changes.kiteStatus : undefined;
      const value = change?.newValue as { state?: string } | undefined;
      if (value?.state === "connected" && subscriptions.length) {
        connect();
      }
    });
  }

  function request<N extends RequestName>(
    name: N,
    payload: RequestInput<N>,
    { signal, timeoutMs = REQUEST_TIMEOUT_MS }: RequestOptions = {},
  ): Promise<RequestOutput<N>> {
    return new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const cancelled = () =>
        new PageRequestError("cancelled", "The request was cancelled.", false);
      if (signal?.aborted) {
        reject(cancelled());
        return;
      }
      if (stopped) {
        reject(
          new PageRequestError(
            "extensionUpdated",
            "Extension updated. Reload this page.",
            false,
          ),
        );
        return;
      }
      const settle = () => {
        open.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const giveUp = (error: PageRequestError) => {
        settle();
        reject(error);
        post({ kind: "cancel", id });
      };
      const onAbort = () => giveUp(cancelled());
      const timer = setTimeout(() => {
        giveUp(
          new PageRequestError(
            "timeout",
            "This took too long. Please try again.",
            true,
          ),
        );
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort);
      const message = { kind: "request", id, name, payload } as const;
      open.set(id, {
        message,
        safeToRepeat: definitions[name]?.safeToRepeat === true,
        repeated: false,
        resolve: (value) => {
          settle();
          resolve(value as RequestOutput<N>);
        },
        reject: (error) => {
          settle();
          reject(error);
        },
      });
      listen();
      if (port) {
        post(message);
      } else {
        connect();
      }
    });
  }

  function setSubscriptions(items: Subscription[]): void {
    listen();
    subscriptions = items;
    if (port) {
      post({ kind: "subscribe", items });
    } else if (items.length) {
      connect();
    }
  }

  return {
    request,
    setSubscriptions,
    onTicks: (listener) => void tickListeners.push(listener),
    onStatus: (listener) => void statusListeners.push(listener),
    onProblem: (listener) => void problemListeners.push(listener),
  };
}

function emit<T>(listeners: ((value: T) => void)[], value: T): void {
  for (const listener of listeners) {
    listener(value);
  }
}
