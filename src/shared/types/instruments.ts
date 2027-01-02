export type Exchange = "NSE" | "NFO" | "BSE" | "BFO";

export type Instrument = {
  id: string;
  token: number;
  exchange: Exchange;
  symbol: string;
  name: string;
  segment: string;
  type: "EQ" | "INDEX" | "FUT" | "CE" | "PE";
  expiry: string | null;
  strike: number | null;
  lotSize: number;
  tickSize: number;
};

export type ChainRow = {
  strike: number;
  call: Instrument | null;
  put: Instrument | null;
};

export type OptionChain = {
  spot: Instrument;
  name: string;
  expiry: string;
  rows: ChainRow[];
};

export type ExchangeStatus = {
  exchange: Exchange;
  state: "empty" | "loading" | "ready" | "stale" | "error";
  dataDay: string | null;
  count: number;
  problem?: "notLoggedIn" | "download" | "badFile" | "storageFull" | "storage";
};
