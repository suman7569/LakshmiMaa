import { KiteApiError } from "./errors";

const API_ORIGIN = "https://api.kite.trade";
const AUTH_TIMEOUT = 15_000;

export type TransportResult = {
  status: number;
  ok: boolean;
  text: string;
  headers: Headers;
};
export type TokenExchangeResult = {
  status: number;
  ok: boolean;
  json: unknown;
};

export async function apiRequest(
  path: string,
  apiKey: string,
  accessToken: string,
  endpoint: string,
  timeout: number,
  signal?: AbortSignal,
  headerTimeout?: number,
): Promise<TransportResult> {
  return fetchWithTimeout(
    `${API_ORIGIN}${path}`,
    {
      method: "GET",
      headers: {
        "X-Kite-Version": "3",
        Authorization: `token ${apiKey}:${accessToken}`,
      },
      credentials: "omit",
      cache: "no-store",
    },
    timeout,
    endpoint,
    signal,
    headerTimeout,
  );
}

export async function exchangeToken(
  apiKey: string,
  requestToken: string,
  checksum: string,
): Promise<TokenExchangeResult> {
  const body = new URLSearchParams({
    api_key: apiKey,
    request_token: requestToken,
    checksum,
  });
  return fetchAuthJson(
    `${API_ORIGIN}/session/token`,
    {
      method: "POST",
      headers: {
        "X-Kite-Version": "3",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      credentials: "omit",
      cache: "no-store",
      body,
    },
    "tokenExchange",
  );
}

export async function logoutSession(
  apiKey: string,
  accessToken: string,
): Promise<Response> {
  const params = new URLSearchParams({
    api_key: apiKey,
    access_token: accessToken,
  });
  return fetchAuth(
    `${API_ORIGIN}/session/token?${params.toString()}`,
    {
      method: "DELETE",
      headers: { "X-Kite-Version": "3" },
      credentials: "omit",
      cache: "no-store",
    },
    "logout",
  );
}

async function fetchAuth(
  url: string,
  init: RequestInit,
  endpoint: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_TIMEOUT);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    throw new KiteApiError("network", endpoint, true);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAuthJson(
  url: string,
  init: RequestInit,
  endpoint: string,
): Promise<TokenExchangeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUTH_TIMEOUT);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    let json: unknown;
    try {
      json = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) {
        json = undefined;
      } else {
        throw error;
      }
    }
    return { status: response.status, ok: response.ok, json };
  } catch {
    throw new KiteApiError("network", endpoint, true);
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeout: number,
  endpoint: string,
  signal?: AbortSignal,
  headerTimeout?: number,
): Promise<TransportResult> {
  if (signal?.aborted) {
    throw new KiteApiError("cancelled", endpoint, false);
  }
  const controller = new AbortController();
  let headerTimedOut = false;
  let totalTimedOut = false;
  const headerTimer = setTimeout(() => {
    headerTimedOut = true;
    controller.abort();
  }, headerTimeout ?? timeout);
  const timeoutTimer = setTimeout(() => {
    totalTimedOut = true;
    controller.abort();
  }, timeout);
  const abortFromCaller = () => controller.abort();
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(headerTimer);
    const text = await response.text();
    return {
      status: response.status,
      ok: response.ok,
      text,
      headers: response.headers,
    };
  } catch (error) {
    if (signal?.aborted) {
      throw new KiteApiError("cancelled", endpoint, false);
    }
    if (headerTimedOut || totalTimedOut || controller.signal.aborted) {
      throw new KiteApiError("timeout", endpoint, true);
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new KiteApiError("cancelled", endpoint, false);
    }
    throw new KiteApiError("network", endpoint, true);
  } finally {
    clearTimeout(headerTimer);
    clearTimeout(timeoutTimer);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}
