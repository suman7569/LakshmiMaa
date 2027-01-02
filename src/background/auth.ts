import { z } from "zod";
import { KITE_REDIRECT_URL } from "../shared/kite/config";
import { getKiteKeys } from "../shared/kite/keys";
import type {
  KiteSession,
  KiteStatus,
  LoginError,
  PendingLogin,
} from "../shared/types/kite";
import { KiteApiError } from "./kite/errors";
import { exchangeToken, logoutSession } from "./kite/transport";

z.config({ jitless: true });

const FIVE_MINUTES = 5 * 60 * 1000;
const LOGIN_URL = "https://kite.zerodha.com/connect/login";
const sessionSchema = z
  .object({
    accessToken: z.string(),
    userId: z.string(),
    createdAt: z.number(),
    expiresAt: z.number(),
  })
  .strict();
const pendingSchema = z
  .object({ tabId: z.number(), state: z.string(), startedAt: z.number() })
  .strict();
const statusSchema = z.union([
  z.object({ state: z.literal("noKeys") }).strict(),
  z
    .object({
      state: z.literal("loginNeeded"),
      expired: z.literal(true).optional(),
    })
    .strict(),
  z.object({ state: z.literal("connecting") }).strict(),
  z
    .object({
      state: z.literal("connected"),
      userId: z.string(),
      expiresAt: z.number(),
    })
    .strict(),
  z
    .object({
      state: z.literal("error"),
      code: z.enum([
        "cancelled",
        "timeout",
        "loginRejected",
        "stateMismatch",
        "wrongSecret",
        "tokenExpired",
        "network",
        "unknown",
      ]),
    })
    .strict(),
]);
const tokenResponseSchema = z.object({
  data: z.object({
    access_token: z.string(),
    user_id: z.string(),
  }),
});

let queue: Promise<void> = Promise.resolve();
let exchangeRunning = false;
let keysGeneration = 0;

export function startLogin(): Promise<void> {
  return enqueue(async () => {
    const keys = await getKiteKeys();
    if (!keys) {
      await setStatus({ state: "noKeys" });
      return;
    }
    const pending = await readPending();
    if (pending && Date.now() - pending.startedAt < FIVE_MINUTES) {
      const exists = await tabExists(pending.tabId);
      if (exists) {
        await focusTab(pending.tabId);
        return;
      }
      await chrome.storage.session.remove("pendingLogin");
    }
    const state = randomState();
    const redirectParams = encodeURIComponent(`state=${state}`);
    const apiKey = encodeURIComponent(keys.apiKey);
    const url =
      `${LOGIN_URL}?v=3&api_key=${apiKey}` +
      `&redirect_params=${redirectParams}`;
    const pendingLogin: PendingLogin = {
      tabId: -1,
      state,
      startedAt: Date.now(),
    };
    await chrome.storage.session.remove("kitePermissionBlocks");
    await chrome.storage.session.set({ pendingLogin });
    await setStatus({ state: "connecting" });
    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.create({ url });
    } catch {
      await chrome.storage.session.remove("pendingLogin");
      await setStatus({ state: "error", code: "unknown" });
      return;
    }
    if (tab.id === undefined) {
      await chrome.storage.session.remove("pendingLogin");
      await setStatus({ state: "error", code: "unknown" });
      return;
    }
    pendingLogin.tabId = tab.id;
    await chrome.storage.session.set({ pendingLogin });
  });
}

export function logout(): Promise<void> {
  return enqueue(async () => {
    const session = await readSession();
    const keys = await getKiteKeys();
    try {
      if (session && keys) {
        await logoutSession(keys.apiKey, session.accessToken);
      }
    } catch {
      // Logout always clears local state, even if Kite cannot be reached.
    }
    await chrome.storage.local.remove("kiteSession");
    await setStatus({ state: "loginNeeded" });
  });
}

export async function getStatus(): Promise<KiteStatus> {
  const keys = await getKiteKeys();
  if (!keys) {
    await setStatus({ state: "noKeys" });
    return { state: "noKeys" };
  }
  const session = await readSession();
  if (session && session.expiresAt <= Date.now()) {
    await setStatus({ state: "loginNeeded", expired: true });
    await chrome.storage.local.remove("kiteSession");
    return { state: "loginNeeded", expired: true };
  }
  if (session) {
    const status: KiteStatus = {
      state: "connected",
      userId: session.userId,
      expiresAt: session.expiresAt,
    };
    await setStatus(status);
    return status;
  }
  const pending = await readPending();
  if (pending && Date.now() - pending.startedAt >= FIVE_MINUTES) {
    await chrome.storage.session.remove("pendingLogin");
    await setStatus({ state: "error", code: "timeout" });
    return { state: "error", code: "timeout" };
  }
  const status = await readStatus();
  if (pending) {
    await setStatus({ state: "connecting" });
    return { state: "connecting" };
  }
  if (status?.state === "connecting" && !pending && !exchangeRunning) {
    const error: KiteStatus = { state: "error", code: "unknown" };
    await setStatus(error);
    return error;
  }
  if (
    status &&
    (status.state === "error" ||
      status.state === "loginNeeded" ||
      status.state === "connecting")
  ) {
    return status;
  }
  const fallback: KiteStatus = { state: "loginNeeded" };
  await setStatus(fallback);
  return fallback;
}

export async function markSessionExpired(): Promise<void> {
  await enqueue(async () => {
    await setStatus({ state: "loginNeeded", expired: true });
    await chrome.storage.local.remove("kiteSession");
  });
}

export async function getApiSession(endpoint = "session"): Promise<{
  apiKey: string;
  accessToken: string;
  createdAt: number;
} | null> {
  const keys = await getKiteKeys();
  const session = await readSession();
  if (!keys || !session) {
    return null;
  }
  if (session.expiresAt <= Date.now()) {
    await endSessionIfToken(session.accessToken);
    throw new KiteApiError("tokenExpired", endpoint, false);
  }
  return {
    apiKey: keys.apiKey,
    accessToken: session.accessToken,
    createdAt: session.createdAt,
  };
}

export function endSessionIfToken(token: string): Promise<void> {
  return enqueue(async () => {
    const session = await readSession();
    if (session?.accessToken !== token) {
      return;
    }
    await setStatus({ state: "loginNeeded", expired: true });
    const latest = await readSession();
    if (latest?.accessToken !== token) {
      return;
    }
    await chrome.storage.local.remove("kiteSession");
  });
}

export async function handleTabUpdated(
  tabId: number,
  changeInfo: chrome.tabs.OnUpdatedInfo,
): Promise<void> {
  if (!changeInfo.url) {
    return;
  }
  const updatedUrl = changeInfo.url;
  await enqueue(async () => {
    const pending = await readPending();
    if (!pending || pending.tabId !== tabId) {
      return;
    }
    let url: URL;
    try {
      url = new URL(updatedUrl);
    } catch {
      return;
    }
    const redirect = new URL(KITE_REDIRECT_URL);
    if (url.origin !== redirect.origin || url.pathname !== redirect.pathname) {
      return;
    }
    await chrome.storage.session.remove("pendingLogin");
    exchangeRunning = true;
    const generation = keysGeneration;
    try {
      await chrome.tabs.update(tabId, {
        url: chrome.runtime.getURL("connecting.html"),
      });
      const state = url.searchParams.get("state");
      if (!state || state !== pending.state) {
        await fail("stateMismatch");
        return;
      }
      if (Date.now() - pending.startedAt >= FIVE_MINUTES) {
        await fail("timeout");
        return;
      }
      if (
        url.searchParams.get("status") !== "success" ||
        !url.searchParams.get("request_token")
      ) {
        await fail("loginRejected");
        return;
      }
      const requestToken = url.searchParams.get("request_token");
      if (!requestToken) {
        await fail("loginRejected");
        return;
      }
      const keys = await getKiteKeys();
      if (!keys) {
        await fail("unknown");
        return;
      }
      // Confirm checksum wording with a real wrong-secret login.
      const checksum = await sha256(
        `${keys.apiKey}${requestToken}${keys.apiSecret}`,
      );
      let exchange:
        | {
            status: number;
            ok: boolean;
            json: unknown;
          }
        | undefined;
      try {
        exchange = await exchangeToken(keys.apiKey, requestToken, checksum);
      } catch {
        await fail("network");
        return;
      }
      if ([502, 503, 504].includes(exchange.status)) {
        await fail("network");
        return;
      }
      if (!exchange.ok) {
        await fail(mapKiteError(exchange.json));
        return;
      }
      const parsed = tokenResponseSchema.safeParse(exchange.json);
      if (!parsed.success) {
        await fail("unknown");
        return;
      }
      if (generation !== keysGeneration) {
        await setStatus({ state: "loginNeeded" });
        return;
      }
      const now = Date.now();
      const session: KiteSession = {
        accessToken: parsed.data.data.access_token,
        userId: parsed.data.data.user_id,
        createdAt: now,
        expiresAt: nextSixAmIst(now),
      };
      await chrome.storage.local.set({ kiteSession: session });
      await setStatus({
        state: "connected",
        userId: session.userId,
        expiresAt: session.expiresAt,
      });
      await chrome.tabs.update(tabId, {
        url: chrome.runtime.getURL("dashboard.html"),
      });
    } finally {
      exchangeRunning = false;
    }
  });
}

export async function handleTabRemoved(tabId: number): Promise<void> {
  await enqueue(async () => {
    const pending = await readPending();
    if (pending?.tabId === tabId && !exchangeRunning) {
      await chrome.storage.session.remove("pendingLogin");
      await setStatus({ state: "error", code: "cancelled" });
    }
  });
}

export function discardExchange(): void {
  keysGeneration += 1;
  exchangeRunning = false;
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

async function fail(code: LoginError): Promise<void> {
  await setStatus({ state: "error", code });
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function nextSixAmIst(now: number): number {
  const IST_OFFSET = 5.5 * 60 * 60 * 1000;
  const ist = new Date(now + IST_OFFSET);
  const day = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate(),
    6,
    0,
    0,
  );
  const expiry = ist.getUTCHours() < 6 ? day : day + 24 * 60 * 60 * 1000;
  return expiry - IST_OFFSET;
}

function mapKiteError(value: unknown): LoginError {
  const message =
    typeof value === "object" &&
    value !== null &&
    "message" in value &&
    typeof value.message === "string"
      ? value.message
      : "";
  const isTokenException =
    typeof value === "object" &&
    value !== null &&
    "error_type" in value &&
    value.error_type === "TokenException";
  if (isTokenException && /checksum/iu.test(message)) {
    return "wrongSecret";
  }
  if (isTokenException) {
    return "tokenExpired";
  }
  return "unknown";
}

async function tabExists(tabId: number): Promise<boolean> {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

async function focusTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId);
  await chrome.tabs.update(tabId, { active: true });
  if (typeof tab.windowId === "number") {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
}

async function readSession(): Promise<KiteSession | null> {
  const stored = await chrome.storage.local.get("kiteSession");
  const result = sessionSchema.safeParse(stored.kiteSession);
  return result.success ? result.data : null;
}

async function readPending(): Promise<PendingLogin | null> {
  const stored = await chrome.storage.session.get("pendingLogin");
  const result = pendingSchema.safeParse(stored.pendingLogin);
  return result.success ? result.data : null;
}

async function readStatus(): Promise<KiteStatus | null> {
  const stored = await chrome.storage.session.get("kiteStatus");
  const result = statusSchema.safeParse(stored.kiteStatus);
  return result.success ? (result.data as KiteStatus) : null;
}

async function setStatus(status: KiteStatus): Promise<void> {
  await chrome.storage.session.set({ kiteStatus: status });
}
