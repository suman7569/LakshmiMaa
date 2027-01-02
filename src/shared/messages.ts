import { z } from "zod";
import type { Mode, StreamStatus, Tick } from "./types/stream";

z.config({ jitless: true });

export type AppError = {
  code: string;
  message: string;
  retryable: boolean;
};

export type TickChange = { token: number } & {
  [K in keyof Omit<Tick, "token">]?: Tick[K] | null;
};

export type PageMessage =
  | { kind: "hello"; protocol: 1; pageId: string }
  | { kind: "request"; id: string; name: string; payload: unknown }
  | { kind: "cancel"; id: string }
  | { kind: "subscribe"; items: { token: number; mode: Mode }[] }
  | { kind: "visibility"; visible: boolean };

export type WorkerMessage =
  | { kind: "ready"; protocol: 1 }
  | { kind: "reply"; id: string; ok: true; data: unknown }
  | { kind: "reply"; id: string; ok: false; error: AppError }
  | { kind: "ticks"; full: boolean; items: TickChange[] }
  | { kind: "streamStatus"; status: StreamStatus }
  | { kind: "subscribeError"; error: AppError };

const idSchema = z.string().min(1).max(100);
const modeSchema = z.enum(["ltp", "quote", "full"]);
const appErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  retryable: z.boolean(),
});
const tickChangeSchema = z.object({
  token: z.number(),
  ltp: z.number().nullable().optional(),
  receivedAt: z.number().nullable().optional(),
  lastQuantity: z.number().nullable().optional(),
  averagePrice: z.number().nullable().optional(),
  volume: z.number().nullable().optional(),
  buyQuantity: z.number().nullable().optional(),
  sellQuantity: z.number().nullable().optional(),
  open: z.number().nullable().optional(),
  high: z.number().nullable().optional(),
  low: z.number().nullable().optional(),
  close: z.number().nullable().optional(),
  oi: z.number().nullable().optional(),
  lastTradeTime: z.number().nullable().optional(),
  exchangeTime: z.number().nullable().optional(),
  depth: z
    .object({
      buy: z.array(
        z.object({
          quantity: z.number(),
          price: z.number(),
          orders: z.number(),
        }),
      ),
      sell: z.array(
        z.object({
          quantity: z.number(),
          price: z.number(),
          orders: z.number(),
        }),
      ),
    })
    .nullable()
    .optional(),
});

export const pageMessageSchema = z.union([
  z.object({
    kind: z.literal("hello"),
    protocol: z.literal(1),
    pageId: idSchema,
  }),
  z.object({
    kind: z.literal("request"),
    id: idSchema,
    name: z.string(),
    payload: z.unknown(),
  }),
  z.object({ kind: z.literal("cancel"), id: idSchema }),
  z.object({
    kind: z.literal("subscribe"),
    items: z.array(
      z.object({
        token: z.number().int().positive(),
        mode: modeSchema,
      }),
    ),
  }),
  z.object({ kind: z.literal("visibility"), visible: z.boolean() }),
]);

export const workerMessageSchema = z.union([
  z.object({ kind: z.literal("ready"), protocol: z.literal(1) }),
  z.object({
    kind: z.literal("reply"),
    id: idSchema,
    ok: z.literal(true),
    data: z.unknown(),
  }),
  z.object({
    kind: z.literal("reply"),
    id: idSchema,
    ok: z.literal(false),
    error: appErrorSchema,
  }),
  z.object({
    kind: z.literal("ticks"),
    full: z.boolean(),
    items: z.array(tickChangeSchema),
  }),
  z.object({
    kind: z.literal("streamStatus"),
    status: z.enum([
      "idle",
      "connecting",
      "live",
      "reconnecting",
      "loginNeeded",
      "error",
    ]),
  }),
  z.object({
    kind: z.literal("subscribeError"),
    error: appErrorSchema,
  }),
]);

export type PingOutput = { version: string };
export type CandleStorageOutput = { bytes: number; instruments: number };
export type RequestDefinition<I, O> = {
  input: z.ZodType<I>;
  output: O;
  safeToRepeat: boolean;
};

// Never add a request that returns the API secret or the access token.
export const requestDefinitions = {
  ping: {
    input: z.null(),
    output: null as unknown as PingOutput,
    safeToRepeat: true,
  },
  getCandleStorageInfo: {
    input: z.null(),
    output: null as unknown as CandleStorageOutput,
    safeToRepeat: true,
  },
  clearCandles: {
    input: z.null(),
    output: null,
    safeToRepeat: true,
  },
} satisfies Record<string, RequestDefinition<unknown, unknown>>;

export type RequestName = keyof typeof requestDefinitions & string;
export type RequestInput<N extends RequestName> = z.infer<
  (typeof requestDefinitions)[N]["input"]
>;
export type RequestOutput<N extends RequestName> =
  (typeof requestDefinitions)[N]["output"];
