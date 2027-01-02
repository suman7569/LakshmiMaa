import { beforeEach, describe, expect, it, vi } from "vitest";

const authMocks = vi.hoisted(() => ({ getApiSession: vi.fn() }));
vi.mock("../auth", () => authMocks);
const profileMocks = vi.hoisted(() => ({ getProfile: vi.fn() }));
vi.mock("../kite/client", () => profileMocks);

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  message(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  send(value: string): void {
    this.sent.push(value);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  FakeSocket.instances = [];
  authMocks.getApiSession.mockReset();
  authMocks.getApiSession.mockResolvedValue({
    apiKey: "key",
    accessToken: "token",
    createdAt: 1,
  });
  profileMocks.getProfile.mockReset();
  profileMocks.getProfile.mockResolvedValue({});
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("chrome", {
    runtime: {
      getPlatformInfo: vi.fn(async () => undefined),
    },
  });
});

describe("stream manager", () => {
  it("several owners open one socket and send exact subscribe/mode", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    manager.setSubscriptions("b", [{ token: 408065, mode: "full" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    expect(socket.sent).toEqual([
      JSON.stringify({ a: "subscribe", v: [408065] }),
      JSON.stringify({ a: "mode", v: ["full", [408065]] }),
    ]);
  });

  it("no subscriptions opens none and idle close after 60 seconds", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    manager.removeOwner("a");
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.readyState).toBe(3);
  });

  it("text message is life and callbacks receive parsed binary ticks", async () => {
    const manager = await import("./manager");
    const callback = vi.fn();
    manager.onTicks(callback);
    manager.setSubscriptions("a", [{ token: 738561, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    socket.message("text");
    expect(manager.getStreamStats().textMessages).toBe(1);
    const buffer = new ArrayBuffer(12);
    const view = new DataView(buffer);
    view.setUint16(0, 1, false);
    view.setUint16(2, 8, false);
    view.setUint32(4, 738561, false);
    view.setInt32(8, 12345, false);
    socket.message(buffer);
    expect(callback).toHaveBeenCalledWith([
      { token: 738561, ltp: 123.45, receivedAt: expect.any(Number) },
    ]);
  });
});
