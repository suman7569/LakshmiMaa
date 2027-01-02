import type { DepthRow, Tick } from "../../shared/types/stream";

export type ParseResult = {
  ticks: Tick[];
  ignored: number;
  bad: number;
  heartbeat: boolean;
};

// The packet count is a two-byte big-endian Uint16. Confirm this with a real packet.
const PACKET_COUNT_BYTES = 2;
// The byte order is big-endian. Confirm this with a real packet.
const LITTLE_ENDIAN = false;
const LENGTH_BYTES = 2;
const SUPPORTED_NORMAL = new Set([1, 2, 4, 5]);
const INDEX_SEGMENT = 9;

export function parseMessage(
  buffer: ArrayBuffer,
  receivedAt: number,
): ParseResult {
  const result: ParseResult = {
    ticks: [],
    ignored: 0,
    bad: 0,
    heartbeat: false,
  };
  try {
    if (buffer.byteLength === 0) {
      result.bad = 1;
      return result;
    }
    if (buffer.byteLength === 1) {
      result.heartbeat = true;
      return result;
    }
    const view = new DataView(buffer);
    const count = view.getUint16(0, LITTLE_ENDIAN);
    let offset = PACKET_COUNT_BYTES;
    for (let packetIndex = 0; packetIndex < count; packetIndex += 1) {
      if (offset + LENGTH_BYTES > buffer.byteLength) {
        result.bad += 1;
        break;
      }
      const length = view.getUint16(offset, LITTLE_ENDIAN);
      offset += LENGTH_BYTES;
      if (offset + length > buffer.byteLength) {
        result.bad += 1;
        break;
      }
      const packet = parsePacket(
        buffer.slice(offset, offset + length),
        receivedAt,
      );
      offset += length;
      result.bad += packet.bad;
      result.ignored += packet.ignored;
      if (packet.tick) {
        result.ticks.push(packet.tick);
      }
    }
    return result;
  } catch {
    result.bad += 1;
    return result;
  }
}

export function mergeTick(previous: Tick | undefined, next: Tick): Tick {
  if (!previous || previous.token !== next.token) {
    return { ...next };
  }
  return { ...previous, ...next };
}

function parsePacket(
  buffer: ArrayBuffer,
  receivedAt: number,
): { tick?: Tick; ignored: number; bad: number } {
  if (
    buffer.byteLength !== 8 &&
    buffer.byteLength !== 28 &&
    buffer.byteLength !== 32 &&
    buffer.byteLength !== 44 &&
    buffer.byteLength !== 184
  ) {
    return { ignored: 0, bad: 1 };
  }
  const view = new DataView(buffer);
  const token = view.getUint32(0, LITTLE_ENDIAN);
  const segment = token & 0xff;
  if (!SUPPORTED_NORMAL.has(segment) && segment !== INDEX_SEGMENT) {
    return { ignored: 1, bad: 0 };
  }
  if (segment === INDEX_SEGMENT) {
    if (buffer.byteLength === 8) {
      return {
        tick: {
          token,
          ltp: view.getInt32(4, LITTLE_ENDIAN) / 100,
          receivedAt,
        },
        ignored: 0,
        bad: 0,
      };
    }
    if (buffer.byteLength !== 28 && buffer.byteLength !== 32) {
      return { ignored: 0, bad: 1 };
    }
    const tick: Tick = {
      token,
      ltp: view.getInt32(4, LITTLE_ENDIAN) / 100,
      receivedAt,
      high: view.getInt32(8, LITTLE_ENDIAN) / 100,
      low: view.getInt32(12, LITTLE_ENDIAN) / 100,
      open: view.getInt32(16, LITTLE_ENDIAN) / 100,
      close: view.getInt32(20, LITTLE_ENDIAN) / 100,
    };
    if (buffer.byteLength === 32) {
      const exchangeTime = view.getUint32(28, LITTLE_ENDIAN);
      if (exchangeTime !== 0) {
        tick.exchangeTime = exchangeTime * 1000;
      }
    }
    return { tick, ignored: 0, bad: 0 };
  }
  if (buffer.byteLength === 8) {
    return {
      tick: {
        token,
        ltp: view.getInt32(4, LITTLE_ENDIAN) / 100,
        receivedAt,
      },
      ignored: 0,
      bad: 0,
    };
  }
  if (buffer.byteLength !== 44 && buffer.byteLength !== 184) {
    return { ignored: 0, bad: 1 };
  }
  const tick: Tick = {
    token,
    ltp: view.getInt32(4, LITTLE_ENDIAN) / 100,
    receivedAt,
    lastQuantity: view.getUint32(8, LITTLE_ENDIAN),
    averagePrice: view.getInt32(12, LITTLE_ENDIAN) / 100,
    volume: view.getUint32(16, LITTLE_ENDIAN),
    buyQuantity: view.getUint32(20, LITTLE_ENDIAN),
    sellQuantity: view.getUint32(24, LITTLE_ENDIAN),
    open: view.getInt32(28, LITTLE_ENDIAN) / 100,
    high: view.getInt32(32, LITTLE_ENDIAN) / 100,
    low: view.getInt32(36, LITTLE_ENDIAN) / 100,
    close: view.getInt32(40, LITTLE_ENDIAN) / 100,
  };
  if (buffer.byteLength === 184) {
    const lastTradeTime = view.getUint32(44, LITTLE_ENDIAN);
    const oi = view.getUint32(48, LITTLE_ENDIAN);
    const exchangeTime = view.getUint32(60, LITTLE_ENDIAN);
    if (lastTradeTime !== 0) {
      tick.lastTradeTime = lastTradeTime * 1000;
    }
    tick.oi = oi;
    if (exchangeTime !== 0) {
      tick.exchangeTime = exchangeTime * 1000;
    }
    const buy: DepthRow[] = [];
    const sell: DepthRow[] = [];
    for (let row = 0; row < 10; row += 1) {
      const offset = 64 + row * 12;
      const depth: DepthRow = {
        quantity: view.getUint32(offset, LITTLE_ENDIAN),
        price: view.getInt32(offset + 4, LITTLE_ENDIAN) / 100,
        orders: view.getUint16(offset + 8, LITTLE_ENDIAN),
      };
      if (row < 5) {
        buy.push(depth);
      } else {
        sell.push(depth);
      }
    }
    tick.depth = { buy, sell };
  }
  return { tick, ignored: 0, bad: 0 };
}
