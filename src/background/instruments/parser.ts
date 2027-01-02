import Papa from "papaparse";
import type { Exchange, Instrument } from "../../shared/types/instruments";

const REQUIRED = [
  "instrument_token",
  "tradingsymbol",
  "name",
  "expiry",
  "strike",
  "tick_size",
  "lot_size",
  "instrument_type",
  "segment",
  "exchange",
] as const;
const SEGMENTS = new Set([
  "NSE",
  "BSE",
  "INDICES",
  "NFO-FUT",
  "NFO-OPT",
  "BFO-FUT",
  "BFO-OPT",
]);
const TYPES = new Set(["EQ", "FUT", "CE", "PE"]);
const EXCHANGES = new Set(["NSE", "NFO", "BSE", "BFO"]);

export type ParsedFile = {
  instruments: Instrument[];
  badRows: number;
  totalRows: number;
};

export function parseInstruments(
  text: string,
  expectedExchange: Exchange,
): ParsedFile | null {
  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: "greedy",
  });
  const fields = parsed.meta.fields ?? [];
  if (REQUIRED.some((field) => !fields.includes(field))) {
    return null;
  }
  const instruments: Instrument[] = [];
  const symbols = new Set<string>();
  let badRows = 0;
  const errorRows = new Set(
    parsed.errors
      .map((error) => error.row)
      .filter((row): row is number => row !== undefined),
  );
  for (let rowIndex = 0; rowIndex < parsed.data.length; rowIndex += 1) {
    const row = parsed.data[rowIndex]!;
    const raw = row as Record<string, unknown>;
    if (
      errorRows.has(rowIndex) ||
      "__parsed_extra" in raw ||
      REQUIRED.some((field) => raw[field] === undefined)
    ) {
      badRows += 1;
      continue;
    }
    const token = Number(raw.instrument_token);
    const symbol = String(raw.tradingsymbol ?? "").trim();
    const exchange = String(raw.exchange ?? "");
    const segment = String(raw.segment ?? "");
    const rawType = String(raw.instrument_type ?? "");
    const name = String(raw.name ?? "").trim();
    const expiry = String(raw.expiry ?? "").trim();
    const strike = Number(raw.strike);
    const lotSize = Number(raw.lot_size);
    const tickSize = Number(raw.tick_size);
    const lotText = String(raw.lot_size ?? "").trim();
    const tickText = String(raw.tick_size ?? "").trim();
    if (
      !Number.isInteger(token) ||
      token <= 0 ||
      !symbol ||
      exchange !== expectedExchange ||
      !EXCHANGES.has(exchange) ||
      !SEGMENTS.has(segment) ||
      !TYPES.has(rawType) ||
      symbols.has(`${exchange}:${symbol}`)
    ) {
      badRows += 1;
      continue;
    }
    if (
      (exchange === "NSE" && segment !== "NSE" && segment !== "INDICES") ||
      (exchange === "BSE" && segment !== "BSE" && segment !== "INDICES") ||
      (exchange === "NFO" && segment !== "NFO-FUT" && segment !== "NFO-OPT") ||
      (exchange === "BFO" && segment !== "BFO-FUT" && segment !== "BFO-OPT")
    ) {
      badRows += 1;
      continue;
    }
    let type: Instrument["type"];
    if (rawType === "EQ" && segment === "INDICES") {
      type = "INDEX";
    } else if (rawType === "EQ") {
      type = "EQ";
    } else {
      type = rawType as "FUT" | "CE" | "PE";
    }
    if (
      (type === "INDEX" && segment !== "INDICES") ||
      (type === "EQ" && segment === "INDICES") ||
      (type === "FUT" && segment !== "NFO-FUT" && segment !== "BFO-FUT") ||
      ((type === "CE" || type === "PE") &&
        segment !== "NFO-OPT" &&
        segment !== "BFO-OPT")
    ) {
      badRows += 1;
      continue;
    }
    const derivative = type === "FUT" || type === "CE" || type === "PE";
    if (
      !derivative &&
      (!lotText ||
        !Number.isFinite(lotSize) ||
        lotSize < 0 ||
        !tickText ||
        !Number.isFinite(tickSize) ||
        tickSize < 0)
    ) {
      badRows += 1;
      continue;
    }
    if (
      derivative &&
      (!name ||
        !/^\d{4}-\d{2}-\d{2}$/u.test(expiry) ||
        !validDate(expiry) ||
        !Number.isInteger(lotSize) ||
        lotSize <= 0 ||
        !Number.isFinite(tickSize) ||
        tickSize <= 0)
    ) {
      badRows += 1;
      continue;
    }
    if (
      (type === "CE" || type === "PE") &&
      (!Number.isFinite(strike) || strike <= 0)
    ) {
      badRows += 1;
      continue;
    }
    if (
      (type === "EQ" || type === "INDEX" || type === "FUT") &&
      (!Number.isFinite(strike) || strike !== 0)
    ) {
      badRows += 1;
      continue;
    }
    const id = `${exchange}:${symbol}`;
    symbols.add(id);
    instruments.push({
      id,
      token,
      exchange: exchange as Exchange,
      symbol,
      name,
      segment,
      type,
      expiry: derivative ? expiry : null,
      strike:
        type === "CE" || type === "PE"
          ? strike
          : type === "FUT"
            ? null
            : type === "EQ" || type === "INDEX"
              ? null
              : null,
      lotSize,
      tickSize,
    });
  }
  return {
    instruments,
    badRows,
    totalRows: parsed.data.length,
  };
}

function validDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}
