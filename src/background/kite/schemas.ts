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

const positionSchema = z.object({
  tradingsymbol: z.string(),
  exchange: z.string(),
  product: z.string(),
  instrument_token: z.number(),
  quantity: z.number(),
  overnight_quantity: z.number(),
  multiplier: z.number(),
  average_price: z.number(),
  close_price: z.number(),
  last_price: z.number(),
  value: z.number(),
  pnl: z.number(),
  m2m: z.number(),
  unrealised: z.number(),
  realised: z.number(),
  buy_quantity: z.number(),
  buy_price: z.number(),
  buy_value: z.number(),
  buy_m2m: z.number(),
  sell_quantity: z.number(),
  sell_price: z.number(),
  sell_value: z.number(),
  sell_m2m: z.number(),
  day_buy_quantity: z.number(),
  day_buy_price: z.number(),
  day_buy_value: z.number(),
  day_sell_quantity: z.number(),
  day_sell_price: z.number(),
  day_sell_value: z.number(),
});

const depthItemSchema = z.object({
  price: z.number(),
  quantity: z.number(),
  orders: z.number(),
});

export const positionsSchema = z.object({
  data: z.object({
    net: z.array(positionSchema),
    day: z.array(positionSchema),
  }),
});

export const quotesSchema = z.object({
  data: z.record(
    z.string(),
    z.object({
      instrument_token: z.union([z.string(), z.number()]).optional(),
      last_price: z.number(),
      net_change: z.number().optional(),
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
          buy: z.array(depthItemSchema).optional(),
          sell: z.array(depthItemSchema).optional(),
        })
        .optional(),
      volume: z.number().optional(),
      oi: z.number().optional(),
      last_trade_time: z.string().optional(),
      last_quantity: z.number().optional(),
      average_price: z.number().optional(),
      buy_quantity: z.number().optional(),
      sell_quantity: z.number().optional(),
      oi_day_high: z.number().optional(),
      oi_day_low: z.number().optional(),
      lower_circuit_limit: z.number().optional(),
      upper_circuit_limit: z.number().optional(),
    }),
  ),
});

export const historicalSchema = z.object({
  data: z.object({
    candles: z.array(
      z.union([
        z.tuple([
          z.string(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
        ]),
        z.tuple([
          z.string(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
          z.number(),
        ]),
      ]),
    ),
  }),
});
