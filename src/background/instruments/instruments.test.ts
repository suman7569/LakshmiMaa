import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dataDay, istToday } from "./dataDay";
import { parseInstruments } from "./parser";

const HEADER =
  "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-02T04:30:00Z"));
});

describe("instrument parser", () => {
  it("parses equities, index, future, call, put, comma and empty name", () => {
    const nseCsv = [
      HEADER,
      '738561,2885,RELIANCE,"RELIANCE INDUSTRIES",0,,0,0.1,1,EQ,NSE,NSE',
      '256265,1001,NIFTY 50,"NIFTY 50",0,,0,0,0,EQ,INDICES,NSE',
      '999,1,COMMA,"ACME, INC",0,,0,0.1,1,EQ,NSE,NSE',
      '1000,2,BLANK,"",0,,0,0.1,1,EQ,NSE,NSE',
      'bad,3,BAD,"BAD",0,,0,0.1,1,EQ,NSE,NSE',
    ].join("\n");
    const nfoCsv = [
      HEADER,
      '14015746,54749,NIFTY27JANFUT,"NIFTY",0,2027-01-25,0,0.1,65,FUT,NFO-FUT,NFO',
      '14015747,54750,NIFTY27FEBFUT,"NIFTY",0,2027-02-25,0,0.1,130,FUT,NFO-FUT,NFO',
      '11267586,44014,NIFTY2710525300CE,"NIFTY",0,2027-01-05,1242.5,0.05,65,CE,NFO-OPT,NFO',
      '11267587,44015,NIFTY2710525300PE,"NIFTY",0,2027-01-05,1242.5,0.05,65,PE,NFO-OPT,NFO',
    ].join("\n");
    const parsed = parseInstruments(nseCsv, "NSE");
    expect(parsed?.instruments.map((row) => row.type)).toEqual([
      "EQ",
      "INDEX",
      "EQ",
      "EQ",
    ]);
    expect(parsed?.badRows).toBe(1);
    expect(parsed?.instruments[0]?.name).toBe("RELIANCE INDUSTRIES");
    expect(parsed?.instruments[1]?.lotSize).toBe(0);
    const nfo = parseInstruments(nfoCsv, "NFO");
    expect(nfo?.instruments.map((row) => row.type)).toEqual([
      "FUT",
      "FUT",
      "CE",
      "PE",
    ]);
    expect(nfo?.instruments.map((row) => row.lotSize)).toEqual([
      65, 130, 65, 65,
    ]);
    expect(nfo?.instruments[2]?.strike).toBe(1242.5);
  });

  it("accepts reordered and extra columns and rejects missing required columns", () => {
    const reordered =
      "exchange,segment,instrument_type,lot_size,tick_size,strike,expiry,name,tradingsymbol,instrument_token,extra";
    const csv = [
      reordered,
      "NSE,NSE,EQ,1,0.1,0,,RELIANCE INDUSTRIES,RELIANCE,738561,x",
    ].join("\n");
    expect(parseInstruments(csv, "NSE")?.instruments).toHaveLength(1);
    expect(
      parseInstruments(
        "instrument_token,tradingsymbol,exchange\n1,RELIANCE,NSE",
        "NSE",
      ),
    ).toBeNull();
  });

  it("skips bad rows and counts duplicate symbols", () => {
    const csv = [
      HEADER,
      '1,1,RELIANCE,"RELIANCE",0,,0,0.1,1,EQ,NSE,NSE',
      '2,2,RELIANCE,"RELIANCE",0,,0,0.1,1,EQ,NSE,NSE',
      '3,3,BAD,"BAD",0,,0,0.1,1,NOPE,NSE,NSE',
    ].join("\n");
    const parsed = parseInstruments(csv, "NSE");
    expect(parsed?.instruments).toHaveLength(1);
    expect(parsed?.badRows).toBe(2);
  });

  it("skips equities and indices with nonnumeric or negative lot/tick", () => {
    const csv = [
      HEADER,
      '1,1,BADLOT,"BAD",0,,0,x,1,EQ,NSE,NSE',
      '2,2,BADTICK,"BAD",0,,0,0.1,-1,EQ,NSE,NSE',
      '3,3,GOOD,"GOOD",0,,0,0.1,1,EQ,NSE,NSE',
      '4,4,BADINDEX,"BAD",0,,0,x,0,EQ,INDICES,NSE',
    ].join("\n");
    const parsed = parseInstruments(csv, "NSE");
    expect(parsed?.instruments.map((row) => row.symbol)).toEqual(["GOOD"]);
    expect(parsed?.badRows).toBe(3);
  });
});

describe("IST data day", () => {
  it("uses 8:30 IST and UTC arithmetic across zones", () => {
    const original = process.env.TZ;
    process.env.TZ = "America/New_York";
    expect(dataDay(Date.UTC(2027, 0, 2, 2, 59))).toBe("2027-01-01");
    expect(dataDay(Date.UTC(2027, 0, 2, 3, 0))).toBe("2027-01-02");
    expect(dataDay(Date.UTC(2027, 0, 2, 1, 30))).toBe("2027-01-01");
    process.env.TZ = original;
  });

  it("uses IST calendar date for today", () => {
    expect(istToday(Date.UTC(2027, 0, 1, 18, 30))).toBe("2027-01-02");
  });
});
