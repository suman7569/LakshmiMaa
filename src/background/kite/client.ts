import { z } from "zod";
import { endSessionIfToken, getApiSession } from "../auth";
import { KiteApiError } from "./errors";
import { LIMITS } from "./limits";
import { RequestQueue } from "./queue";
import {
  historicalSchema,
  positionsSchema,
  profileSchema,
  quotesSchema,
} from "./schemas";
import { apiRequest } from "./transport";

z.config({ jitless: true });

export type Options = { signal?: AbortSignal };
export type HistoricalRequest = {
  instrumentToken: string;
  interval:
    | "minute"
    | "3minute"
    | "5minute"
    | "10minute"
    | "15minute"
    | "30minute"
    | "60minute"
    | "day";
  from: string;
  to: string;
  continuous?: boolean;
  oi?: boolean;
};
export type KiteProfile = {
  userId: string;
  userName: string;
  userShortname: string;
  email: string;
  broker: string;
  exchanges: string[];
  products: string[];
  orderTypes: string[];
};
export type KitePosition = {
  tradingSymbol: string;
  exchange: string;
  product: string;
  instrumentToken: number;
  quantity: number;
  overnightQuantity: number;
  multiplier: number;
  averagePrice: number;
  closePrice: number;
  lastPrice: number;
  value: number;
  pnl: number;
  m2m: number;
  unrealised: number;
  realised: number;
  buyQuantity: number;
  buyPrice: number;
  buyValue: number;
  buyM2m: number;
  sellQuantity: number;
  sellPrice: number;
  sellValue: number;
  sellM2m: number;
  dayBuyQuantity: number;
  dayBuyPrice: number;
  dayBuyValue: number;
  daySellQuantity: number;
  daySellPrice: number;
  daySellValue: number;
};
export type KitePositions = { net: KitePosition[]; day: KitePosition[] };
export type KiteQuote = {
  instrumentToken?: string | number;
  lastPrice: number;
  netChange?: number;
  timestamp?: string;
  ohlc?: { open: number; high: number; low: number; close: number };
  depth?: {
    buy?: { price: number; quantity: number; orders: number }[];
    sell?: { price: number; quantity: number; orders: number }[];
  };
  volume?: number;
  // Confirm OI with a real account.
  oi?: number;
  lastTradeTime?: string;
  lastQuantity?: number;
  averagePrice?: number;
  buyQuantity?: number;
  sellQuantity?: number;
  oiDayHigh?: number;
  oiDayLow?: number;
  lowerCircuitLimit?: number;
  upperCircuitLimit?: number;
};
export type KiteCandle = {
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi?: number;
};

const generalQueue = new RequestQueue(
  LIMITS.general.interval,
  LIMITS.general.safety,
);
const quoteQueue = new RequestQueue(LIMITS.quote.interval, LIMITS.quote.safety);
const historicalQueue = new RequestQueue(
  LIMITS.historical.interval,
  LIMITS.historical.safety,
);
const shared = new Map<
  string,
  {
    promise: Promise<unknown>;
    controller: AbortController;
    callers: number;
    cancelled: number;
  }
>();
const expiredTokens = new Set<string>();

export async function getProfile(o?: Options): Promise<KiteProfile> {
  return requestJson(
    "profile",
    "/user/profile",
    generalQueue,
    profileSchema,
    o?.signal,
    (parsed) => ({
      userId: parsed.data.user_id,
      userName: parsed.data.user_name,
      userShortname: parsed.data.user_shortname,
      email: parsed.data.email,
      broker: parsed.data.broker,
      exchanges: parsed.data.exchanges,
      products: parsed.data.products,
      orderTypes: parsed.data.order_types,
    }),
  );
}

export async function getPositions(o?: Options): Promise<KitePositions> {
  return requestJson(
    "positions",
    "/portfolio/positions",
    generalQueue,
    positionsSchema,
    o?.signal,
    (parsed) => ({
      net: parsed.data.net.map(toPosition),
      day: parsed.data.day.map(toPosition),
    }),
  );
}

export async function getQuotes(
  instruments: string[],
  o?: Options,
): Promise<Record<string, KiteQuote>> {
  if (instruments.length === 0) {
    return {};
  }
  const unique = Array.from(new Set(instruments));
  const session = await getApiSession("quotes");
  if (!session) {
    throw new KiteApiError("notLoggedIn", "quotes", false);
  }
  const key = `quotes:${session.accessToken}:${unique.join(",")}`;
  return sharedCall(
    key,
    o?.signal,
    async (signal) => {
      const result: Record<string, KiteQuote> = {};
      for (const batch of split(unique, 500)) {
        Object.assign(result, await fetchQuoteBatch(batch, signal));
      }

      return result;
    },
    "quotes",
  ) as Promise<Record<string, KiteQuote>>;
}

export async function getHistorical(
  request: HistoricalRequest,
  o?: Options,
): Promise<KiteCandle[]> {
  const params = [
    `from=${encodeURIComponent(request.from)}`,
    `to=${encodeURIComponent(request.to)}`,
  ];
  if (request.continuous) {
    params.push("continuous=1");
  }
  if (request.oi) {
    params.push("oi=1");
  }
  const path =
    `/instruments/historical/${encodeURIComponent(request.instrumentToken)}/` +
    `${encodeURIComponent(request.interval)}?${params.join("&")}`;
  return requestJson(
    "historical",
    path,
    historicalQueue,
    historicalSchema,
    o?.signal,
    (parsed) =>
      parsed.data.candles.map((candle) => {
        const [timestamp, open, high, low, close, volume, oi] = candle;
        const value: KiteCandle = {
          timestamp: String(timestamp),
          open: Number(open),
          high: Number(high),
          low: Number(low),
          close: Number(close),
          volume: Number(volume),
        };
        if (oi !== undefined) {
          value.oi = Number(oi);
        }
        return value;
      }),
  );
}

export async function getInstrumentsCsv(
  exchange: "NSE" | "NFO" | "BSE" | "BFO",
  o?: Options,
): Promise<string> {
  const session = await getApiSession("instruments");
  if (!session) {
    throw new KiteApiError("notLoggedIn", "instruments", false);
  }
  const key = `instruments:${session.accessToken}:${exchange}`;
  return sharedCall(
    key,
    o?.signal,
    async (signal) =>
      executeRequest(
        "instruments",
        `/instruments/${encodeURIComponent(exchange)}`,
        generalQueue,
        signal,
        60_000,
        key,
        (text) => {
          const header = text.split(/\r?\n/u)[0]?.toLowerCase() ?? "";
          if (
            !header.includes("instrument_token") ||
            !header.includes("tradingsymbol")
          ) {
            throw new KiteApiError("badResponse", "instruments", false);
          }
          return text;
        },
        25_000,
      ),
    "instruments",
  ) as Promise<string>;
}

async function requestJson<T, R>(
  endpoint: string,
  path: string,
  queue: RequestQueue,
  schema: z.ZodType<T>,
  signal: AbortSignal | undefined,
  transform: (parsed: T) => R,
): Promise<R> {
  const session = await getApiSession(endpoint);
  if (!session) {
    throw new KiteApiError("notLoggedIn", endpoint, false);
  }
  const key = `${endpoint}:${session.accessToken}:${path}`;
  return sharedCall(
    key,
    signal,
    async (sharedSignal) =>
      executeRequest(
        endpoint,
        path,
        queue,
        sharedSignal,
        15_000,
        key,
        (text) => {
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            throw new KiteApiError("badResponse", endpoint, false);
          }
          const parsed = schema.safeParse(json);
          if (!parsed.success) {
            throw new KiteApiError("badResponse", endpoint, false);
          }
          return transform(parsed.data);
        },
      ),
    endpoint,
  ) as Promise<R>;
}

async function fetchQuoteBatch(
  instruments: string[],
  signal: AbortSignal,
): Promise<Record<string, KiteQuote>> {
  const session = await getApiSession("quotes");
  if (!session) {
    throw new KiteApiError("notLoggedIn", "quotes", false);
  }
  const params = instruments
    .map((instrument) => `i=${encodeURIComponent(instrument)}`)
    .join("&");
  const path = `/quote?${params}`;
  const key = `quote-batch:${session.accessToken}:${instruments.join(",")}`;
  return sharedCall(
    key,
    signal,
    async (sharedSignal) =>
      executeRequest(
        "quotes",
        path,
        quoteQueue,
        sharedSignal,
        15_000,
        key,
        (text) => {
          let json: unknown;
          try {
            json = JSON.parse(text);
          } catch {
            throw new KiteApiError("badResponse", "quotes", false);
          }
          const parsed = quotesSchema.safeParse(json);
          if (!parsed.success) {
            throw new KiteApiError("badResponse", "quotes", false);
          }
          return Object.fromEntries(
            Object.entries(parsed.data.data).map(([instrument, quote]) => [
              instrument,
              {
                ...(quote.instrument_token !== undefined
                  ? { instrumentToken: quote.instrument_token }
                  : {}),
                lastPrice: quote.last_price,
                ...(quote.net_change !== undefined
                  ? { netChange: quote.net_change }
                  : {}),
                ...(quote.timestamp !== undefined
                  ? { timestamp: quote.timestamp }
                  : {}),
                ...(quote.ohlc
                  ? {
                      ohlc: {
                        open: quote.ohlc.open,
                        high: quote.ohlc.high,
                        low: quote.ohlc.low,
                        close: quote.ohlc.close,
                      },
                    }
                  : {}),
                ...(quote.depth
                  ? {
                      depth: {
                        ...(quote.depth.buy ? { buy: quote.depth.buy } : {}),
                        ...(quote.depth.sell ? { sell: quote.depth.sell } : {}),
                      },
                    }
                  : {}),
                ...(quote.volume !== undefined ? { volume: quote.volume } : {}),
                ...(quote.oi !== undefined ? { oi: quote.oi } : {}),
                ...(quote.last_trade_time !== undefined
                  ? { lastTradeTime: quote.last_trade_time }
                  : {}),
                ...(quote.last_quantity !== undefined
                  ? { lastQuantity: quote.last_quantity }
                  : {}),
                ...(quote.average_price !== undefined
                  ? { averagePrice: quote.average_price }
                  : {}),
                ...(quote.buy_quantity !== undefined
                  ? { buyQuantity: quote.buy_quantity }
                  : {}),
                ...(quote.sell_quantity !== undefined
                  ? { sellQuantity: quote.sell_quantity }
                  : {}),
                ...(quote.oi_day_high !== undefined
                  ? { oiDayHigh: quote.oi_day_high }
                  : {}),
                ...(quote.oi_day_low !== undefined
                  ? { oiDayLow: quote.oi_day_low }
                  : {}),
                ...(quote.lower_circuit_limit !== undefined
                  ? { lowerCircuitLimit: quote.lower_circuit_limit }
                  : {}),
                ...(quote.upper_circuit_limit !== undefined
                  ? { upperCircuitLimit: quote.upper_circuit_limit }
                  : {}),
              },
            ]),
          );
        },
      ),
    "quotes",
  ) as Promise<Record<string, KiteQuote>>;
}

async function executeRequest<T>(
  endpoint: string,
  path: string,
  queue: RequestQueue,
  signal: AbortSignal,
  timeout: number,
  currentKey: string,
  transform: (text: string) => T,
  headerTimeout?: number,
): Promise<T> {
  const session = await getApiSession(endpoint);
  if (!session) {
    throw new KiteApiError("notLoggedIn", endpoint, false);
  }
  const blocks = await readPermissionBlocks(session.createdAt);
  if (blocks.has(endpoint)) {
    throw new KiteApiError("permissionMissing", endpoint, false);
  }
  let tries = 0;
  let retryDelay = 1_000;
  while (tries < 3) {
    tries += 1;
    try {
      const result = await queue.execute(
        signal,
        async () => {
          const response = await apiRequest(
            path,
            session.apiKey,
            session.accessToken,
            endpoint,
            timeout,
            signal,
            headerTimeout,
          );
          if (response.status === 429) {
            const retryAfter = parseRetryAfter(
              response.headers.get("Retry-After"),
            );
            if (retryAfter && retryAfter > 20_000) {
              queue.pauseUntil(Date.now() + retryAfter);
              throw new KiteApiError("rateLimited", endpoint, false, 429);
            }
            const delay = retryAfter ?? retryDelay + Math.random() * 150;
            queue.pauseUntil(Date.now() + delay);
            throw new KiteApiError("rateLimited", endpoint, true, 429);
          }
          if ([502, 503, 504].includes(response.status)) {
            throw new KiteApiError("kiteDown", endpoint, true, response.status);
          }
          if (!response.ok) {
            const json = parseJson(response.text);
            const errorType =
              json && typeof json === "object" && "error_type" in json
                ? json.error_type
                : undefined;
            if (errorType === "TokenException") {
              await endSessionIfToken(session.accessToken);
              expireSession(session.accessToken, currentKey);
              throw new KiteApiError(
                "tokenExpired",
                endpoint,
                false,
                response.status,
              );
            }
            // Confirm the real PermissionException name with a real account.
            if (errorType === "PermissionException") {
              await addPermissionBlock(endpoint, session.createdAt);
              throw new KiteApiError(
                "permissionMissing",
                endpoint,
                false,
                response.status,
              );
            }
            if (response.status >= 400 && response.status < 500) {
              throw new KiteApiError(
                "badRequest",
                endpoint,
                false,
                response.status,
              );
            }
            if (response.status === 500) {
              throw new KiteApiError("unknown", endpoint, false, 500);
            }
            throw new KiteApiError("unknown", endpoint, false, response.status);
          }
          return transform(response.text);
        },
        endpoint,
      );
      return result;
    } catch (error) {
      if (!(error instanceof KiteApiError) || !error.retryable || tries >= 3) {
        throw error;
      }
      const wait =
        error.code === "rateLimited" && error.status === 429
          ? 0
          : retryDelay + Math.random() * 150;
      await sleep(wait, signal, endpoint);
      retryDelay *= 2;
    }
  }
  throw new KiteApiError("unknown", endpoint, false);
}

function split(values: string[], size: number): string[][] {
  const result: string[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return seconds * 1_000;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function sharedCall<T>(
  key: string,
  signal: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
  endpoint = "shared",
): Promise<T> {
  if (signal?.aborted) {
    throw new KiteApiError("cancelled", endpoint, false);
  }
  let entry = shared.get(key);
  if (!entry) {
    const controller = new AbortController();
    const token = key.split(":")[1] ?? "";
    const promise = fn(controller.signal).catch((error: unknown) => {
      if (
        expiredTokens.has(token) &&
        error instanceof KiteApiError &&
        error.code === "cancelled"
      ) {
        throw new KiteApiError("tokenExpired", endpoint, false);
      }
      throw error;
    });
    entry = {
      promise,
      controller,
      callers: 0,
      cancelled: 0,
    };
    shared.set(key, entry);
    const remove = () => {
      if (shared.get(key) === entry) {
        shared.delete(key);
      }
    };
    void promise.then(remove, remove);
  }
  entry.callers += 1;
  if (!signal) {
    return (entry.promise as Promise<T>).finally(() => {
      entry!.callers -= 1;
    });
  }
  const cancel = () => {
    entry!.cancelled += 1;
    if (entry!.cancelled === entry!.callers) {
      entry!.controller.abort();
      if (shared.get(key) === entry) {
        shared.delete(key);
      }
    }
  };
  let rejectRace: (reason: unknown) => void = () => undefined;
  const raceAbort = () =>
    rejectRace(new KiteApiError("cancelled", endpoint, false));
  signal.addEventListener("abort", cancel, { once: true });
  const result = Promise.race([
    entry.promise as Promise<T>,
    new Promise<never>((_resolve, reject) => {
      rejectRace = reject;
      signal.addEventListener("abort", raceAbort, { once: true });
    }),
  ]);
  return result.finally(() => {
    signal.removeEventListener("abort", cancel);
    signal.removeEventListener("abort", raceAbort);
    if (!signal.aborted) {
      entry!.callers -= 1;
    }
  });
}

function expireSession(token: string, currentKey: string): void {
  expiredTokens.add(token);
  for (const [key, entry] of shared.entries()) {
    if (key.includes(`:${token}:`) && key !== currentKey) {
      entry.controller.abort();
    }
  }
}

type PositionData = z.infer<typeof positionsSchema>["data"]["net"][number];

function toPosition(position: PositionData): KitePosition {
  return {
    tradingSymbol: position.tradingsymbol,
    exchange: position.exchange,
    product: position.product,
    instrumentToken: position.instrument_token,
    quantity: position.quantity,
    overnightQuantity: position.overnight_quantity,
    multiplier: position.multiplier,
    averagePrice: position.average_price,
    closePrice: position.close_price,
    lastPrice: position.last_price,
    value: position.value,
    pnl: position.pnl,
    m2m: position.m2m,
    unrealised: position.unrealised,
    realised: position.realised,
    buyQuantity: position.buy_quantity,
    buyPrice: position.buy_price,
    buyValue: position.buy_value,
    buyM2m: position.buy_m2m,
    sellQuantity: position.sell_quantity,
    sellPrice: position.sell_price,
    sellValue: position.sell_value,
    sellM2m: position.sell_m2m,
    dayBuyQuantity: position.day_buy_quantity,
    dayBuyPrice: position.day_buy_price,
    dayBuyValue: position.day_buy_value,
    daySellQuantity: position.day_sell_quantity,
    daySellPrice: position.day_sell_price,
    daySellValue: position.day_sell_value,
  };
}

async function readPermissionBlocks(createdAt: number): Promise<Set<string>> {
  const stored = await chrome.storage.session.get("kitePermissionBlocks");
  const result = z
    .object({
      kitePermissionBlocks: z
        .object({
          createdAt: z.number(),
          endpoints: z.array(z.string()),
        })
        .optional(),
    })
    .safeParse(stored);
  if (
    !result.success ||
    !result.data.kitePermissionBlocks ||
    result.data.kitePermissionBlocks.createdAt !== createdAt
  ) {
    return new Set();
  }
  return new Set(result.data.kitePermissionBlocks.endpoints);
}

async function addPermissionBlock(
  endpoint: string,
  createdAt: number,
): Promise<void> {
  const blocks = await readPermissionBlocks(createdAt);
  blocks.add(endpoint);
  await chrome.storage.session.set({
    kitePermissionBlocks: {
      createdAt,
      endpoints: Array.from(blocks),
    },
  });
}

function sleep(
  ms: number,
  signal?: AbortSignal,
  endpoint = "retry",
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(new KiteApiError("cancelled", endpoint, false));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}
