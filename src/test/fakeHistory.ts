import type { HistoricalRequest, KiteCandle } from "../background/kite/client";

const IST = 5.5 * 60 * 60 * 1000;
const MINUTE = 60_000;
const STEP: Record<string, number> = {
  minute: 1,
  "3minute": 3,
  "5minute": 5,
  "10minute": 10,
  "15minute": 15,
  "30minute": 30,
  "60minute": 60,
};

/** Moment of an IST time, for example ist("2026-12-31 09:15"). */
export function ist(text: string): number {
  const [day, time = "00:00"] = text.split(" ");
  return Date.parse(`${day}T${time}:00Z`) - IST;
}

/** Answers like Kite: IST times, `to` included, trading days only. */
export function createFakeHistory() {
  const history = {
    requests: [] as HistoricalRequest[],
    holidays: new Set<string>(),
    openWeekends: new Set<string>(),
    /** Opening price. A test changes it to copy a split. */
    price: (() => 100) as (day: string) => number,
    /** Last chance to change, delay or fail an answer. */
    answer: (async (rows) => rows) as (
      rows: KiteCandle[],
      request: HistoricalRequest,
      signal?: AbortSignal,
    ) => Promise<KiteCandle[]>,
    reset() {
      history.requests = [];
    },
    async getHistorical(
      request: HistoricalRequest,
      options?: { signal?: AbortSignal },
    ): Promise<KiteCandle[]> {
      history.requests.push(request);
      const from = ist(request.from.slice(0, 16));
      const to = Math.min(
        Date.parse(`${request.to.replace(" ", "T")}Z`) - IST,
        Date.now(),
      );
      const rows: KiteCandle[] = [];
      for (let day = ist(request.from.slice(0, 10)); day <= to;) {
        const name = new Date(day + IST).toISOString().slice(0, 10);
        if (history.isOpen(name)) {
          for (const time of starts(day, request.interval)) {
            if (time >= from && time <= to) {
              rows.push(history.row(time, request.oi === true));
            }
          }
        }
        day += 24 * 60 * MINUTE;
      }
      return history.answer(rows, request, options?.signal);
    },
    isOpen(day: string): boolean {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      return (
        history.openWeekends.has(day) ||
        (weekday !== 0 && weekday !== 6 && !history.holidays.has(day))
      );
    },
    row(time: number, oi = false): KiteCandle {
      const text = new Date(time + IST).toISOString().slice(0, 19);
      const price = history.price(text.slice(0, 10));
      return {
        timestamp: `${text}+0530`,
        open: price,
        high: price + 2,
        low: price - 2,
        close: price + 1,
        volume: 10,
        ...(oi ? { oi: 500 } : {}),
      };
    },
  };
  return history;
}

function starts(day: number, interval: string): number[] {
  const step = STEP[interval];
  if (!step) {
    return [day];
  }
  const times: number[] = [];
  for (let minute = 9 * 60 + 15; minute < 15 * 60 + 30; minute += step) {
    times.push(day + minute * MINUTE);
  }
  return times;
}
