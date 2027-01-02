import type { AppError } from "../messages";

export type Interval =
  | "minute"
  | "3minute"
  | "5minute"
  | "10minute"
  | "15minute"
  | "30minute"
  | "60minute"
  | "day";

export type Candle = {
  /** Start of the candle, UTC milliseconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi: number | null;
};

export type CandleRequest = {
  /** EXCHANGE:SYMBOL */
  instrumentId: string;
  interval: Interval;
  /** Included, UTC milliseconds. */
  from: number;
  /** Not included, UTC milliseconds. */
  to: number;
};

export type TimeRange = { from: number; to: number };

export type CandleResult = {
  /** Oldest first, no duplicates. */
  candles: Candle[];
  complete: boolean;
  source: "cache" | "network" | "mixed";
  missing: TimeRange[];
  error?: AppError;
};
