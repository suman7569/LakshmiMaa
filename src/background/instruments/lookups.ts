import { INDEX_NAMES } from "../../shared/config/indexNames";
import type {
  Exchange,
  Instrument,
  OptionChain,
} from "../../shared/types/instruments";
import { istToday } from "./dataDay";
import { ensureInstruments } from "./loader";
import { readMetaAndGroups, readMetaAndLookup } from "./store";

const ALL: Exchange[] = ["NSE", "NFO", "BSE", "BFO"];
const lookupCache = new Map<
  string,
  Awaited<ReturnType<typeof readMetaAndLookup>>["lookup"]
>();

export async function getUnderlyings(): Promise<Instrument[]> {
  await ensureInstruments(["NSE", "NFO", "BSE", "BFO"]);
  const result: Instrument[] = [];
  const seen = new Set<string>();
  for (const exchange of ["NFO", "BFO"] as const) {
    const metaLookup = await readMetaAndLookup(exchange);
    const groups = metaLookup.lookup?.groups ?? [];
    for (const group of groups) {
      if (group.expiry < istToday()) {
        continue;
      }
      const spotId = spotIdFor(exchange, group.name);
      const spot = await getById(spotId);
      if (spot && !seen.has(spot.id)) {
        seen.add(spot.id);
        result.push(spot);
      }
    }
  }
  return result;
}

export async function getExpiries(
  exchange: "NFO" | "BFO",
  name: string,
): Promise<string[]> {
  await ensureInstruments([exchange]);
  const metaLookup = await readMetaAndLookup(exchange);
  const today = istToday();
  return Array.from(
    new Set(
      (metaLookup.lookup?.groups ?? [])
        .filter((group) => group.name === name && group.expiry >= today)
        .map((group) => group.expiry),
    ),
  ).sort();
}

export async function getChain(
  exchange: "NFO" | "BFO",
  name: string,
  expiry: string,
): Promise<OptionChain | null> {
  await ensureInstruments([exchange, exchange === "NFO" ? "NSE" : "BSE"]);
  if (expiry < istToday()) {
    return null;
  }
  const spotId = spotIdFor(exchange, name);
  const spot = await getById(spotId);
  if (!spot) {
    return null;
  }
  const metaRows = await readMetaAndGroups(exchange, name, expiry);
  const rows = metaRows.rows ?? [];
  if (!rows.length) {
    return null;
  }
  const strikes = Array.from(
    new Set(
      rows
        .map((row) => row.strike)
        .filter((value): value is number => value !== null),
    ),
  ).sort((a, b) => a - b);
  return {
    spot,
    name,
    expiry,
    rows: strikes.map((strike) => ({
      strike,
      call:
        rows.find((row) => row.strike === strike && row.type === "CE") ?? null,
      put:
        rows.find((row) => row.strike === strike && row.type === "PE") ?? null,
    })),
  };
}

export async function getById(id: string): Promise<Instrument | null> {
  const exchange = id.split(":")[0] as Exchange;
  if (!["NSE", "NFO", "BSE", "BFO"].includes(exchange)) {
    return null;
  }
  await ensureInstruments([exchange]);
  const lookup = await lookupFor(exchange);
  const position = lookup?.idMap[id];
  return !lookup || position === undefined
    ? null
    : instrumentAt(lookup, position);
}

export async function getByToken(token: number): Promise<Instrument | null> {
  await ensureInstruments(ALL);
  for (const exchange of ALL) {
    const lookup = await lookupFor(exchange);
    const position = lookup?.tokenMap[String(token)];
    if (position !== undefined) {
      return instrumentAt(lookup!, position);
    }
  }
  return null;
}

export async function search(text: string, limit = 20): Promise<Instrument[]> {
  const normalized = text.trim().toLowerCase().replace(/\s+/gu, " ");
  if (!normalized) {
    return [];
  }
  await ensureInstruments(ALL);
  const today = istToday();
  const result: {
    instrument: Instrument;
    rank: number;
    exchange: number;
    expiry: string;
  }[] = [];
  for (const exchange of ALL) {
    const lookup = await lookupFor(exchange);
    if (!lookup) {
      continue;
    }
    for (let position = 0; position < lookup.count; position += 1) {
      const instrument = instrumentAt(lookup, position);
      if (instrument.expiry && instrument.expiry < today) {
        continue;
      }
      const symbol = instrument.symbol.toLowerCase();
      const name = instrument.name.toLowerCase();
      let rank: number;
      if (symbol === normalized) {
        rank = 0;
      } else if (symbol.startsWith(normalized)) {
        rank = 1;
      } else if (
        name.split(/\s+/u).some((word) => word.startsWith(normalized))
      ) {
        rank = 2;
      } else if (symbol.includes(normalized) || name.includes(normalized)) {
        rank = 3;
      } else {
        continue;
      }
      result.push({
        instrument,
        rank,
        exchange: ALL.indexOf(exchange),
        expiry: instrument.expiry ?? "",
      });
    }
  }
  result.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.exchange - b.exchange ||
      (a.expiry || "9999").localeCompare(b.expiry || "9999") ||
      a.instrument.symbol.localeCompare(b.instrument.symbol),
  );
  return result
    .slice(0, Math.min(50, Math.max(0, limit)))
    .map((entry) => entry.instrument);
}

async function lookupFor(exchange: Exchange) {
  const metaLookup = await readMetaAndLookup(exchange);
  const version = metaLookup.meta?.version;
  if (!version || !metaLookup.lookup) {
    return undefined;
  }
  const key = `${exchange}:${version}`;
  const cached = lookupCache.get(key);
  if (cached) {
    return cached;
  }
  lookupCache.set(key, metaLookup.lookup);
  return metaLookup.lookup;
}

function instrumentAt(
  lookup: NonNullable<Awaited<ReturnType<typeof readMetaAndLookup>>["lookup"]>,
  position: number,
): Instrument {
  const symbolStart = lookup.symbolPositions[position * 2] ?? 0;
  const symbolEnd = lookup.symbolPositions[position * 2 + 1] ?? symbolStart;
  const nameStart = lookup.namePositions[position * 2] ?? 0;
  const nameEnd = lookup.namePositions[position * 2 + 1] ?? nameStart;
  const symbol = lookup.symbols.slice(symbolStart, symbolEnd);
  const exchange = lookup.exchanges.split("\u001f")[position] as Exchange;
  return {
    id: `${exchange}:${symbol}`,
    token: lookup.tokens[position] ?? 0,
    exchange,
    symbol,
    name: lookup.names.slice(nameStart, nameEnd),
    segment: lookup.segments.split("\u001f")[position] ?? "",
    type: lookup.types.split("\u001f")[position] as Instrument["type"],
    expiry: lookup.expiries.split("\u001f")[position] || null,
    strike: Number.isNaN(lookup.strikes[position])
      ? null
      : (lookup.strikes[position] ?? null),
    lotSize: lookup.lotSizes[position] ?? 0,
    tickSize: lookup.tickSizes[position] ?? 0,
  };
}

function spotIdFor(exchange: "NFO" | "BFO", name: string): string {
  return INDEX_NAMES[name] ?? `${exchange === "NFO" ? "NSE" : "BSE"}:${name}`;
}
