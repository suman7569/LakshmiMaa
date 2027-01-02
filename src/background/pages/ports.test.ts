import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import type { WorkerMessage } from "../../shared/messages";
import type { TickSource } from "./tickFeed";

type ConnectListener = (port: FakePort) => void;
type MessageListener = (message: unknown) => void;
type DisconnectListener = () => void;
let connectListener: ConnectListener | undefined;

class FakeSource implements TickSource {
  latest = new Map<number, Tick>();
  owners = new Map<string, { token: number; mode: Mode }[]>();
  ticks = new Set<(ticks: Tick[]) => void>();
  statuses = new Set<(status: StreamStatus) => void>();
  setSubscriptions(ownerId: string, items: { token: number; mode: Mode }[]) {
    this.owners.set(ownerId, items);
  }
  removeOwner(ownerId: string) {
    this.owners.delete(ownerId);
  }
  getLatest(token: number) {
    return this.latest.get(token);
  }
  onTicks(callback: (ticks: Tick[]) => void) {
    this.ticks.add(callback);
    return () => this.ticks.delete(callback);
  }
  onStatus(callback: (status: StreamStatus) => void) {
    this.statuses.add(callback);
    callback("idle");
    return () => this.statuses.delete(callback);
  }
  emit(ticks: Tick[]) {
    for (const tick of ticks) {
      this.latest.set(tick.token, tick);
    }
    for (const callback of this.ticks) {
      callback(ticks);
    }
  }
  status(status: StreamStatus) {
    for (const callback of this.statuses) {
      callback(status);
    }
  }
}

class FakePort {
  name: string;
  sender:
    | {
        id?: string;
        url?: string;
      }
    | undefined;
  messages: WorkerMessage[] = [];
  disconnect = vi.fn();
  throwPost = false;
  messageListener?: MessageListener;
  disconnectListener?: DisconnectListener;
  onMessage = {
    addListener: (listener: MessageListener) => {
      this.messageListener = listener;
    },
  };
  onDisconnect = {
    addListener: (listener: DisconnectListener) => {
      this.disconnectListener = listener;
    },
  };
  constructor(name: string, sender?: { id?: string; url?: string }) {
    this.name = name;
    this.sender = sender;
  }
  postMessage(message: WorkerMessage) {
    expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    if (this.throwPost) {
      throw new Error("gone");
    }
    this.messages.push(message);
  }
  emit(message: unknown) {
    this.messageListener?.(message);
  }
  triggerDisconnect() {
    this.disconnectListener?.();
  }
}

function sender(id = "test", url = "chrome-extension://test/") {
  return { id, url };
}

async function setup() {
  vi.resetModules();
  const index = await import("./index");
  const ports = await import("./ports");
  const source = new FakeSource();
  ports.startPagePorts(source);
  return { source, index };
}

function connect(
  portName = "page",
  senderValue: { id?: string; url?: string } | null | undefined = sender(),
): FakePort {
  const port = new FakePort(portName, senderValue ?? undefined);
  connectListener?.(port);
  return port;
}

function requestPing(port: FakePort): void {
  port.emit({ kind: "request", id: "1", name: "ping", payload: null });
}

async function expectPingReply(port: FakePort): Promise<void> {
  await vi.waitFor(() =>
    expect(port.messages.at(-1)).toEqual({
      kind: "reply",
      id: "1",
      ok: true,
      data: { version: "1" },
    }),
  );
}

beforeEach(() => {
  connectListener = undefined;
  vi.useFakeTimers();
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onConnect: {
        addListener: (listener: ConnectListener) => {
          connectListener = listener;
        },
      },
    },
  });
});

describe("page ports", () => {
  it("disconnects a wrong sender id", async () => {
    await setup();
    const port = connect("page", sender("wrong"));
    expect(port.disconnect).toHaveBeenCalled();
  });

  it("disconnects a web page URL", async () => {
    await setup();
    const port = connect("page", sender("test", "https://example.com"));
    expect(port.disconnect).toHaveBeenCalled();
  });

  it("disconnects a URL that only looks similar", async () => {
    await setup();
    const port = connect(
      "page",
      sender("test", "chrome-extension://test.evil/"),
    );
    expect(port.disconnect).toHaveBeenCalled();
  });

  it("disconnects a missing sender", async () => {
    await setup();
    const port = connect("page", null);
    expect(port.disconnect).toHaveBeenCalled();
  });

  it("disconnects a wrong port name", async () => {
    await setup();
    const port = connect("other");
    expect(port.disconnect).toHaveBeenCalled();
  });

  it("ignores messages before hello and then handles a request", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    expect(port.messages).toEqual([]);
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    await vi.waitFor(() =>
      expect(port.messages.at(-1)).toEqual({
        kind: "reply",
        id: "1",
        ok: true,
        data: { version: "1" },
      }),
    );
  });

  it("ignores a second hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    const count = port.messages.length;
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages).toHaveLength(count);
    requestPing(port);
    await expectPingReply(port);
  });

  it("ignores a wrong protocol and then accepts hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit({ kind: "hello", protocol: 2, pageId: "p" });
    expect(port.messages).toEqual([]);
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages[0]).toEqual({ kind: "ready", protocol: 1 });
    requestPing(port);
    await expectPingReply(port);
  });

  it("ignores null and then accepts hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit(null);
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages[0]).toEqual({ kind: "ready", protocol: 1 });
    requestPing(port);
    await expectPingReply(port);
  });

  it("ignores text and then accepts hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit("text");
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages[0]).toEqual({ kind: "ready", protocol: 1 });
    requestPing(port);
    await expectPingReply(port);
  });

  it("ignores huge text and then accepts hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit("x".repeat(1_000_000));
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages[0]).toEqual({ kind: "ready", protocol: 1 });
    requestPing(port);
    await expectPingReply(port);
  });

  it("ignores an unknown message and then accepts hello", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit({ kind: "unknown" });
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    expect(port.messages[0]).toEqual({ kind: "ready", protocol: 1 });
    requestPing(port);
    await expectPingReply(port);
  });

  it("cancel aborts and sends no reply", async () => {
    const { index } = await setup();
    let aborted = false;
    index.handleRequest("ping", async (_payload, { signal }) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        });

        it("removes a canceled request after it finishes late", async () => {
          const { index } = await setup();
          let calls = 0;
          index.handleRequest("ping", async (_payload, { signal }) => {
            calls += 1;
            if (calls === 1) {
              await new Promise<void>((resolve) =>
                signal.addEventListener("abort", () => resolve(), {
                  once: true,
                }),
              );
            }
            return { version: String(calls) };
          });
          const port = connect();
          port.emit({ kind: "hello", protocol: 1, pageId: "p" });
          port.emit({ kind: "request", id: "1", name: "ping", payload: null });
          port.emit({ kind: "cancel", id: "1" });
          await Promise.resolve();
          port.emit({ kind: "request", id: "1", name: "ping", payload: null });
          await vi.waitFor(() =>
            expect(
              port.messages.filter((message) => message.kind === "reply"),
            ).toHaveLength(1),
          );
          expect(calls).toBe(2);
        });
      });
      return { version: "cancelled" };
    });
    const port = connect();
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    port.emit({ kind: "cancel", id: "1" });
    await Promise.resolve();
    expect(aborted).toBe(true);
    expect(port.messages.filter((message) => message.kind === "reply")).toEqual(
      [],
    );
  });

  it("runs a duplicate running id once", async () => {
    const { index } = await setup();
    const handler = vi.fn(() => ({ version: "1" }));
    index.handleRequest("ping", handler);
    const port = connect();
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
  });

  it("aborts a request on page close and sends nothing", async () => {
    const { index } = await setup();
    let aborted = false;
    index.handleRequest("ping", async (_payload, { signal }) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        });
      });
      return { version: "late" };
    });
    const port = connect();
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    port.emit({ kind: "request", id: "1", name: "ping", payload: null });
    port.triggerDisconnect();
    await Promise.resolve();
    expect(aborted).toBe(true);
    expect(port.messages.filter((message) => message.kind === "reply")).toEqual(
      [],
    );
  });

  it("keeps new subscriptions when an old page disconnects late", async () => {
    const { source } = await setup();
    const oldPort = connect();
    oldPort.emit({ kind: "hello", protocol: 1, pageId: "p" });
    const newPort = connect();
    newPort.emit({ kind: "hello", protocol: 1, pageId: "p" });
    newPort.emit({
      kind: "subscribe",
      items: [{ token: 1, mode: "ltp" }],
    });
    oldPort.triggerDisconnect();
    expect(source.owners.has("page:p")).toBe(true);
  });

  it("keeps other page data and owner when one page closes", async () => {
    const { source } = await setup();
    const one = connect();
    const two = connect();
    one.emit({ kind: "hello", protocol: 1, pageId: "one" });
    two.emit({ kind: "hello", protocol: 1, pageId: "two" });
    one.emit({ kind: "subscribe", items: [{ token: 1, mode: "ltp" }] });
    two.emit({ kind: "subscribe", items: [{ token: 2, mode: "ltp" }] });
    one.triggerDisconnect();
    expect(source.owners.has("page:one")).toBe(false);
    expect(source.owners.has("page:two")).toBe(true);
    source.emit([{ token: 2, ltp: 20, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    expect(two.messages.at(-1)).toEqual({
      kind: "ticks",
      full: false,
      items: [{ token: 2, ltp: 20, receivedAt: 2 }],
    });
  });

  it("sends two pages only their own data", async () => {
    const { source } = await setup();
    const one = connect();
    const two = connect();
    one.emit({ kind: "hello", protocol: 1, pageId: "one" });
    two.emit({ kind: "hello", protocol: 1, pageId: "two" });
    one.emit({ kind: "subscribe", items: [{ token: 1, mode: "ltp" }] });
    two.emit({ kind: "subscribe", items: [{ token: 2, mode: "ltp" }] });
    source.emit([
      { token: 1, ltp: 10, receivedAt: 1 },
      { token: 2, ltp: 20, receivedAt: 1 },
    ]);
    vi.advanceTimersByTime(500);
    const oneLast = one.messages.at(-1);
    const twoLast = two.messages.at(-1);
    expect(oneLast?.kind === "ticks" ? oneLast.items : []).toEqual([
      { token: 1, ltp: 10, receivedAt: 1 },
    ]);
    expect(twoLast?.kind === "ticks" ? twoLast.items : []).toEqual([
      { token: 2, ltp: 20, receivedAt: 1 },
    ]);
  });

  it("sends streamStatus to every page when status changes", async () => {
    const { source } = await setup();
    const one = connect();
    const two = connect();
    one.emit({ kind: "hello", protocol: 1, pageId: "one" });
    two.emit({ kind: "hello", protocol: 1, pageId: "two" });
    source.status("live");
    expect(one.messages.at(-1)).toEqual({
      kind: "streamStatus",
      status: "live",
    });
    expect(two.messages.at(-1)).toEqual({
      kind: "streamStatus",
      status: "live",
    });
  });

  it("postMessage throwing does not stop another page", async () => {
    const { index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const one = connect();
    const two = connect();
    one.throwPost = true;
    one.emit({ kind: "hello", protocol: 1, pageId: "one" });
    two.emit({ kind: "hello", protocol: 1, pageId: "two" });
    two.emit({ kind: "request", id: "1", name: "ping", payload: null });
    await vi.waitFor(() =>
      expect(two.messages.at(-1)).toEqual({
        kind: "reply",
        id: "1",
        ok: true,
        data: { version: "1" },
      }),
    );
  });

  it("keeps every sent message JSON round-trip unchanged", async () => {
    const { source, index } = await setup();
    index.handleRequest("ping", async () => ({ version: "1" }));
    const port = connect();
    port.emit({ kind: "hello", protocol: 1, pageId: "p" });
    source.latest.set(1, { token: 1, ltp: 10, receivedAt: 1 });
    port.emit({
      kind: "subscribe",
      items: [{ token: 1, mode: "ltp" }],
    });
    requestPing(port);
    await expectPingReply(port);
    source.emit([{ token: 1, ltp: 11, receivedAt: 2 }]);
    vi.advanceTimersByTime(500);
    source.status("live");
    expect(port.messages.some((message) => message.kind === "ready")).toBe(
      true,
    );
    expect(port.messages.some((message) => message.kind === "reply")).toBe(
      true,
    );
    expect(port.messages.some((message) => message.kind === "ticks")).toBe(
      true,
    );
    expect(
      port.messages.some((message) => message.kind === "streamStatus"),
    ).toBe(true);
  });
});
