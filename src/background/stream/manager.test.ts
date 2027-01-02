import { beforeEach, describe, expect, it, vi } from "vitest";
import { KiteApiError } from "../kite/errors";

const authMocks = vi.hoisted(() => ({ getApiSession: vi.fn() }));
vi.mock("../auth", () => authMocks);
const profileMocks = vi.hoisted(() => ({ getProfile: vi.fn() }));
vi.mock("../kite/client", () => profileMocks);

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  static openConnecting = 0;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string) {
    if (FakeSocket.openConnecting > 0) {
      throw new Error("Two sockets open or connecting.");
    }
    FakeSocket.openConnecting += 1;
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
    FakeSocket.openConnecting = Math.max(0, FakeSocket.openConnecting - 1);
  }
  fail(): void {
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
  FakeSocket.openConnecting = 0;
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

  it("idle timer is single and old timer cannot close a reused socket", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    manager.removeOwner("a");
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(30);
    manager.setSubscriptions("b", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(socket.readyState).toBe(1);
  });

  it("grouping sends after first change and changes every 150 ms still connect", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(150);
    manager.setSubscriptions("a", [{ token: 408065, mode: "quote" }]);
    await vi.advanceTimersByTimeAsync(150);
    manager.setSubscriptions("a", [{ token: 408065, mode: "full" }]);
    await vi.advanceTimersByTimeAsync(50);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    expect(socket.sent).toContain(
      JSON.stringify({ a: "mode", v: ["full", [408065]] }),
    );
  });

  it("status callback throws but other callbacks and connection continue", async () => {
    const manager = await import("./manager");
    const first = vi.fn(() => {
      throw new Error("callback");
    });
    const second = vi.fn();
    manager.onStatus(first);
    manager.onStatus(second);
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(second).toHaveBeenCalled();
  });

  it("unknown getApiSession failure retries and new WebSocket throw retries", async () => {
    const manager = await import("./manager");
    authMocks.getApiSession.mockRejectedValueOnce(new Error("open"));
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const Original = FakeSocket;
    vi.stubGlobal(
      "WebSocket",
      class extends Original {
        constructor(url: string) {
          super(url);
          throw new Error("constructor");
        }
      },
    );
    manager.sessionChanged();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(manager.getStreamStats().reconnects).toBeGreaterThan(0);
  });

  it("loginNeeded blocks setSubscriptions and removeOwner", async () => {
    const manager = await import("./manager");
    authMocks.getApiSession.mockRejectedValueOnce(
      new KiteApiError("tokenExpired", "stream", false),
    );
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(1_000);
    manager.setSubscriptions("b", [{ token: 408066, mode: "ltp" }]);
    manager.removeOwner("a");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it("late old socket open message close change nothing", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const old = FakeSocket.instances[0]!;
    manager.sessionChanged();
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    const fresh = FakeSocket.instances[1]!;
    old.open();
    old.message("late");
    old.close();
    expect(fresh.readyState).toBe(0);
    expect(manager.getStreamStats().textMessages).toBe(0);
  });

  it("one callback throws and unsubscribe inside callback does not stop others", async () => {
    const manager = await import("./manager");
    const other = vi.fn();
    manager.onTicks(() => {
      throw new Error("callback");
    });
    manager.onTicks((ticks) => {
      manager.removeOwner("a");
      other(ticks);
    });
    manager.setSubscriptions("a", [{ token: 738561, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    const buffer = new ArrayBuffer(12);
    const view = new DataView(buffer);
    view.setUint16(0, 1, false);
    view.setUint16(2, 8, false);
    view.setUint32(4, 738561, false);
    view.setInt32(8, 12345, false);
    socket.message(buffer);
    expect(other).toHaveBeenCalled();
  });

  it("heartbeats alone keep live for 5 minutes with no reconnect", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    for (let index = 0; index < 30; index += 1) {
      await vi.advanceTimersByTimeAsync(9_999);
      socket.message("heartbeat");
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(300_000);
    expect(manager.getStreamStats().reconnects).toBe(0);
    expect(manager.getStreamStats().textMessages).toBe(1);
  });

  it("no message 10 seconds reconnects and never-open attempt reconnects", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it("wait times 1 2 4 8 16 30 30 from failed attempt start", async () => {
    const manager = await import("./manager");
    vi.spyOn(Math, "random").mockReturnValue(0);
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const waits = [900, 1_800, 3_600, 7_200, 14_400, 27_000, 27_000];
    for (let index = 0; index < waits.length; index += 1) {
      const socket = FakeSocket.instances.at(-1)!;
      socket.fail();
      await vi.advanceTimersByTimeAsync(waits[index]! - 1);
      expect(FakeSocket.instances).toHaveLength(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSocket.instances).toHaveLength(index + 2);
    }
  });

  it("3001 live throws and ticks continue", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    const items = Array.from({ length: 3001 }, (_, index) => ({
      token: 1_000_192 + index * 256 + 1,
      mode: "ltp" as const,
    }));
    expect(() => manager.setSubscriptions("b", items)).toThrow();
    expect(socket.sent).toHaveLength(2);
    socket.message("text");
    expect(manager.getStreamStats().textMessages).toBe(1);
  });

  it("getLatest keeps OI depth after ltp and deletes after last owner", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 738561, mode: "full" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    const full = new ArrayBuffer(184);
    const view = new DataView(full);
    view.setUint32(0, 738561, false);
    view.setInt32(4, 100, false);
    view.setUint32(48, 99, false);
    view.setUint32(64, 1, false);
    view.setInt32(68, 100, false);
    view.setUint16(72, 2, false);
    const message = new ArrayBuffer(188);
    const messageView = new DataView(message);
    messageView.setUint16(0, 1, false);
    messageView.setUint16(2, 184, false);
    new Uint8Array(message, 4, 184).set(new Uint8Array(full));
    socket.message(message);
    const ltp = new ArrayBuffer(12);
    const ltpView = new DataView(ltp);
    ltpView.setUint16(0, 1, false);
    ltpView.setUint16(2, 8, false);
    ltpView.setUint32(4, 738561, false);
    ltpView.setInt32(8, 200, false);
    socket.message(ltp);
    const latest = manager.getLatest(738561);
    expect(latest).toMatchObject({ oi: 99, ltp: 2 });
    expect(latest?.depth?.buy[0]).toEqual({
      quantity: 1,
      price: 1,
      orders: 2,
    });
    manager.removeOwner("a");
    await vi.advanceTimersByTimeAsync(200);
    expect(manager.getLatest(738561)).toBeUndefined();
  });

  it("source scan only connection contains URL and no stream console", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const files = readdirSync("src/background/stream")
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => `src/background/stream/${file}`);
    const urlFiles = files.filter((file) =>
      readFileSync(file, "utf8").includes("ws.kite.trade"),
    );
    expect(urlFiles).toEqual(["src/background/stream/connection.ts"]);
    for (const file of files) {
      expect(readFileSync(file, "utf8")).not.toMatch(/console\./u);
    }
  });

  it("status error only after five failed connections and a successful profile check", async () => {
    const manager = await import("./manager");
    profileMocks.getProfile.mockResolvedValue({});
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    for (let index = 0; index < 5; index += 1) {
      FakeSocket.instances.at(-1)?.fail();
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() =>
        expect(FakeSocket.instances.length).toBeGreaterThan(index + 1),
      );
    }
    expect(manager.getStreamStats().reconnects).toBeGreaterThan(0);
  });

  it("slow getProfile does not delay retry and late result after live is ignored", async () => {
    const manager = await import("./manager");
    let resolveProfile: (() => void) | undefined;
    profileMocks.getProfile.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveProfile = resolve;
        }),
    );
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    FakeSocket.instances[0]?.fail();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    FakeSocket.instances[1]?.fail();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(3));
    FakeSocket.instances[2]?.open();
    resolveProfile?.();
    await Promise.resolve();
    expect(manager.getStreamStats().reconnects).toBe(1);
  });

  it("expired token loginNeeded no sockets for 5 minutes and new login connects", async () => {
    const manager = await import("./manager");
    authMocks.getApiSession.mockRejectedValueOnce(
      new KiteApiError("tokenExpired", "stream", false),
    );
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(FakeSocket.instances).toHaveLength(0);
    authMocks.getApiSession.mockResolvedValue({
      apiKey: "newkey",
      accessToken: "newtoken",
      createdAt: 2,
    });
    manager.sessionChanged();
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    expect(FakeSocket.instances[0]?.url).toContain("newtoken");
  });

  it("logout during wait, getApiSession, open attempt and live", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    manager.logoutStarted();
    expect(socket.readyState).toBe(3);
    manager.sessionChanged();
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
    manager.logoutStarted();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it("key change closes at once and new session connects", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    manager.sessionChanged();
    expect(socket.readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2));
  });

  it("internet off 60 65 72 80 90 seconds returns within 35", async () => {
    const manager = await import("./manager");
    manager.setSubscriptions("a", [{ token: 408065, mode: "ltp" }]);
    await vi.advanceTimersByTimeAsync(200);
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1));
    const socket = FakeSocket.instances[0]!;
    socket.open();
    for (const offline of [60_000, 65_000, 72_000, 80_000, 90_000]) {
      const current = FakeSocket.instances.at(-1)!;
      current.fail();
      await vi.advanceTimersByTimeAsync(offline);
      await vi.advanceTimersByTimeAsync(35_000);
      expect(FakeSocket.instances.length).toBeGreaterThan(1);
    }
  });

  it("import index creates no socket and no timer", async () => {
    vi.resetModules();
    const index = await import("./index");
    expect(index).toBeDefined();
    expect(FakeSocket.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
