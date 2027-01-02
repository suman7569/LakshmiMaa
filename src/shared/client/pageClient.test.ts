import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createPageClient } from "./pageClient";
import type { Mode, StreamStatus, Tick } from "../types/stream";

type Listener = (message: unknown) => void;
class FakePort {
  messages: unknown[] = [];
  messageListeners = new Set<Listener>();
  disconnectListeners = new Set<() => void>();
  disconnected = false;
  onMessage = {
    addListener: (listener: Listener) => this.messageListeners.add(listener),
  };
  onDisconnect = {
    addListener: (listener: () => void) =>
      this.disconnectListeners.add(listener),
  };
  postMessage(message: unknown) {
    expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    this.messages.push(message);
  }
  disconnect() {
    this.disconnected = true;
    for (const listener of this.disconnectListeners) {
      listener();
    }
  }
  emit(message: unknown) {
    for (const listener of this.messageListeners) {
      listener(message);
    }
  }
  triggerDisconnect() {
    for (const listener of this.disconnectListeners) {
      listener();
    }
  }
}

let ports: FakePort[];
let connectCount: number;
let storageListener:
  | ((
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => void)
  | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  ports = [];
  connectCount = 0;
  storageListener = undefined;
  const fakeDocument = Object.assign(new EventTarget(), {
    hidden: false,
  });
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", new EventTarget());
  let uuid = 0;
  vi.stubGlobal("crypto", {
    randomUUID: vi.fn(() => `uuid-${++uuid}`),
  });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      connect: vi.fn(() => {
        connectCount += 1;
        const port = new FakePort();
        ports.push(port);
        return port;
      }),
      lastError: undefined,
    },
    storage: {
      onChanged: {
        addListener: (listener: typeof storageListener) => {
          storageListener = listener;
        },
      },
    },
  });
});

function ready(port: FakePort): void {
  port.emit({ kind: "ready", protocol: 1 });
  port.emit({ kind: "streamStatus", status: "idle" });
}

describe("page client", () => {
  it("has no import side effects", async () => {
    vi.resetModules();
    const connect = vi.fn();
    const add = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: { id: "test", connect },
      storage: { onChanged: { addListener: add } },
    });
    await import("./index");
    expect(connect).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("uses one port for two requests", async () => {
    const client = createPageClient();
    const one = client.request("ping", null);
    const two = client.request("ping", null);
    ready(ports[0]!);
    const reqs = ports[0]!.messages.filter(
      (message) => (message as { kind?: string }).kind === "request",
    ) as { id: string }[];
    ports[0]!.emit({
      kind: "reply",
      id: reqs[0]!.id,
      ok: true,
      data: { version: "1" },
    });
    ports[0]!.emit({
      kind: "reply",
      id: reqs[1]!.id,
      ok: true,
      data: { version: "2" },
    });
    await expect(one).resolves.toEqual({ version: "1" });
    await expect(two).resolves.toEqual({ version: "2" });
    expect(connectCount).toBe(1);
  });

  it("returns success and worker error", async () => {
    const client = createPageClient();
    const success = client.request("ping", null);
    ready(ports[0]!);
    const id = (
      ports[0]!.messages.find(
        (message) => (message as { kind?: string }).kind === "request",
      ) as { id: string }
    ).id;
    ports[0]!.emit({
      kind: "reply",
      id,
      ok: true,
      data: { version: "1" },
    });
    await expect(success).resolves.toEqual({ version: "1" });
    const failed = client.request("ping", null);
    ready(ports[0]!);
    const failedId = (
      ports[0]!.messages.filter(
        (message) => (message as { kind?: string }).kind === "request",
      )[1] as { id: string }
    ).id;
    ports[0]!.emit({
      kind: "reply",
      id: failedId,
      ok: false,
      error: { code: "denied", message: "Denied.", retryable: false },
    });
    await expect(failed).rejects.toMatchObject({
      code: "denied",
      message: "Denied.",
      retryable: false,
    });
  });

  it("times out and cancels", async () => {
    const client = createPageClient();
    const result = client.request("ping", null, { timeoutMs: 100 });
    ready(ports[0]!);
    const assertion = expect(result).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(ports[0]!.messages.at(-1)).toMatchObject({ kind: "cancel" });
  });

  it("cancels an already aborted signal without connecting", async () => {
    const client = createPageClient();
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.request("ping", null, { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(connectCount).toBe(0);
  });

  it("cancel aborts a request and sends cancel", async () => {
    const client = createPageClient();
    const controller = new AbortController();
    const result = client.request("ping", null, { signal: controller.signal });
    ready(ports[0]!);
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: "cancelled" });
    expect(ports[0]!.messages.at(-1)).toMatchObject({ kind: "cancel" });
  });

  it("ignores a late and second reply", async () => {
    const client = createPageClient();
    const result = client.request("ping", null);
    ready(ports[0]!);
    const id = (
      ports[0]!.messages.find(
        (message) => (message as { kind?: string }).kind === "request",
      ) as { id: string }
    ).id;
    ports[0]!.emit({
      kind: "reply",
      id,
      ok: true,
      data: { version: "1" },
    });
    ports[0]!.emit({
      kind: "reply",
      id,
      ok: true,
      data: { version: "2" },
    });
    await expect(result).resolves.toEqual({ version: "1" });
  });

  it("repeats a waiting safe request twice at most", async () => {
    const client = createPageClient();
    const result = client.request("ping", null);
    const assertion = expect(result).rejects.toMatchObject({
      code: "connectionLost",
    });
    ready(ports[0]!);
    const id = (
      ports[0]!.messages.find(
        (message) => (message as { kind?: string }).kind === "request",
      ) as { id: string }
    ).id;
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(1);
    ready(ports[1]!);
    expect(
      ports[1]!.messages.filter(
        (message) =>
          (message as { kind?: string }).kind === "request" &&
          (message as { id?: string }).id === id,
      ),
    ).toHaveLength(1);
    ports[1]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(250);
    await assertion;
    expect(
      ports[1]!.messages.filter(
        (message) =>
          (message as { kind?: string }).kind === "request" &&
          (message as { id?: string }).id === id,
      ),
    ).toHaveLength(1);
  });

  it("sends an unsafe request once and rejects connectionLost", async () => {
    const definitions = {
      unsafe: {
        input: z.null(),
        output: null as unknown as { version: string },
        safeToRepeat: false,
      },
    };
    const client = createPageClient(definitions);
    const result = client.request("unsafe" as never, null as never);
    const assertion = expect(result).rejects.toMatchObject({
      code: "connectionLost",
    });
    ready(ports[0]!);
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(0);
    await assertion;
    expect(
      ports[0]!.messages.filter(
        (message) => (message as { kind?: string }).kind === "request",
      ),
    ).toHaveLength(1);
  });

  it("reconnects live subscriptions with full list and full true", async () => {
    const client = createPageClient();
    const ticks = vi.fn();
    client.onTicks(ticks);
    client.setSubscriptions([{ token: 1, mode: "ltp" }]);
    ready(ports[0]!);
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(0);
    ready(ports[1]!);
    expect(ports[1]!.messages).toContainEqual({
      kind: "subscribe",
      items: [{ token: 1, mode: "ltp" }],
    });
    ports[1]!.emit({
      kind: "ticks",
      full: true,
      items: [{ token: 1, ltp: 10, receivedAt: 1 }],
    });
    expect(ticks).toHaveBeenCalledWith(true, [
      { token: 1, ltp: 10, receivedAt: 1 },
    ]);
  });

  it("does not reconnect an idle page after disconnect", async () => {
    const client = createPageClient();
    const result = client.request("ping", null);
    ready(ports[0]!);
    const id = (
      ports[0]!.messages.find(
        (message) => (message as { kind?: string }).kind === "request",
      ) as { id: string }
    ).id;
    ports[0]!.emit({
      kind: "reply",
      id,
      ok: true,
      data: { version: "1" },
    });
    await result;
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(connectCount).toBe(1);
  });

  it("does not reconnect loginNeeded subscriptions until connected status", async () => {
    const client = createPageClient();
    client.setSubscriptions([{ token: 1, mode: "ltp" }]);
    ready(ports[0]!);
    ports[0]!.emit({ kind: "streamStatus", status: "loginNeeded" });
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(connectCount).toBe(1);
    storageListener?.(
      {
        kiteStatus: {
          oldValue: undefined,
          newValue: { state: "connected" },
        },
      },
      "session",
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(connectCount).toBe(2);
  });

  it("respects reconnect waits", async () => {
    const client = createPageClient();
    client.setSubscriptions([{ token: 1, mode: "ltp" }]);
    ready(ports[0]!);
    ports[0]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(0);
    ports[1]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(250);
    ports[2]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(500);
    ports[3]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    ports[4]!.triggerDisconnect();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(connectCount).toBe(6);
  });

  it("drops a port with no ready for 5 seconds and ignores old events", async () => {
    const client = createPageClient();
    const result = client.request("ping", null);
    const assertion = expect(result).resolves.toEqual({ version: "new" });
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(connectCount).toBe(2);
    ports[0]!.emit({
      kind: "reply",
      id: "old",
      ok: true,
      data: { version: "old" },
    });
    ready(ports[1]!);
    const id = (
      ports[1]!.messages.find(
        (message) => (message as { kind?: string }).kind === "request",
      ) as { id: string }
    ).id;
    ports[1]!.emit({
      kind: "reply",
      id,
      ok: true,
      data: { version: "new" },
    });
    await assertion;
  });

  it("stops for good after extension updated", async () => {
    vi.stubGlobal("chrome", {
      runtime: { id: undefined, connect: vi.fn() },
      storage: { onChanged: { addListener: vi.fn() } },
    });
    const client = createPageClient();
    await expect(client.request("ping", null)).rejects.toMatchObject({
      code: "extensionUpdated",
    });
    expect(connectCount).toBe(0);
  });

  it("sends hidden, visible, pagehide and persisted pageshow", async () => {
    const client = createPageClient();
    client.setSubscriptions([{ token: 1, mode: "ltp" }]);
    ready(ports[0]!);
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(ports[0]!.messages).toContainEqual({
      kind: "visibility",
      visible: false,
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(ports[0]!.messages).toContainEqual({
      kind: "visibility",
      visible: true,
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(ports[0]!.disconnected).toBe(true);
    const shown = new Event("pageshow");
    Object.defineProperty(shown, "persisted", { value: true });
    window.dispatchEvent(shown);
    expect(connectCount).toBe(2);
  });

  it("two real workers keep own data, close one owner and reload keeps price", async () => {
    vi.resetModules();
    const source = {
      latest: new Map<number, Tick>(),
      owners: new Map<string, { token: number; mode: Mode }[]>(),
      ticks: new Set<(ticks: Tick[]) => void>(),
      statuses: new Set<(status: StreamStatus) => void>(),
      setSubscriptions(owner: string, items: { token: number; mode: Mode }[]) {
        this.owners.set(owner, items);
      },
      removeOwner(owner: string) {
        this.owners.delete(owner);
      },
      getLatest(token: number) {
        return this.latest.get(token);
      },
      onTicks(callback: (ticks: Tick[]) => void) {
        this.ticks.add(callback);
        return () => this.ticks.delete(callback);
      },
      onStatus(callback: (status: StreamStatus) => void) {
        this.statuses.add(callback);
        callback("idle");
        return () => this.statuses.delete(callback);
      },
      emit(ticks: Tick[]) {
        for (const tick of ticks) {
          this.latest.set(tick.token, tick);
        }
        for (const callback of this.ticks) {
          callback(ticks);
        }
      },
    };
    let connectListener:
      | ((port: {
          name: string;
          sender?: { id?: string; url?: string };
          postMessage: (message: unknown) => void;
          disconnect: () => void;
          onMessage: { addListener: (listener: Listener) => void };
          onDisconnect: { addListener: (listener: () => void) => void };
        }) => void)
      | undefined;
    const pairs: {
      client: FakePort;
      worker: {
        messageListener?: Listener;
        disconnectListener?: () => void;
        postMessage: (message: unknown) => void;
        disconnect: () => void;
        onMessage: { addListener: (listener: Listener) => void };
        onDisconnect: { addListener: (listener: () => void) => void };
      };
    }[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        id: "test",
        getURL: (path: string) => `chrome-extension://test/${path}`,
        lastError: undefined,
        onConnect: {
          addListener: (listener: typeof connectListener) => {
            connectListener = listener;
          },
        },
        connect: vi.fn(() => {
          let clientListener: Listener | undefined;
          let clientDisconnect: (() => void) | undefined;
          let workerListener: Listener | undefined;
          let workerDisconnect: (() => void) | undefined;
          const client = new FakePort();
          client.postMessage = (message: unknown) => workerListener?.(message);
          client.onMessage = {
            addListener: (listener: Listener) => {
              clientListener = listener;
              return new Set();
            },
          };
          client.onDisconnect = {
            addListener: (listener: () => void) => {
              clientDisconnect = listener;
              return new Set();
            },
          };
          client.disconnect = () => workerDisconnect?.();
          const worker = {
            postMessage: (message: unknown) => clientListener?.(message),
            disconnect: () => clientDisconnect?.(),
            onMessage: {
              addListener: (listener: Listener) => {
                workerListener = listener;
              },
            },
            onDisconnect: {
              addListener: (listener: () => void) => {
                workerDisconnect = listener;
              },
            },
          };
          pairs.push({ client, worker });
          connectListener?.({
            name: "page",
            sender: { id: "test", url: "chrome-extension://test/" },
            postMessage: worker.postMessage,
            disconnect: worker.disconnect,
            onMessage: worker.onMessage,
            onDisconnect: worker.onDisconnect,
          });
          return client;
        }),
      },
      storage: {
        onChanged: { addListener: vi.fn() },
      },
    });
    const index = await import("../../background/pages/index");
    const ports = await import("../../background/pages/ports");
    index.handleRequest("ping", () => ({ version: "1" }));
    ports.startPagePorts(source);
    const one = createPageClient();
    const two = createPageClient();
    const oneTicks = vi.fn();
    const twoTicks = vi.fn();
    one.onTicks(oneTicks);
    two.onTicks(twoTicks);
    source.latest.set(1, { token: 1, ltp: 10, receivedAt: 1 });
    source.latest.set(2, { token: 2, ltp: 20, receivedAt: 1 });
    one.setSubscriptions([{ token: 1, mode: "ltp" }]);
    two.setSubscriptions([{ token: 2, mode: "ltp" }]);
    ready(pairs[0]!.client);
    ready(pairs[1]!.client);
    expect(oneTicks).toHaveBeenCalledWith(true, [
      { token: 1, ltp: 10, receivedAt: 1 },
    ]);
    expect(twoTicks).toHaveBeenCalledWith(true, [
      { token: 2, ltp: 20, receivedAt: 1 },
    ]);
    source.emit([
      { token: 1, ltp: 11, receivedAt: 2 },
      { token: 2, ltp: 21, receivedAt: 2 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(oneTicks.mock.calls.at(-1)?.[1]).toEqual([
      { token: 1, ltp: 11, receivedAt: 2 },
    ]);
    expect(twoTicks.mock.calls.at(-1)?.[1]).toEqual([
      { token: 2, ltp: 21, receivedAt: 2 },
    ]);
    pairs[0]!.client.disconnect();
    expect(source.owners.has("page:uuid-1")).toBe(false);
    expect(source.owners.has("page:uuid-2")).toBe(true);
    source.emit([{ token: 2, ltp: 22, receivedAt: 3 }]);
    await vi.advanceTimersByTimeAsync(500);
    expect(twoTicks.mock.calls.at(-1)?.[1]).toEqual([
      { token: 2, ltp: 22, receivedAt: 3 },
    ]);
    const reload = createPageClient();
    const reloadTicks = vi.fn();
    reload.onTicks(reloadTicks);
    reload.setSubscriptions([{ token: 1, mode: "ltp" }]);
    ready(pairs[2]!.client);
    expect(reloadTicks).toHaveBeenCalledWith(true, [
      { token: 1, ltp: 11, receivedAt: 2 },
    ]);
  });
});
