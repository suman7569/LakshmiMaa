import type { Exchange, ExchangeStatus } from "../../shared/types/instruments";
import { getInstrumentsCsv } from "../kite/client";
import { getApiSession } from "../auth";
import { KiteApiError } from "../kite/errors";
import { dataDay } from "./dataDay";
import { parseInstruments } from "./parser";
import { cleanup, readMeta, saveExchange } from "./store";

const ALL: Exchange[] = ["NSE", "NFO", "BSE", "BFO"];
const loads = new Map<Exchange, Promise<ExchangeStatus>>();
const cooldowns = new Map<Exchange, number>();
const sessionTokens = new Map<Exchange, string>();
const cooldownProblems = new Map<
  Exchange,
  "download" | "badFile" | "storageFull" | "storage"
>();

export async function ensureInstruments(
  exchanges: Exchange[] = ALL,
): Promise<ExchangeStatus[]> {
  const unique = Array.from(new Set(exchanges));
  return Promise.all(unique.map((exchange) => ensureExchange(exchange)));
}

async function ensureExchange(exchange: Exchange): Promise<ExchangeStatus> {
  const current = loads.get(exchange);
  if (current) {
    return current;
  }
  const load = loadExchange(exchange);
  loads.set(exchange, load);
  try {
    return await load;
  } finally {
    loads.delete(exchange);
  }
}

async function loadExchange(exchange: Exchange): Promise<ExchangeStatus> {
  const currentDay = dataDay();
  let old;
  try {
    old = await readMeta(exchange);
  } catch {
    return error(exchange, "storage");
  }
  if (old?.dataDay === currentDay) {
    if (old.cleanupNeeded) {
      await cleanup(exchange).catch(() => undefined);
    }
    return ready(exchange, old);
  }
  const cooldown = cooldowns.get(exchange) ?? 0;
  let currentToken: string | null;
  try {
    currentToken = (await getApiSession("instruments"))?.accessToken ?? null;
  } catch (caught) {
    if (caught instanceof KiteApiError && caught.code === "tokenExpired") {
      return old
        ? stale(exchange, old, "notLoggedIn")
        : error(exchange, "notLoggedIn");
    }
    return old ? stale(exchange, old, "download") : error(exchange, "download");
  }
  if (cooldown > Date.now() && sessionTokens.get(exchange) === currentToken) {
    const problem = cooldownProblems.get(exchange) ?? "download";
    return old ? stale(exchange, old, problem) : error(exchange, problem);
  }
  let text: string;
  const token = currentToken;
  try {
    text = await getInstrumentsCsv(exchange);
  } catch (caught) {
    const code =
      caught instanceof KiteApiError &&
      (caught.code === "notLoggedIn" || caught.code === "tokenExpired")
        ? "notLoggedIn"
        : "download";
    if (code === "download") {
      cooldowns.set(exchange, Date.now() + 60_000);
      cooldownProblems.set(exchange, "download");
      if (token) {
        sessionTokens.set(exchange, token);
      }
    }
    return old ? stale(exchange, old, code) : error(exchange, code);
  }
  const parsed = parseInstruments(text, exchange);
  if (!parsed) {
    cooldowns.set(exchange, Date.now() + 60_000);
    cooldownProblems.set(exchange, "badFile");
    if (token) {
      sessionTokens.set(exchange, token);
    }
    return old ? stale(exchange, old, "badFile") : error(exchange, "badFile");
  }
  const badRatio =
    parsed.totalRows === 0 ? 1 : parsed.badRows / parsed.totalRows;
  if (
    parsed.instruments.length === 0 ||
    badRatio > 0.2 ||
    (old && parsed.instruments.length < old.count * 0.5)
  ) {
    cooldowns.set(exchange, Date.now() + 60_000);
    cooldownProblems.set(exchange, "badFile");
    if (token) {
      sessionTokens.set(exchange, token);
    }
    return old ? stale(exchange, old, "badFile") : error(exchange, "badFile");
  }
  try {
    await saveExchange(
      exchange,
      currentDay,
      parsed.instruments,
      parsed.badRows,
    );
    return ready(exchange, {
      dataDay: currentDay,
      count: parsed.instruments.length,
    });
  } catch (saveError) {
    const saveErrorName =
      typeof saveError === "object" && saveError !== null && "name" in saveError
        ? String(saveError.name)
        : "";
    const problem =
      saveErrorName === "QuotaExceededError" ? "storageFull" : "storage";
    cooldowns.set(exchange, Date.now() + 60_000);
    cooldownProblems.set(exchange, problem);
    if (token) {
      sessionTokens.set(exchange, token);
    }
    return old ? stale(exchange, old, problem) : error(exchange, problem);
  }
}

function ready(
  exchange: Exchange,
  meta: {
    dataDay: string;
    count: number;
  },
): ExchangeStatus {
  return {
    exchange,
    state: "ready",
    dataDay: meta.dataDay,
    count: meta.count,
  };
}

function stale(
  exchange: Exchange,
  meta: { dataDay: string; count: number },
  problem: ExchangeStatus["problem"],
): ExchangeStatus {
  return {
    exchange,
    state: "stale",
    dataDay: meta.dataDay,
    count: meta.count,
    ...(problem ? { problem } : {}),
  };
}

function error(
  exchange: Exchange,
  problem: ExchangeStatus["problem"],
): ExchangeStatus {
  return {
    exchange,
    state: "error",
    dataDay: null,
    count: 0,
    ...(problem ? { problem } : {}),
  };
}
