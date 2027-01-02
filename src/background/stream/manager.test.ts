import "fake-indexeddb/auto";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import {
  checkOneSocket,
  fullMessage,
  ltpMessage,
  openSockets,
  resetWorld,
  wait,
  world,
} from "../../test/fakeKiteSocket";

const auth = vi.hoisted(() => ({ getApiSession: vi.fn() }));
vi.mock("../auth", () => auth);
const client = vi.hoisted(() => ({ getProfile: vi.fn() }));
vi.mock("../kite/client", () => client);

const STOCK = 738561;
const OTHER = 408065;
const getPlatformInfo = vi.fn();
let manager: typeof import("./manager");
let KiteApiError: typeof import("../kite/errors").KiteApiError;
let statuses: StreamStatus[];

const login = (accessToken = "SECRETTOKEN") =>
  auth.getApiSession.mockResolvedValue({
    apiKey: "SECRETKEY",
    accessToken,
    createdAt: 1,
  });
const one = (token = STOCK, mode: Mode = "ltp") => [{ token, mode }];
const last = () => world.sockets.at(-1)!;
const status = () => statuses.at(-1);

/** Subscribes and returns an open, live socket driven by the test. */
async function liveSocket(mode: Mode = "ltp") {
  world.automatic = false;
  manager.setSubscriptions("a", one(STOCK, mode));
  await wait(200);
  last().open();
  last().message(new ArrayBuffer(1));
  expect(status()).toBe("live");
  return last();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 4, 5) });
  vi.resetModules();
  resetWorld();
  auth.getApiSession.mockReset();
  client.getProfile.mockReset().mockResolvedValue({});
  getPlatformInfo.mockReset().mockResolvedValue({});
  vi.stubGlobal("chrome", { runtime: { getPlatformInfo } });
  login();
  ({ KiteApiError } = await import("../kite/errors"));
  manager = await import("./manager");
  statuses = [];
  manager.onStatus((value) => statuses.push(value));
});

afterEach(() => {
  checkOneSocket();
  vi.restoreAllMocks();
});

describe("subscriptions", () => {
  it("opens no socket and no timer on import or without subscriptions", async () => {
    await import("./index");
    manager.setSubscriptions("a", []);
    await wait(60_000);
    expect(world.sockets).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(statuses).toEqual(["idle"]);
  });

  it("joins owners in one socket and sends exact messages", async () => {
    await liveSocket("ltp");
    expect(last().sent).toEqual([
      { a: "subscribe", v: [STOCK] },
      { a: "mode", v: ["ltp", [STOCK]] },
    ]);
    last().sent.length = 0;

    manager.setSubscriptions("b", one(STOCK, "full"));
    await wait(200);
    expect(last().sent).toEqual([{ a: "mode", v: ["full", [STOCK]] }]);
    last().sent.length = 0;

    manager.removeOwner("b");
    await wait(200);
    expect(last().sent).toEqual([{ a: "mode", v: ["ltp", [STOCK]] }]);
    last().sent.length = 0;

    manager.setSubscriptions("a", one(OTHER, "quote"));
    await wait(200);
    expect(last().sent).toEqual([
      { a: "unsubscribe", v: [STOCK] },
      { a: "subscribe", v: [OTHER] },
      { a: "mode", v: ["quote", [OTHER]] },
    ]);
    last().sent.length = 0;

    manager.setSubscriptions("a", one(OTHER, "quote"));
    await wait(1_000);
    expect(last().sent).toEqual([]);
    expect(world.sockets).toHaveLength(1);
  });

  it("opens one socket for several owners at the same moment", async () => {
    for (const owner of ["a", "b", "c", "d"]) {
      manager.setSubscriptions(owner, one());
    }
    await wait(5_000);
    expect(world.sockets).toHaveLength(1);
  });

  it("groups changes for 200 ms from the first one", async () => {
    const socket = await liveSocket();
    socket.sent.length = 0;
    for (let index = 1; index <= 10; index += 1) {
      manager.setSubscriptions("b", one(256 * index + 1));
      await wait(150);
    }
    // Ten changes in 1.5 seconds are sent in a few groups, not never.
    const messages = socket.sent as { a: string }[];
    const subscribed = messages.filter((message) => message.a === "subscribe");
    expect(subscribed.length).toBeGreaterThanOrEqual(4);
    expect(subscribed.length).toBeLessThan(10);
  });

  it("connects while subscriptions change all the time", async () => {
    for (let index = 1; index <= 10; index += 1) {
      manager.setSubscriptions("a", one(256 * index + 1));
      await wait(150);
    }
    expect(status()).toBe("live");
  });

  it("refuses 3001 tokens and keeps the running ones", async () => {
    const socket = await liveSocket();
    const ticks: Tick[] = [];
    manager.onTicks((list) => ticks.push(...list));
    socket.sent.length = 0;
    const items = Array.from({ length: 3_000 }, (_, index) => ({
      token: 256 * (index + 10_000) + 2,
      mode: "ltp" as const,
    }));
    expect(() => manager.setSubscriptions("b", items)).toThrow(
      expect.objectContaining({ code: "tooManyInstruments" }),
    );
    await wait(1_000);
    expect(socket.sent).toEqual([]);
    socket.message(ltpMessage(STOCK, 100));
    expect(ticks).toHaveLength(1);
    manager.setSubscriptions("b", items.slice(1));
    await wait(200);
    expect(socket.sent).toHaveLength(2);
  });
});

describe("idle", () => {
  it("unsubscribes at once and closes after 60 seconds", async () => {
    manager.setSubscriptions("a", one());
    await wait(3_000);
    last().sent.length = 0;
    manager.removeOwner("a");
    await wait(200);
    expect(last().sent).toEqual([{ a: "unsubscribe", v: [STOCK] }]);
    await wait(59_900);
    expect(openSockets()).toHaveLength(1);
    await wait(100);
    expect(openSockets()).toHaveLength(0);
    expect(status()).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the socket for a new subscription at 59 seconds", async () => {
    manager.setSubscriptions("a", one());
    await wait(3_000);
    manager.removeOwner("a");
    await wait(59_000);
    last().sent.length = 0;
    manager.setSubscriptions("b", one(OTHER));
    await wait(120_000);
    expect(world.sockets).toHaveLength(1);
    expect(status()).toBe("live");
    expect(last().sent[0]).toEqual({ a: "subscribe", v: [OTHER] });
  });

  it("is not closed by a timer left from an earlier removal", async () => {
    manager.setSubscriptions("a", one());
    await wait(3_000);
    manager.removeOwner("a");
    await wait(1_000);
    manager.removeOwner("unknown");
    await wait(10_000);
    manager.setSubscriptions("b", one(OTHER));
    await wait(120_000);
    expect(openSockets()).toHaveLength(1);
    expect(status()).toBe("live");
  });

  it("stops retrying at once when nobody is left", async () => {
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(10_000);
    manager.removeOwner("a");
    await wait(200);
    expect(status()).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("reconnect", () => {
  it("stays live on heartbeats alone for 5 minutes", async () => {
    manager.setSubscriptions("a", one());
    await wait(300_000);
    expect(world.sockets).toHaveLength(1);
    expect(statuses).toEqual(["idle", "connecting", "live"]);
    expect(manager.getStreamStats().reconnects).toBe(0);
  });

  it("is live only after the first message, and text counts too", async () => {
    world.automatic = false;
    manager.setSubscriptions("a", one());
    await wait(200);
    last().open();
    expect(status()).toBe("connecting");
    last().message('{"type":"message","data":"hello"}');
    expect(status()).toBe("live");
  });

  it("reconnects after 10 silent seconds", async () => {
    const socket = await liveSocket();
    await wait(9_999);
    expect(status()).toBe("live");
    await wait(1);
    expect(status()).toBe("reconnecting");
    expect(socket.readyState).toBe(2);
    await wait(1_000);
    expect(world.sockets).toHaveLength(2);
  });

  it("gives up an attempt that never opens", async () => {
    world.network = "hang";
    manager.setSubscriptions("a", one());
    await wait(10_250);
    expect(world.sockets).toHaveLength(2);
  });

  it("waits 1, 2, 4, 8, 16, 30, 30 seconds from the start of an attempt", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(125_000);
    const starts = world.sockets.map((socket) => socket.createdAt);
    const gaps = starts.slice(1).map((time, index) => time - starts[index]!);
    expect(gaps.slice(0, 7)).toEqual(
      [1, 2, 4, 8, 16, 30, 30].map((s) => s * 1_000),
    );
  });

  it("never waits longer than 30 seconds", async () => {
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(600_000);
    const starts = world.sockets.map((socket) => socket.createdAt);
    for (const [index, time] of starts.slice(7).entries()) {
      const gap = time - starts[index + 6]!;
      expect(gap).toBeGreaterThanOrEqual(27_000);
      expect(gap).toBeLessThanOrEqual(30_000);
    }
  });

  it("resets the wait only after 30 stable seconds", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    await liveSocket();
    const lose = async () => {
      const before = Date.now();
      last().drop();
      const count = world.sockets.length;
      while (world.sockets.length === count) {
        await wait(100);
      }
      last().open();
      last().message(new ArrayBuffer(1));
      return Date.now() - before;
    };
    expect(await lose()).toBe(1_000);
    expect(await lose()).toBe(2_000);
    for (let second = 0; second < 29; second += 1) {
      await wait(1_000);
      last().message(new ArrayBuffer(1));
    }
    expect(await lose()).toBe(4_000);
    for (let second = 0; second < 30; second += 1) {
      await wait(1_000);
      last().message(new ArrayBuffer(1));
    }
    expect(await lose()).toBe(1_000);
  });

  it.each(
    (["down", "hang"] as const).flatMap((network) =>
      [60, 65, 72, 80, 90].map((seconds) => [network, seconds] as const),
    ),
  )(
    "is live within 35 seconds after internet loss (%s, %i s)",
    async (network, seconds) => {
      client.getProfile.mockRejectedValue(
        new KiteApiError("network", "profile", true),
      );
      manager.setSubscriptions("a", one());
      await wait(40_000);
      world.network = network;
      await wait(seconds * 1_000);
      expect(status()).toBe("reconnecting");
      world.network = "up";
      await wait(35_000);
      expect(status()).toBe("live");
      expect(statuses).not.toContain("error");
    },
  );

  it("sends everything again, with changes made while offline", async () => {
    manager.setSubscriptions("a", one(STOCK, "full"));
    await wait(3_000);
    world.network = "down";
    await wait(20_000);
    manager.setSubscriptions("b", one(OTHER, "ltp"));
    world.network = "up";
    await wait(35_000);
    expect(last().sent).toEqual([
      { a: "subscribe", v: [STOCK, OTHER] },
      { a: "mode", v: ["full", [STOCK]] },
      { a: "mode", v: ["ltp", [OTHER]] },
    ]);
  });

  it("ignores late events of an old socket", async () => {
    const old = await liveSocket();
    const { onopen, onmessage, onclose } = old;
    const ticks = vi.fn();
    manager.onTicks(ticks);
    await wait(10_000);
    await wait(1_000);
    last().open();
    last().message(new ArrayBuffer(1));
    const before = [...statuses];
    onopen?.();
    onmessage?.({ data: ltpMessage(STOCK, 100) });
    onclose?.();
    await wait(5_000);
    expect(statuses).toEqual(before);
    expect(ticks).not.toHaveBeenCalled();
    expect(world.sockets).toHaveLength(2);
  });

  it("retries when the session cannot be read or the socket throws", async () => {
    auth.getApiSession.mockRejectedValueOnce(new Error("storage"));
    manager.setSubscriptions("a", one());
    await wait(5_000);
    expect(status()).toBe("live");

    const Working = globalThis.WebSocket;
    vi.stubGlobal(
      "WebSocket",
      class {
        static OPEN = 1;
        constructor() {
          throw new Error("blocked");
        }
      },
    );
    last().drop();
    await wait(5_000);
    expect(status()).toBe("reconnecting");
    vi.stubGlobal("WebSocket", Working);
    await wait(31_000);
    expect(status()).toBe("live");
  });

  it("retries when reading the session never ends", async () => {
    auth.getApiSession.mockReturnValueOnce(new Promise(() => undefined));
    manager.setSubscriptions("a", one());
    await wait(15_000);
    expect(status()).toBe("live");
  });
});

describe("status error", () => {
  it("shows error once when sockets fail but the login is fine", async () => {
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(300_000);
    expect(statuses).toEqual(["idle", "connecting", "reconnecting", "error"]);
    expect(world.sockets.length).toBeGreaterThan(10);
    world.network = "up";
    await wait(35_000);
    expect(status()).toBe("live");
  });

  it("does not count drops of a live connection", async () => {
    await liveSocket();
    for (let index = 0; index < 8; index += 1) {
      last().drop();
      await wait(30_000);
      // The attempt may have timed out, so use the newest one.
      last().open();
      last().message(new ArrayBuffer(1));
    }
    expect(statuses).not.toContain("error");
  });

  it("shows only reconnecting when the login check is slow to fail", async () => {
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(8_000);
    world.network = "up";
    await wait(60_000);
    expect(status()).toBe("live");
    client.getProfile.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(
            () => reject(new KiteApiError("timeout", "profile", true)),
            48_000,
          );
        }),
    );
    statuses.length = 0;
    world.network = "down";
    await wait(200_000);
    expect(statuses).toEqual(["reconnecting"]);
  });
});

describe("login", () => {
  it.each(["none", "expired"])(
    "asks for login and waits (%s)",
    async (kind) => {
      if (kind === "none") {
        auth.getApiSession.mockResolvedValue(null);
      } else {
        auth.getApiSession.mockRejectedValue(
          new KiteApiError("tokenExpired", "stream", false),
        );
      }
      manager.setSubscriptions("a", one());
      await wait(300_000);
      expect(status()).toBe("loginNeeded");
      expect(world.sockets).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("keeps loginNeeded when subscriptions change", async () => {
    auth.getApiSession.mockResolvedValue(null);
    manager.setSubscriptions("a", one());
    await wait(1_000);
    statuses.length = 0;
    manager.setSubscriptions("b", one(OTHER));
    await wait(60_000);
    expect(statuses).toEqual([]);
    manager.removeOwner("a");
    manager.removeOwner("b");
    manager.setSubscriptions("c", one());
    await wait(60_000);
    expect(statuses).toEqual(["idle", "loginNeeded"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops when Kite says the token expired, then uses the new one", async () => {
    world.network = "down";
    client.getProfile.mockRejectedValue(
      new KiteApiError("tokenExpired", "profile", false),
    );
    manager.setSubscriptions("a", one());
    await wait(5_000);
    expect(status()).toBe("loginNeeded");
    const count = world.sockets.length;
    await wait(300_000);
    expect(world.sockets).toHaveLength(count);

    world.network = "up";
    login("NEWTOKEN");
    manager.sessionChanged();
    await wait(3_000);
    expect(status()).toBe("live");
    expect(last().url).toContain("NEWTOKEN");
  });

  it("does not wait for the login check, and ignores a late answer", async () => {
    let fail: (() => void) | undefined;
    client.getProfile.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = () =>
            reject(new KiteApiError("tokenExpired", "profile", false));
        }),
    );
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(8_000);
    expect(client.getProfile).toHaveBeenCalledTimes(1);
    expect(world.sockets.length).toBeGreaterThanOrEqual(4);
    world.network = "up";
    await wait(10_000);
    expect(status()).toBe("live");
    fail?.();
    await wait(5_000);
    expect(status()).toBe("live");
  });

  it("checks a new session even if an old check is still running", async () => {
    client.getProfile.mockReturnValue(new Promise(() => undefined));
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(5_000);
    client.getProfile.mockClear();
    manager.sessionChanged();
    await wait(5_000);
    expect(client.getProfile).toHaveBeenCalledTimes(1);
  });

  it.each(["live", "opening", "waiting", "reading the session"])(
    "stops at once on logout while %s",
    async (moment) => {
      if (moment === "live") {
        manager.setSubscriptions("a", one());
        await wait(3_000);
      } else if (moment === "opening") {
        world.network = "hang";
        manager.setSubscriptions("a", one());
        await wait(300);
      } else if (moment === "waiting") {
        world.network = "down";
        manager.setSubscriptions("a", one());
        await wait(8_000);
      } else {
        auth.getApiSession.mockImplementation(
          () =>
            new Promise((resolve) => {
              setTimeout(
                () => resolve({ apiKey: "k", accessToken: "t", createdAt: 1 }),
                500,
              );
            }),
        );
        manager.setSubscriptions("a", one());
        await wait(300);
      }
      const count = world.sockets.length;
      manager.logoutStarted();
      expect(openSockets()).toHaveLength(0);
      expect(status()).toBe("loginNeeded");
      // logout() may wait 15 seconds for Kite. Nothing may connect meanwhile.
      manager.setSubscriptions("b", one(OTHER));
      await wait(15_000);
      expect(world.sockets).toHaveLength(count);
      auth.getApiSession.mockResolvedValue(null);
      manager.sessionChanged();
      await wait(60_000);
      expect(world.sockets).toHaveLength(count);
      expect(status()).toBe("loginNeeded");
    },
  );

  it("moves to the new login when the session changes while live", async () => {
    manager.setSubscriptions("a", one());
    await wait(3_000);
    const old = last();
    login("NEWTOKEN");
    manager.sessionChanged();
    expect(old.readyState).toBe(2);
    await wait(3_000);
    expect(status()).toBe("live");
    expect(last().url).toContain("NEWTOKEN");
  });
});

describe("ticks", () => {
  it("keeps OI and depth in getLatest but not in the callback", async () => {
    const socket = await liveSocket("full");
    const ticks: Tick[] = [];
    manager.onTicks((list) => ticks.push(...list));
    socket.message(fullMessage(STOCK, 10_000, 77));
    socket.message(ltpMessage(STOCK, 10_050));
    expect(manager.getLatest(STOCK)).toMatchObject({ ltp: 100.5, oi: 77 });
    expect(manager.getLatest(STOCK)?.depth?.buy[0]).toEqual({
      quantity: 25,
      price: 100,
      orders: 3,
    });
    expect(ticks[1]).toEqual({
      token: STOCK,
      ltp: 100.5,
      receivedAt: Date.now(),
    });
  });

  it("forgets a token when its last owner leaves, and on logout", async () => {
    const socket = await liveSocket();
    const ticks = vi.fn();
    manager.onTicks(ticks);
    manager.setSubscriptions("b", one());
    socket.message(ltpMessage(STOCK, 100));
    manager.removeOwner("a");
    expect(manager.getLatest(STOCK)?.ltp).toBe(1);
    manager.removeOwner("b");
    await wait(200);
    expect(manager.getLatest(STOCK)).toBeUndefined();
    ticks.mockClear();
    socket.message(ltpMessage(STOCK, 200));
    expect(ticks).not.toHaveBeenCalled();
    expect(manager.getLatest(STOCK)).toBeUndefined();

    manager.setSubscriptions("a", one());
    socket.message(ltpMessage(STOCK, 300));
    expect(manager.getLatest(STOCK)?.ltp).toBe(3);
    manager.logoutStarted();
    expect(manager.getLatest(STOCK)).toBeUndefined();
  });

  it("keeps the latest tick when remove and add happen within 200 ms", async () => {
    const socket = await liveSocket();
    manager.setSubscriptions("b", one());
    socket.message(ltpMessage(STOCK, 100));
    manager.removeOwner("a");
    manager.removeOwner("b");
    manager.setSubscriptions("b", one());
    await wait(199);
    expect(manager.getLatest(STOCK)?.ltp).toBe(1);
    await wait(1);
    expect(manager.getLatest(STOCK)?.ltp).toBe(1);
  });

  it("survives broken callbacks and callbacks that leave", async () => {
    const good = vi.fn();
    const goodStatus = vi.fn();
    const broken = () => {
      throw new Error("broken");
    };
    manager.onStatus(broken);
    manager.onStatus(goodStatus);
    manager.onTicks(broken);
    const leave = manager.onTicks(() => leave());
    manager.onTicks(good);
    const socket = await liveSocket();
    socket.message(ltpMessage(STOCK, 100));
    socket.message(ltpMessage(STOCK, 200));
    expect(good).toHaveBeenCalledTimes(2);
    expect(goodStatus).toHaveBeenLastCalledWith("live");
  });

  it("can be stopped from inside a status callback", async () => {
    const ticks = vi.fn();
    manager.onTicks(ticks);
    manager.onStatus((value) => {
      if (value === "live") {
        manager.logoutStarted();
      }
    });
    world.automatic = false;
    manager.setSubscriptions("a", one());
    await wait(200);
    last().open();
    last().message(ltpMessage(STOCK, 100));
    expect(ticks).not.toHaveBeenCalled();
    expect(openSockets()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts bad and ignored packets and keeps the good ones", async () => {
    const socket = await liveSocket();
    socket.message(ltpMessage(256 + 3, 100));
    socket.message(new ArrayBuffer(3));
    expect(manager.getStreamStats()).toMatchObject({ ignored: 1, bad: 0 });
    socket.message(ltpMessage(STOCK, 100).slice(0, 9));
    expect(manager.getStreamStats()).toMatchObject({ ignored: 1, bad: 1 });
  });
});

describe("keep awake", () => {
  it("runs while waiting, also after a session change and in error", async () => {
    world.network = "down";
    getPlatformInfo.mockRejectedValue(new Error("no"));
    manager.setSubscriptions("a", one());
    await wait(1_000);
    manager.sessionChanged();
    await wait(60_000);
    expect(getPlatformInfo).toHaveBeenCalledTimes(3);
    await wait(60_000);
    expect(status()).toBe("error");
    expect(getPlatformInfo).toHaveBeenCalledTimes(6);
    world.network = "up";
    await wait(35_000);
    getPlatformInfo.mockClear();
    await wait(120_000);
    expect(getPlatformInfo).not.toHaveBeenCalled();
  });
});

describe("replay", () => {
  /** IndexedDB needs real timers between its steps. */
  async function settle<T>(promise: Promise<T>): Promise<T> {
    let done = false;
    const end = () => {
      done = true;
    };
    promise.then(end, end);
    while (!done) {
      await wait(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return promise;
  }

  beforeEach(() => {
    // fake-indexeddb uses setImmediate, so leave that one real.
    vi.useFakeTimers({
      now: Date.UTC(2027, 0, 4, 5),
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
      ],
    });
  });

  async function record() {
    const replay = await import("./replay");
    const socket = await liveSocket("full");
    const ticks: Tick[] = [];
    const off = manager.onTicks((list) => ticks.push(...list));
    replay.startRecording();
    socket.message(fullMessage(STOCK, 10_000, 77));
    await wait(1_000);
    socket.message('{"type":"order","data":"PRIVATEORDER"}');
    socket.message('{"type":"error","data":"PRIVATEORDER"}');
    await wait(4_000);
    socket.message(ltpMessage(STOCK, 10_050));
    const info = await settle(replay.stopRecording("day"));
    off();
    const text = await settle(replay.exportRecording("day"));
    await settle(replay.importRecording("copy", text));
    return { ticks, text, info };
  }

  it("repeats the same ticks without Kite, with the original gaps", async () => {
    const { ticks, text, info } = await record();
    expect(info).toEqual({ frames: 2, bytes: 200, full: false });
    for (const secret of ["PRIVATEORDER", "SECRETKEY", "SECRETTOKEN", "wss"]) {
      expect(text).not.toContain(secret);
      expect(JSON.stringify(manager.getStreamStats())).not.toContain(secret);
    }
    expect(manager.getStreamStats().textMessages).toBe(2);

    const replayed: Tick[] = [];
    const times: number[] = [];
    manager.onTicks((list) => {
      replayed.push(...list);
      times.push(Date.now());
    });
    const count = world.sockets.length;
    statuses.length = 0;
    const done = manager.startReplay("copy", { speed: 1 });
    while (replayed.length === 0) {
      await wait(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(openSockets()).toHaveLength(0);
    // Changes during a replay are only remembered.
    manager.setSubscriptions("b", one(OTHER));
    manager.sessionChanged();
    await wait(2_000);
    expect(world.sockets).toHaveLength(count);
    expect(statuses).toEqual(["idle"]);
    await expect(manager.startReplay("copy", { speed: 1 })).rejects.toThrow(
      "already running",
    );
    await wait(3_000);
    await done;
    expect(replayed).toEqual(ticks);
    expect(times[1]! - times[0]!).toBe(5_000);

    await wait(300);
    expect(manager.getLatest(STOCK)).toBeUndefined();
    expect(world.sockets).toHaveLength(count + 1);
    last().open();
    expect(last().sent[0]).toEqual({ a: "subscribe", v: [STOCK, OTHER] });
  });

  it("can be stopped, and stays logged out if logout came meanwhile", async () => {
    await record();
    const count = world.sockets.length;
    const done = manager.startReplay("copy", { speed: 0.001 });
    for (let index = 0; index < 20; index += 1) {
      await wait(1);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(status()).toBe("idle");
    manager.logoutStarted();
    manager.stopReplay();
    await done;
    await wait(60_000);
    expect(world.sockets).toHaveLength(count);
    expect(status()).toBe("loginNeeded");
  });

  it("leaves the real stream alone when it cannot start", async () => {
    const socket = await liveSocket();
    statuses.length = 0;
    await expect(
      settle(manager.startReplay("missing", { speed: 1 })),
    ).rejects.toThrow("not found");
    for (const speed of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(manager.startReplay("x", { speed })).rejects.toThrow(
        "speed",
      );
    }
    const open = vi
      .spyOn(IDBDatabase.prototype, "transaction")
      .mockImplementationOnce(() => {
        throw new Error("database");
      });
    await expect(
      settle(manager.startReplay("missing", { speed: 1 })),
    ).rejects.toThrow("database");
    open.mockRestore();
    expect(statuses).toEqual([]);
    expect(socket.readyState).toBe(1);
  });

  it("does not start after stopReplay() during loading", async () => {
    await record();
    const socket = last();
    socket.message(new ArrayBuffer(1));
    const done = manager.startReplay("copy", { speed: 0 });
    manager.stopReplay();
    await settle(done);
    expect(socket.readyState).toBe(1);
  });
});

describe("secrets and source", () => {
  it("has the address in one file only and never logs", () => {
    const folder = "src/background/stream";
    const files = readdirSync(folder).filter(
      (file) => !file.endsWith(".test.ts"),
    );
    const source = (file: string) => readFileSync(`${folder}/${file}`, "utf8");
    expect(files.filter((f) => source(f).includes("ws.kite.trade"))).toEqual([
      "connection.ts",
    ]);
    expect(files.filter((f) => /console\./u.test(source(f)))).toEqual([]);
  });

  it("encodes the key and token in the address", async () => {
    login("a&b=c d");
    manager.setSubscriptions("a", one());
    await wait(300);
    expect(last().url).toBe(
      "wss://ws.kite.trade?api_key=SECRETKEY&access_token=a%26b%3Dc%20d",
    );
    expect(last().binaryType).toBe("arraybuffer");
  });

  it("writes nothing to the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (name) => vi.spyOn(console, name),
    );
    world.network = "down";
    manager.setSubscriptions("a", one());
    await wait(60_000);
    manager.logoutStarted();
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
