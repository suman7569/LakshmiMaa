import { INDEX_NAMES } from "../../shared/config/indexNames";
import type {
  Exchange,
  Instrument,
  OptionChain,
} from "../../shared/types/instruments";
import { istToday } from "./dataDay";
import { ensureInstruments } from "./loader";
import {
  readMetaAndGroups,
  readMetaAndLookupCached,
  type Lookup,
} from "./store";

const ALL: Exchange[] = ["NSE", "NFO", "BSE", "BFO"];
const EXCHANGE_ORDER: Exchange[] = ["NSE", "BSE", "NFO", "BFO"];
const lookupCache = new Map<Exchange, { version: string; lookup: Lookup }>();
const mapCache = new Map<
  string,
  { idMap: Map<string, number>; tokenMap: Map<number, number> }
>();

export async function getUnderlyings(): Promise<Instrument[]> {
  await ensureInstruments(ALL);
  const nfo = await lookupFor("NFO");
  const bfo = await lookupFor("BFO");
  const nse = await lookupFor("NSE");
  const bse = await lookupFor("BSE");
  const optionLookups = { NFO: nfo, BFO: bfo };
  const spotLookups = { NSE: nse, BSE: bse };
  const result: Instrument[] = [];
  const seen = new Set<string>();
  const checkedNames = new Set<string>();
  const today = istToday();
  for (const exchange of ["NFO", "BFO"] as const) {
    const groups = optionLookups[exchange]?.groups ?? [];
    for (const group of groups) {
      if (
        !group.hasOptions ||
        group.expiry < today ||
        checkedNames.has(`${exchange}:${group.name}`)
      ) {
        continue;
      }
      checkedNames.add(`${exchange}:${group.name}`);
      const spotExchange = exchange === "NFO" ? "NSE" : "BSE";
      const spotLookup = spotLookups[spotExchange];
      const spotId = spotIdFor(exchange, group.name);
      const position = spotLookup
        ? mapsFor(spotLookup).idMap.get(spotId)
        : undefined;
      const spot =
        spotLookup && position !== undefined
          ? instrumentAt(spotLookup, position)
          : null;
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
  const lookup = await lookupFor(exchange);
  const today = istToday();
  return Array.from(
    new Set(
      (lookup?.groups ?? [])
        .filter(
          (group) =>
            group.hasOptions && group.name === name && group.expiry >= today,
        )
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
  const lookup = await lookupFor(exchange);
  const group = lookup?.groups.find(
    (entry) => entry.name === name && entry.expiry === expiry,
  );
  if (!group?.hasOptions) {
    return null;
  }
  const spotExchange = exchange === "NFO" ? "NSE" : "BSE";
  const spotLookup = await lookupFor(spotExchange);
  const spotId = spotIdFor(exchange, name);
  const spotPosition = spotLookup
    ? mapsFor(spotLookup).idMap.get(spotId)
    : undefined;
  const spot =
    spotLookup && spotPosition !== undefined
      ? instrumentAt(spotLookup, spotPosition)
      : null;
  if (!spot) {
    return null;
  }
  const metaRows = await readMetaAndGroups(exchange, name, expiry);
  const rows = metaRows.rows ?? [];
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
  if (!ALL.includes(exchange)) {
    return null;
  }
  await ensureInstruments([exchange]);
  const lookup = await lookupFor(exchange);
  const position = lookup ? mapsFor(lookup).idMap.get(id) : undefined;
  return lookup && position !== undefined
    ? instrumentAt(lookup, position)
    : null;
}

export async function getByToken(token: number): Promise<Instrument | null> {
  await ensureInstruments(ALL);
  for (const exchange of ALL) {
    const lookup = await lookupFor(exchange);
    const position = lookup ? mapsFor(lookup).tokenMap.get(token) : undefined;
    if (lookup && position !== undefined) {
      return instrumentAt(lookup, position);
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
    position: number;
    lookup: Lookup;
    rank: number;
    exchange: number;
    expiry: string;
    symbol: string;
  }[] = [];
  for (const exchange of ALL) {
    const lookup = await lookupFor(exchange);
    if (!lookup) {
      continue;
    }
    for (let position = 0; position < lookup.count; position += 1) {
      const expiryCode = lookup.expiryCodes[position] ?? 0;
      const expiry = lookup.distinctExpiries[expiryCode] ?? "";
      if (expiry && expiry < today) {
        continue;
      }
      const symbolStart = lookup.symbolPositions[position * 2] ?? 0;
      const symbolEnd = lookup.symbolPositions[position * 2 + 1] ?? symbolStart;
      const nameStart = lookup.namePositions[position * 2] ?? 0;
      const nameEnd = lookup.namePositions[position * 2 + 1] ?? nameStart;
      const symbol = lookup.lowerSymbols.slice(symbolStart, symbolEnd);
      const name = lookup.lowerNames.slice(nameStart, nameEnd);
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
      const originalSymbol = lookup.symbols.slice(symbolStart, symbolEnd);
      result.push({
        position,
        lookup,
        rank,
        exchange: EXCHANGE_ORDER.indexOf(exchange),
        expiry,
        symbol: originalSymbol,
      });
    }
  }
  result.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.exchange - b.exchange ||
      (a.expiry || "9999").localeCompare(b.expiry || "9999") ||
      a.symbol.localeCompare(b.symbol),
  );
  return result
    .slice(0, Math.min(50, Math.max(0, limit)))
    .map((entry) => instrumentAt(entry.lookup, entry.position));
}

async function lookupFor(exchange: Exchange): Promise<Lookup | undefined> {
  const cached = lookupCache.get(exchange);
  const metaLookup = await readMetaAndLookupCached(exchange, cached);
  const version = metaLookup.meta?.version;
  if (!version || !metaLookup.lookup) {
    return undefined;
  }
  if (cached && cached.version === version) {
    return cached.lookup;
  }
  lookupCache.set(exchange, { version, lookup: metaLookup.lookup });
  return metaLookup.lookup;
}

function mapsFor(lookup: Lookup) {
  const key = `${lookup.exchange}:${lookup.version}`;
  const cached = mapCache.get(key);
  if (cached) {
    return cached;
  }
  const idMap = new Map<string, number>();
  const tokenMap = new Map<number, number>();
  for (let position = 0; position < lookup.count; position += 1) {
    const exchange =
      lookup.distinctExchanges[lookup.exchangeCodes[position] ?? 0] ??
      lookup.exchange;
    const symbolStart = lookup.symbolPositions[position * 2] ?? 0;
    const symbolEnd = lookup.symbolPositions[position * 2 + 1] ?? symbolStart;
    const symbol = lookup.symbols.slice(symbolStart, symbolEnd);
    idMap.set(`${exchange}:${symbol}`, position);
    tokenMap.set(lookup.tokens[position] ?? 0, position);
  }
  const maps = { idMap, tokenMap };
  mapCache.set(key, maps);
  return maps;
}

function instrumentAt(lookup: Lookup, position: number): Instrument {
  const symbolStart = lookup.symbolPositions[position * 2] ?? 0;
  const symbolEnd = lookup.symbolPositions[position * 2 + 1] ?? symbolStart;
  const nameStart = lookup.namePositions[position * 2] ?? 0;
  const nameEnd = lookup.namePositions[position * 2 + 1] ?? nameStart;
  const symbol = lookup.symbols.slice(symbolStart, symbolEnd);
  const exchange =
    lookup.distinctExchanges[lookup.exchangeCodes[position] ?? 0] ??
    lookup.exchange;
  return {
    id: `${exchange}:${symbol}`,
    token: lookup.tokens[position] ?? 0,
    exchange,
    symbol,
    name: lookup.names.slice(nameStart, nameEnd),
    segment: lookup.distinctSegments[lookup.segmentCodes[position] ?? 0] ?? "",
    type:
      lookup.distinctTypes[lookup.typeCodes[position] ?? 0] ??
      ("EQ" as Instrument["type"]),
    expiry: lookup.distinctExpiries[lookup.expiryCodes[position] ?? 0] || null,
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
