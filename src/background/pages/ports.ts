import * as stream from "../stream";
import type { PageMessage, WorkerMessage } from "../../shared/messages";
import { pageMessageSchema } from "../../shared/messages";
import { runRequest } from "./index";
import { createTickFeed, type TickSource } from "./tickFeed";
import type { StreamStatus } from "../../shared/types/stream";

type Port = chrome.runtime.Port;
type PortState = {
  port: Port;
  pageId?: string;
  hello: boolean;
  running: Map<string, AbortController>;
  tickFeed?: ReturnType<typeof createTickFeed>;
};

const current = new Map<string, PortState>();

export function isPageOpen(pageId: string): boolean {
  return current.has(pageId);
}

export function startPagePorts(source: TickSource = stream): void {
  let status: StreamStatus = "idle";
  source.onStatus((next) => {
    status = next;
    for (const state of current.values()) {
      send(state, { kind: "streamStatus", status: next });
    }
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (
      port.name !== "page" ||
      port.sender?.id !== chrome.runtime.id ||
      !port.sender.url?.startsWith(chrome.runtime.getURL(""))
    ) {
      port.disconnect();
      return;
    }
    const state: PortState = {
      port,
      hello: false,
      running: new Map(),
    };
    port.onMessage.addListener((message: unknown) => {
      onMessage(source, state, message, () => status);
    });
    port.onDisconnect.addListener(() => {
      disconnect(state);
    });
  });
}

function onMessage(
  source: TickSource,
  state: PortState,
  message: unknown,
  getStatus: () => StreamStatus,
): void {
  if (!state.hello) {
    const parsed = pageMessageSchema.safeParse(message);
    if (
      !parsed.success ||
      parsed.data.kind !== "hello" ||
      parsed.data.protocol !== 1
    ) {
      warn(message);
      return;
    }
    const old = current.get(parsed.data.pageId);
    state.pageId = parsed.data.pageId;
    state.hello = true;
    state.tickFeed = createTickFeed(source, parsed.data.pageId, (worker) =>
      send(state, worker),
    );
    current.set(parsed.data.pageId, state);
    if (old && old !== state) {
      abortAll(old);
      old.tickFeed?.close(false);
      old.port.disconnect();
    }
    send(state, { kind: "ready", protocol: 1 });
    send(state, {
      kind: "streamStatus",
      status: getStatus(),
    });
    return;
  }
  const parsed = pageMessageSchema.safeParse(message);
  if (!parsed.success) {
    warn(message);
    return;
  }
  const data = parsed.data as PageMessage;
  if (data.kind === "hello") {
    return;
  }
  if (data.kind === "request") {
    request(state, data.id, data.name, data.payload);
  } else if (data.kind === "cancel") {
    state.running.get(data.id)?.abort();
  } else if (data.kind === "subscribe") {
    state.tickFeed?.subscribe(data.items);
  } else if (data.kind === "visibility") {
    state.tickFeed?.visibility(data.visible);
  }
}

function request(
  state: PortState,
  id: string,
  name: string,
  payload: unknown,
): void {
  if (state.running.has(id)) {
    return;
  }
  const controller = new AbortController();
  state.running.set(id, controller);
  void runRequest(name as never, payload, {
    signal: controller.signal,
    pageId: state.pageId ?? "",
  }).then((reply) => {
    if (state.running.get(id) !== controller) {
      return;
    }
    state.running.delete(id);
    if (controller.signal.aborted) {
      return;
    }
    send(state, {
      kind: "reply",
      id,
      ...reply,
    } as WorkerMessage);
  });
}

function send(state: PortState, message: WorkerMessage): void {
  try {
    state.port.postMessage(message);
  } catch {
    gone(state);
  }
}

function gone(state: PortState): void {
  if (state.pageId && current.get(state.pageId) === state) {
    current.delete(state.pageId);
    state.tickFeed?.close();
  }
  abortAll(state);
  try {
    state.port.disconnect();
  } catch {
    // The port is already gone.
  }
}

function disconnect(state: PortState): void {
  const owned =
    state.pageId !== undefined && current.get(state.pageId) === state;
  if (owned) {
    current.delete(state.pageId!);
    state.tickFeed?.close();
  }
  abortAll(state);
}

function abortAll(state: PortState): void {
  for (const controller of state.running.values()) {
    controller.abort();
  }
  state.running.clear();
}

function warn(message: unknown): void {
  let label = "invalid message";
  if (typeof message === "object" && message !== null) {
    const kind = (message as Record<string, unknown>).kind;
    if (typeof kind === "string" && safeLabel(kind)) {
      label = kind;
    }
    if (
      kind === "request" &&
      typeof (message as Record<string, unknown>).name === "string" &&
      safeLabel((message as Record<string, unknown>).name as string)
    ) {
      label = (message as Record<string, unknown>).name as string;
    }
  }
  console.warn(label);
}

function safeLabel(value: string): boolean {
  return value.length <= 40 && /^[A-Za-z0-9._-]+$/u.test(value);
}
