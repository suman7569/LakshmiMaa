import type { Interval } from "../../shared/types/candles";
import { isPageOpen } from "../pages/ports";

// A page keeps its latest charts safe from cleanup. Without a limit, a page
// that is open all day would keep everything and the storage would only grow.
const SERIES_PER_PAGE = 100;

const running = new Map<string, number>();
const byPage = new Map<string, Set<string>>();

/** Call when a request starts. Returns the function that ends it. */
export function startUse(series: string, pageId?: string): () => void {
  running.set(series, (running.get(series) ?? 0) + 1);
  if (pageId !== undefined) {
    const list = byPage.get(pageId) ?? new Set<string>();
    byPage.set(pageId, list);
    list.delete(series);
    list.add(series);
    const oldest = list.values().next().value;
    if (list.size > SERIES_PER_PAGE && oldest !== undefined) {
      list.delete(oldest);
    }
  }
  return () => {
    const count = (running.get(series) ?? 1) - 1;
    if (count > 0) {
      running.set(series, count);
    } else {
      running.delete(series);
    }
  };
}

export function isInUse(instrumentId: string, interval: Interval): boolean {
  const series = seriesOf(instrumentId, interval);
  if (running.has(series)) {
    return true;
  }
  for (const [pageId, list] of byPage) {
    if (!isPageOpen(pageId)) {
      byPage.delete(pageId);
    } else if (list.has(series)) {
      return true;
    }
  }
  return false;
}

export function seriesOf(instrumentId: string, interval: Interval): string {
  return `${instrumentId}|${interval}`;
}
