import { z } from "zod";

z.config({ jitless: true });

export const profileSchema = z.object({
  data: z.object({
    user_id: z.string(),
    user_name: z.string(),
    user_shortname: z.string(),
    email: z.string(),
    broker: z.string(),
    exchanges: z.array(z.string()),
    products: z.array(z.string()),
    order_types: z.array(z.string()),
  }),
});

export const positionsSchema = z.object({
  data: z.object({
    net: z.array(z.record(z.string(), z.unknown())),
    day: z.array(z.record(z.string(), z.unknown())),
  }),
});

export const quotesSchema = z.object({
  data: z.record(
    z.string(),
    z.object({
      instrument_token: z.union([z.string(), z.number()]).optional(),
      last_price: z.number(),
      change: z.number().optional(),
      timestamp: z.string().optional(),
      ohlc: z
        .object({
          open: z.number(),
          high: z.number(),
          low: z.number(),
          close: z.number(),
        })
        .optional(),
      depth: z
        .object({
          buy: z.array(z.record(z.string(), z.unknown())).optional(),
          sell: z.array(z.record(z.string(), z.unknown())).optional(),
        })
        .optional(),
      volume: z.number().optional(),
      oi: z.number().optional(),
    }),
  ),
});

export const historicalSchema = z.object({
  data: z.object({
    candles: z.array(
      z
        .array(z.union([z.string(), z.number()]))
        .refine((candle) => candle.length === 6 || candle.length === 7),
    ),
  }),
});
