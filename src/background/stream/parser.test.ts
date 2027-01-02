import { describe, expect, it } from "vitest";
import type { Tick } from "../../shared/types/stream";
import { mergeTick, parseMessage } from "./parser";

type PacketType = "ltp" | "index28" | "index32" | "normal44" | "normal184";

function packet(
  type: PacketType,
  token: number,
  values: Record<string, number> = {},
): ArrayBuffer {
  const length =
    type === "ltp"
      ? 8
      : type === "index28"
        ? 28
        : type === "index32"
          ? 32
          : type === "normal44"
            ? 44
            : 184;
  const buffer = new ArrayBuffer(length);
  const view = new DataView(buffer);
  view.setUint32(0, token, false);
  view.setInt32(4, values.ltp ?? 101, false);
  if (type === "index28" || type === "index32") {
    view.setInt32(8, values.high ?? 102, false);
    view.setInt32(12, values.low ?? 103, false);
    view.setInt32(16, values.open ?? 104, false);
    view.setInt32(20, values.close ?? 105, false);
    view.setInt32(24, values.change ?? 106, false);
    if (type === "index32") {
      view.setUint32(28, values.exchangeTime ?? 107, false);
    }
  } else if (type === "normal44" || type === "normal184") {
    view.setUint32(8, values.lastQuantity ?? 108, false);
    view.setInt32(12, values.averagePrice ?? 109, false);
    view.setUint32(16, values.volume ?? 110, false);
    view.setUint32(20, values.buyQuantity ?? 111, false);
    view.setUint32(24, values.sellQuantity ?? 112, false);
    view.setInt32(28, values.open ?? 113, false);
    view.setInt32(32, values.high ?? 114, false);
    view.setInt32(36, values.low ?? 115, false);
    view.setInt32(40, values.close ?? 116, false);
    if (type === "normal184") {
      view.setUint32(44, values.lastTradeTime ?? 117, false);
      view.setUint32(48, values.oi ?? 118, false);
      view.setInt32(52, values.oiDayHigh ?? 119, false);
      view.setInt32(56, values.oiDayLow ?? 120, false);
      view.setUint32(60, values.exchangeTime ?? 121, false);
      for (let row = 0; row < 10; row += 1) {
        const offset = 64 + row * 12;
        view.setUint32(offset, values[`quantity${row}`] ?? row + 1, false);
        view.setInt32(offset + 4, values[`price${row}`] ?? row + 2, false);
        view.setUint16(offset + 8, values[`orders${row}`] ?? row + 3, false);
      }
    }
  }
  return buffer;
}

function message(packets: ArrayBuffer[], count = packets.length): ArrayBuffer {
  const size =
    2 + packets.reduce((total, item) => total + 2 + item.byteLength, 0);
  const buffer = new ArrayBuffer(size);
  const view = new DataView(buffer);
  view.setUint16(0, count, false);
  let offset = 2;
  for (const item of packets) {
    view.setUint16(offset, item.byteLength, false);
    offset += 2;
    new Uint8Array(buffer, offset, item.byteLength).set(new Uint8Array(item));
    offset += item.byteLength;
  }
  return buffer;
}

function hexMessage(hex: string): ArrayBuffer {
  const bytes = hex.match(/.{2}/gu)?.map((part) => Number.parseInt(part, 16));
  if (!bytes) {
    throw new Error("bad hex");
  }
  return Uint8Array.from(bytes).buffer;
}

describe("Kite WebSocket packet parser", () => {
  it("parser source uses DataView, a named count constant and no logging", () => {
    const source = readFileSync("src/background/stream/parser.ts", "utf8");
    expect(source).toContain("new DataView");
    expect(source).toContain("PACKET_COUNT_BYTES = 2");
    expect(source).toContain("LITTLE_ENDIAN = false");
    expect(source).toContain("Confirm this with a real packet");
    expect(source).not.toMatch(/console\.|process\.stdout/u);
  });

  it("parses ltp, normal44, normal184, index28 and index32 with every field", () => {
    const ltp = packet("ltp", 738561, { ltp: 101 });
    const normal44 = packet("normal44", 738561, {
      ltp: 201,
      lastQuantity: 202,
      averagePrice: 203,
      volume: 204,
      buyQuantity: 205,
      sellQuantity: 206,
      open: 207,
      high: 208,
      low: 209,
      close: 210,
    });
    const normal184 = packet("normal184", 738561, {
      ltp: 301,
      lastQuantity: 302,
      averagePrice: 303,
      volume: 304,
      buyQuantity: 305,
      sellQuantity: 306,
      open: 307,
      high: 308,
      low: 309,
      close: 310,
      lastTradeTime: 311,
      oi: 312,
      oiDayHigh: 313,
      oiDayLow: 314,
      exchangeTime: 315,
    });
    const index28 = packet("index28", 256265, {
      ltp: 401,
      high: 402,
      low: 403,
      open: 404,
      close: 405,
      change: 406,
    });
    const index32 = packet("index32", 265, {
      ltp: 501,
      high: 502,
      low: 503,
      open: 504,
      close: 505,
      change: 506,
      exchangeTime: 507,
    });
    const result = parseMessage(
      message([ltp, normal44, normal184, index28, index32]),
      1000,
    );
    expect(result.bad).toBe(0);
    expect(result.ignored).toBe(0);
    expect(result.ticks).toEqual([
      { token: 738561, ltp: 1.01, receivedAt: 1000 },
      {
        token: 738561,
        ltp: 2.01,
        receivedAt: 1000,
        lastQuantity: 202,
        averagePrice: 2.03,
        volume: 204,
        buyQuantity: 205,
        sellQuantity: 206,
        open: 2.07,
        high: 2.08,
        low: 2.09,
        close: 2.1,
      },
      {
        token: 738561,
        ltp: 3.01,
        receivedAt: 1000,
        lastQuantity: 302,
        averagePrice: 3.03,
        volume: 304,
        buyQuantity: 305,
        sellQuantity: 306,
        open: 3.07,
        high: 3.08,
        low: 3.09,
        close: 3.1,
        oi: 312,
        lastTradeTime: 311_000,
        exchangeTime: 315_000,
        depth: {
          buy: Array.from({ length: 5 }, (_, row) => ({
            quantity: row + 1,
            price: (row + 2) / 100,
            orders: row + 3,
          })),
          sell: Array.from({ length: 5 }, (_, row) => ({
            quantity: row + 6,
            price: (row + 7) / 100,
            orders: row + 8,
          })),
        },
      },
      {
        token: 256265,
        ltp: 4.01,
        receivedAt: 1000,
        high: 4.02,
        low: 4.03,
        open: 4.04,
        close: 4.05,
      },
      {
        token: 265,
        ltp: 5.01,
        receivedAt: 1000,
        high: 5.02,
        low: 5.03,
        open: 5.04,
        close: 5.05,
        exchangeTime: 507_000,
      },
    ]);
  });

  it("keeps all 10 depth rows including zero quantity and orders above 32767", () => {
    const values: Record<string, number> = {};
    for (let row = 0; row < 10; row += 1) {
      values[`quantity${row}`] = row === 0 ? 0 : row + 100;
      values[`price${row}`] = row * 100 + 5;
      values[`orders${row}`] = row === 9 ? 40000 : row + 200;
    }
    const result = parseMessage(
      message([packet("normal184", 738561, values)]),
      1000,
    );
    expect(result.ticks[0]?.depth?.buy).toHaveLength(5);
    expect(result.ticks[0]?.depth?.sell).toHaveLength(5);
    expect(result.ticks[0]?.depth?.buy[0]).toEqual({
      quantity: 0,
      price: 0.05,
      orders: 200,
    });
    expect(result.ticks[0]?.depth?.sell[4]).toEqual({
      quantity: 109,
      price: 9.05,
      orders: 40000,
    });
  });

  it("parses heartbeat, empty, count zero, cut length, cut packet and fewer packets", () => {
    expect(parseMessage(Uint8Array.from([0x00]).buffer, 1)).toEqual({
      ticks: [],
      ignored: 0,
      bad: 0,
      heartbeat: true,
    });
    expect(parseMessage(new ArrayBuffer(0), 1)).toMatchObject({
      bad: 1,
      heartbeat: false,
    });
    expect(parseMessage(Uint8Array.from([0, 0]).buffer, 1)).toMatchObject({
      bad: 0,
      heartbeat: false,
    });
    const cutLength = new Uint8Array(5);
    new DataView(cutLength.buffer).setUint16(0, 1, false);
    new DataView(cutLength.buffer).setUint16(2, 100, false);
    expect(parseMessage(cutLength.buffer, 1).bad).toBe(1);
    const cutPacket = new Uint8Array(9);
    new DataView(cutPacket.buffer).setUint16(0, 1, false);
    new DataView(cutPacket.buffer).setUint16(2, 8, false);
    expect(parseMessage(cutPacket.buffer, 1).bad).toBe(1);
    expect(parseMessage(message([packet("ltp", 738561)], 2), 1).bad).toBe(1);
  });

  it("keeps ticks already read before a cut length or packet and stops", () => {
    const cutLength = new Uint8Array(14);
    const cutLengthView = new DataView(cutLength.buffer);
    cutLengthView.setUint16(0, 2, false);
    cutLengthView.setUint16(2, 8, false);
    new Uint8Array(cutLength.buffer, 4, 8).set(
      new Uint8Array(packet("ltp", 738561)),
    );
    cutLengthView.setUint16(12, 100, false);
    const lengthResult = parseMessage(cutLength.buffer, 1);
    expect(lengthResult.ticks).toHaveLength(1);
    expect(lengthResult.bad).toBe(1);
    const cutPacket = new Uint8Array(14);
    const cutPacketView = new DataView(cutPacket.buffer);
    cutPacketView.setUint16(0, 2, false);
    cutPacketView.setUint16(2, 8, false);
    new Uint8Array(cutPacket.buffer, 4, 8).set(
      new Uint8Array(packet("ltp", 738561)),
    );
    cutPacketView.setUint16(12, 8, false);
    const packetResult = parseMessage(cutPacket.buffer, 1);
    expect(packetResult.ticks).toHaveLength(1);
    expect(packetResult.bad).toBe(1);
  });

  it("unknown length in the middle skips and valid packets after continue", () => {
    const unknown = new ArrayBuffer(12);
    const buffer = message([
      unknown,
      packet("ltp", 738561),
      packet("ltp", 265),
    ]);
    const view = new DataView(buffer);
    view.setUint16(4, 12, false);
    const result = parseMessage(buffer, 1);
    expect(result.bad).toBe(1);
    expect(result.ticks.map((tick) => tick.token)).toEqual([738561, 265]);
  });

  it("unsupported segments are ignored and do not stop the rest", () => {
    const result = parseMessage(
      message([
        packet("ltp", 3),
        packet("ltp", 6),
        packet("ltp", 7),
        packet("ltp", 738561),
      ]),
      1,
    );
    expect(result.ignored).toBe(3);
    expect(result.bad).toBe(0);
    expect(result.ticks).toHaveLength(1);
  });

  it("checks real Kite segment tokens", () => {
    const result = parseMessage(
      message([
        packet("ltp", 256265),
        packet("ltp", 265),
        packet("ltp", 738561),
        packet("ltp", 128083204),
        packet("ltp", 11290882),
        packet("ltp", 213073413),
      ]),
      1,
    );
    expect(result.ticks.map((tick) => tick.token)).toEqual([
      256265, 265, 738561, 128083204, 11290882, 213073413,
    ]);
    expect(result.bad).toBe(0);
    expect(result.ignored).toBe(0);
  });

  it("wrong kind lengths are bad", () => {
    const result = parseMessage(
      message([packet("normal44", 256265), packet("index32", 738561)]),
      1,
    );
    expect(result.bad).toBe(2);
    expect(result.ticks).toHaveLength(0);
  });

  it("unsigned values and prices are exact", () => {
    const result = parseMessage(
      message([
        packet("normal184", 738561, {
          lastQuantity: 0xffffffff,
          averagePrice: 124250,
          volume: 0xffffffff,
          buyQuantity: 0xffffffff,
          sellQuantity: 0xffffffff,
          oi: 0xffffffff,
          ltp: 5,
          open: 124250,
        }),
        packet("index32", 256265, { ltp: 123456789 }),
      ]),
      1,
    );
    expect(result.ticks[0]).toMatchObject({
      lastQuantity: 4294967295,
      averagePrice: 1242.5,
      volume: 4294967295,
      buyQuantity: 4294967295,
      sellQuantity: 4294967295,
      oi: 4294967295,
      ltp: 0.05,
      open: 1242.5,
    });
    expect(result.ticks[1]?.ltp).toBe(1234567.89);
  });

  it("time zero is absent and absent fields are really absent", () => {
    const result = parseMessage(
      message([
        packet("normal184", 738561, {
          lastTradeTime: 0,
          exchangeTime: 0,
          oi: 0,
          volume: 0,
        }),
      ]),
      1,
    );
    const tick = result.ticks[0]!;
    expect("lastTradeTime" in tick).toBe(false);
    expect("exchangeTime" in tick).toBe(false);
    expect("oi" in tick).toBe(true);
    expect(tick.oi).toBe(0);
    expect(tick.volume).toBe(0);
    expect("depth" in tick).toBe(true);
    const ltpTick = parseMessage(message([packet("ltp", 738561)]), 1).ticks[0]!;
    expect("volume" in ltpTick).toBe(false);
    expect("oi" in ltpTick).toBe(false);
    expect("depth" in ltpTick).toBe(false);
  });

  it("one exact hex message has the expected result", () => {
    const result = parseMessage(hexMessage("00010008000B450100003039"), 1000);
    expect(result).toEqual({
      ticks: [{ token: 738561, ltp: 123.45, receivedAt: 1000 }],
      ignored: 0,
      bad: 0,
      heartbeat: false,
    });
  });

  it("2000 random arrays never throw", () => {
    for (let index = 0; index < 2000; index += 1) {
      const bytes = Uint8Array.from(
        { length: Math.floor(Math.random() * 220) },
        () => Math.floor(Math.random() * 256),
      );
      expect(() => parseMessage(bytes.buffer, 1)).not.toThrow();
    }
  });

  it("mergeTick keeps OI and depth, quote updates volume, inputs unchanged", () => {
    const previous: Tick = {
      token: 738561,
      ltp: 10,
      receivedAt: 1,
      oi: 99,
      depth: {
        buy: [{ quantity: 1, price: 10, orders: 2 }],
        sell: [{ quantity: 3, price: 11, orders: 4 }],
      },
    };
    const ltp: Tick = { token: 738561, ltp: 11, receivedAt: 2 };
    const quote: Tick = {
      token: 738561,
      ltp: 11,
      receivedAt: 3,
      volume: 123,
    };
    const merged = mergeTick(previous, ltp);
    expect(merged).toMatchObject({ oi: 99, depth: previous.depth, ltp: 11 });
    const quoted = mergeTick(merged, quote);
    expect(quoted.volume).toBe(123);
    expect(previous).toEqual({
      token: 738561,
      ltp: 10,
      receivedAt: 1,
      oi: 99,
      depth: {
        buy: [{ quantity: 1, price: 10, orders: 2 }],
        sell: [{ quantity: 3, price: 11, orders: 4 }],
      },
    });
    expect(ltp).toEqual({ token: 738561, ltp: 11, receivedAt: 2 });
    expect(mergeTick(previous, { token: 1, ltp: 2, receivedAt: 4 })).toEqual({
      token: 1,
      ltp: 2,
      receivedAt: 4,
    });
  });
});
import { readFileSync } from "node:fs";
