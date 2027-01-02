export type Mode = "ltp" | "quote" | "full";

export type DepthRow = {
  quantity: number;
  price: number;
  orders: number;
};

export type Tick = {
  token: number;
  ltp: number;
  receivedAt: number;
  lastQuantity?: number;
  averagePrice?: number;
  volume?: number;
  buyQuantity?: number;
  sellQuantity?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  oi?: number;
  lastTradeTime?: number;
  exchangeTime?: number;
  depth?: {
    buy: DepthRow[];
    sell: DepthRow[];
  };
};

export type StreamStatus =
  "idle" | "connecting" | "live" | "reconnecting" | "loginNeeded" | "error";
