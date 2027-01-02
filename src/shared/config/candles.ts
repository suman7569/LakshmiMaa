import type { Interval } from "../types/candles";

// Most calendar days Kite returns in one request. The main Kite docs do not
// list these numbers. They come from answers on the Kite forum, for example
// https://kite.trade/forum/discussion/3105 (checked 2 January 2027).
// Confirm them with a real account before you change anything else.
export const MAX_DAYS_PER_REQUEST: Record<Interval, number> = {
  minute: 60,
  "3minute": 100,
  "5minute": 100,
  "10minute": 100,
  "15minute": 200,
  "30minute": 200,
  "60minute": 400,
  day: 2_000,
};

export const CANDLE_STORAGE_LIMIT_BYTES = 250 * 1024 * 1024;
