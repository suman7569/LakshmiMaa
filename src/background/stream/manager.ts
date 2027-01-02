import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import { getProfile } from "../kite/client";
import { KiteApiError } from "../kite/errors";
import { parseMessage, mergeTick } from "./parser";
import {
  currentSent,
  closeAttempt,
  openAttempt,
  sendSubscriptions,
  type Attempt,
} from "./connection";
import {
  difference,
  getDesired,
  markSent,
  removeOwner as removeSubscriptionOwner,
  setSubscriptions as setOwnerSubscriptions,
} from "./subscriptions";
import {
  deleteRecording,
  exportRecording,
  importRecording,
  listRecordings,
  recordBinary,
  startRecording,
  startReplay as replayFrames,
  stopRecording,
  stopReplay,
} from "./replay";

type SubscriptionItem = { token: number; mode: Mode };
type Stats = {
  ignored: number;
  bad: number;
  textMessages: number;
  reconnects: number;
};
const stats: Stats = { ignored: 0, bad: 0, textMessages: 0, reconnects: 0 };
const latest = new Map<number, Tick>();
const tickCallbacks = new Set<(ticks: Tick[]) => void>();
const statusCallbacks = new Set<(status: StreamStatus) => void>();
const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
let status: StreamStatus = "idle";
let attempt: Attempt | undefined;
let wanted = false;
let attemptNumber = 0;
let failedInRow = 0;
let waitIndex = 0;
let attemptStartedAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let livenessTimer: ReturnType<typeof setTimeout> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let groupTimer: ReturnType<typeof setTimeout> | undefined;
let keepAliveTimer: ReturnType<typeof setInterval> | undefined;
let profileRunningGeneration = -1;
let profileGeneration = 0;
let profileSucceeded = false;
let loginNeeded = false;
let sessionToken = "";
let replaying = false;
let stableTimer: ReturnType<typeof setTimeout> | undefined;
let desiredCache = getDesired();

export function setSubscriptions(
  ownerId: string,
  items: SubscriptionItem[],
): void {
  setOwnerSubscriptions(ownerId, items);
  desiredCache = getDesired();
  const desired = desiredCache;
  for (const token of latest.keys()) {
    if (!desired.has(token)) {
      latest.delete(token);
    }
  }
  scheduleGroup();
}

function startStableReset(): void {
  if (stableTimer) {
    clearTimeout(stableTimer);
  }
  stableTimer = setTimeout(() => {
    if (status === "live") {
      waitIndex = 0;
      failedInRow = 0;
    }
  }, 30_000);
}

export function removeOwner(ownerId: string): void {
  removeOwnerInternal(ownerId);
  desiredCache = getDesired();
  scheduleGroup();
}

export function getLatest(token: number): Tick | undefined {
  return latest.get(token);
}

export function onTicks(callback: (ticks: Tick[]) => void): () => void {
  tickCallbacks.add(callback);
  return () => tickCallbacks.delete(callback);
}

export function onStatus(callback: (status: StreamStatus) => void): () => void {
  statusCallbacks.add(callback);
  try {
    callback(status);
  } catch {
    // One callback failure does not stop others.
  }
  return () => statusCallbacks.delete(callback);
}

export function getStreamStats(): Stats {
  return { ...stats };
}

export function sessionChanged(): void {
  attemptNumber += 1;
  profileGeneration += 1;
  profileRunningGeneration = -1;
  profileSucceeded = false;
  closeCurrent();
  clearTimers();
  latest.clear();
  failedInRow = 0;
  waitIndex = 0;
  loginNeeded = false;
  sessionToken = "";
  desiredCache = getDesired();
  if (replaying) {
    syncKeepAlive();
    return;
  }
  if (getDesired().size) {
    wanted = true;
    setStatus("connecting");
    void startAttempt();
  } else {
    wanted = false;
    setStatus("idle");
  }
  syncKeepAlive();
}

export function logoutStarted(): void {
  attemptNumber += 1;
  profileGeneration += 1;
  profileRunningGeneration = -1;
  profileSucceeded = false;
  wanted = false;
  closeCurrent();
  clearTimers();
  latest.clear();
  loginNeeded = true;
  setStatus(getDesired().size ? "loginNeeded" : "idle");
  syncKeepAlive();
}

export function startStreamRecording(): void {
  startRecording();
}

export async function stopStreamRecording(
  name: string,
): Promise<{
  frames: { at: number; base64: string }[];
  bytes: number;
  full: boolean;
}> {
  return stopRecording(name);
}

export function listStreamRecordings(): Promise<string[]> {
  return listRecordings();
}

export function deleteStreamRecording(name: string): Promise<void> {
  return deleteRecording(name);
}

export function exportStreamRecording(name: string): Promise<string> {
  return exportRecording(name);
}

export function importStreamRecording(
  name: string,
  text: string,
): Promise<void> {
  return importRecording(name, text);
}

export function startStreamReplay(
  name: string,
  options: { speed: number },
): Promise<void> {
  if (replaying) {
    return Promise.reject(new Error("A replay is already running."));
  }
  replaying = true;
  attemptNumber += 1;
  wanted = false;
  closeCurrent();
  clearTimers();
  latest.clear();
  setStatus("idle");
  syncKeepAlive();
  return replayFrames(name, options, (data, at) => {
    handleData(data, at);
  })
    .then(() => {
      replaying = false;
      latest.clear();
      if (getDesired().size) {
        wanted = true;
        setStatus("connecting");
        void startAttempt();
      } else {
        setStatus("idle");
      }
    })
    .catch((error) => {
      replaying = false;
      latest.clear();
      if (getDesired().size) {
        wanted = true;
        setStatus("connecting");
        void startAttempt();
      } else {
        setStatus("idle");
      }
      syncKeepAlive();
      throw error;
    });
}

export function stopStreamReplay(): void {
  stopReplay();
  replaying = false;
  latest.clear();
  syncKeepAlive();
}

function removeOwnerInternal(ownerId: string): void {
  removeSubscriptionOwner(ownerId);
  desiredCache = getDesired();
  const desired = desiredCache;
  for (const token of latest.keys()) {
    if (!desired.has(token)) {
      latest.delete(token);
    }
  }
}

function scheduleGroup(): void {
  if (loginNeeded || replaying) {
    return;
  }
  if (groupTimer) {
    if (desiredCache.size > 0 && idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    return;
  }
  groupTimer = setTimeout(() => {
    groupTimer = undefined;
    const desired = desiredCache;
    if (!desired.size) {
      if (attempt?.socket.readyState === WebSocket.OPEN) {
        const plan = difference(new Map(), currentSent());
        sendPlan(attempt.socket, plan);
        markSent(new Map());
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (getDesired().size) {
            return;
          }
          attemptNumber += 1;
          wanted = false;
          closeCurrent();
          clearTimers();
          setStatus("idle");
        }, 60_000);
      } else {
        wanted = false;
        closeCurrent();
        clearTimers();
        setStatus("idle");
      }
      return;
    }
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
    if (!wanted) {
      wanted = true;
      setStatus("connecting");
      void startAttempt();
    } else if (attempt?.socket.readyState === WebSocket.OPEN) {
      const plan = difference(desired);
      sendPlan(attempt.socket, plan);
      markSent(desired);
    }
  }, 200);
}

async function startAttempt(): Promise<void> {
  if (!wanted || replaying || loginNeeded) {
    return;
  }
  const number = ++attemptNumber;
  attemptStartedAt = Date.now();
  let current: Attempt | undefined;
  try {
    current = await openAttempt(
      {
        onOpen: (item) => {
          if (number !== attemptNumber || item.number !== attemptNumber) {
            return;
          }
          sendSubscriptions(item.socket, getDesired());
          markSent(getDesired());
          setStatus("connecting");
          startLiveness();
        },
        onMessage: (item, data) => {
          if (number !== attemptNumber || item.number !== attemptNumber) {
            return;
          }
          handleData(data, Date.now());
        },
        onClose: (item) => {
          if (number !== attemptNumber || item.number !== attemptNumber) {
            return;
          }
          failed(item);
        },
        onError: () => undefined,
        onSession: (token) => {
          sessionToken = token;
        },
      },
      () => wanted && number === attemptNumber,
      number,
    );
  } catch (error) {
    if (
      error instanceof KiteApiError &&
      (error.code === "notLoggedIn" || error.code === "tokenExpired")
    ) {
      loginNeeded = true;
      wanted = false;
      closeCurrent();
      clearTimers();
      setStatus(getDesired().size ? "loginNeeded" : "idle");
    } else {
      failedInRow += 1;
      stats.reconnects += 1;
      setStatus("reconnecting");
      scheduleRetry(false);
    }
    return;
  }
  if (!current || number !== attemptNumber || !wanted) {
    closeAttempt(current);
    if (wanted && number === attemptNumber) {
      loginNeeded = true;
      wanted = false;
      clearTimers();
      setStatus(getDesired().size ? "loginNeeded" : "idle");
    }
    return;
  }
  attempt = current;
  if (!current.opened) {
    startLiveness();
  }
}

function handleData(data: unknown, at: number): void {
  if (replaying && typeof data !== "object") {
    return;
  }
  if (typeof data === "string") {
    stats.textMessages += 1;
    failedInRow = 0;
    profileSucceeded = false;
    if (!replaying && status !== "live") {
      setStatus("live");
      startStableReset();
    }
    resetLiveness();
    return;
  }
  if (!(data instanceof ArrayBuffer)) {
    return;
  }
  if (!replaying) {
    recordBinary(data, at);
  }
  const parsed = parseMessage(data, at);
  stats.ignored += parsed.ignored;
  stats.bad += parsed.bad;
  const desired = desiredCache;
  const ticks = replaying
    ? parsed.ticks
    : parsed.ticks.filter((tick) => desired.has(tick.token));
  for (const tick of ticks) {
    latest.set(tick.token, mergeTick(latest.get(tick.token), tick));
  }
  if (ticks.length) {
    for (const callback of Array.from(tickCallbacks)) {
      try {
        callback(ticks);
      } catch {
        // One callback failure does not stop others.
      }
    }
  }
  if (!replaying && status !== "live") {
    failedInRow = 0;
    profileSucceeded = false;
    setStatus("live");
    startStableReset();
  }
  resetLiveness();
}

function failed(item: Attempt): void {
  closeAttempt(item);
  attempt = undefined;
  if (stableTimer) {
    clearTimeout(stableTimer);
    stableTimer = undefined;
  }
  stats.reconnects += 1;
  if (status === "error") {
    scheduleRetry(!item.firstMessage, item);
    return;
  }
  if (item.firstMessage) {
    failedInRow = 0;
    profileSucceeded = false;
    setStatus("reconnecting");
    scheduleRetry(false);
    return;
  }
  failedInRow += 1;
  setStatus("reconnecting");
  if (failedInRow % 2 === 0) {
    void profileCheck();
  }
  if (failedInRow >= 5 && profileSucceeded) {
    setStatus("error");
  }
  scheduleRetry(!item.firstMessage, item);
}

function scheduleRetry(failedConnection: boolean, item?: Attempt): void {
  const base = waits[Math.min(waitIndex, waits.length - 1)] ?? 30_000;
  const jittered = Math.round(base * (0.9 + Math.random() * 0.1));
  const elapsed =
    failedConnection && item ? Math.max(0, Date.now() - attemptStartedAt) : 0;
  const delay = failedConnection ? Math.max(0, jittered - elapsed) : jittered;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (wanted && !loginNeeded) {
      void startAttempt();
    }
  }, delay);
  waitIndex = Math.min(waitIndex + 1, waits.length - 1);
}

async function profileCheck(): Promise<void> {
  const generation = profileGeneration;
  if (profileRunningGeneration === generation || status === "live") {
    return;
  }
  profileRunningGeneration = generation;
  const tokenAtStart = sessionToken;
  try {
    await getProfile();
    const currentStatus = status as StreamStatus;
    if (currentStatus === "live" || sessionToken !== tokenAtStart) {
      return;
    }
    profileSucceeded = true;
  } catch (error) {
    profileSucceeded = false;
    const currentStatus = status as StreamStatus;
    if (currentStatus === "live" || sessionToken !== tokenAtStart) {
      return;
    }
    if (
      error instanceof KiteApiError &&
      (error.code === "notLoggedIn" || error.code === "tokenExpired")
    ) {
      loginNeeded = true;
      wanted = false;
      closeCurrent();
      clearTimers();
      setStatus(getDesired().size ? "loginNeeded" : "idle");
    }
  } finally {
    if (profileGeneration === generation) {
      profileRunningGeneration = -1;
    }
  }
}

function startLiveness(): void {
  if (livenessTimer) {
    clearTimeout(livenessTimer);
  }
  livenessTimer = setTimeout(() => {
    if (attempt) {
      closeAttempt(attempt);
      failed(attempt);
    }
  }, 10_000);
}

function resetLiveness(): void {
  if (livenessTimer) {
    clearTimeout(livenessTimer);
  }
  startLiveness();
}

function sendPlan(
  socket: WebSocket,
  plan: ReturnType<typeof difference>,
): void {
  if (plan.unsubscribe.length) {
    socket.send(JSON.stringify({ a: "unsubscribe", v: plan.unsubscribe }));
  }
  if (plan.subscribe.length) {
    socket.send(JSON.stringify({ a: "subscribe", v: plan.subscribe }));
  }
  for (const item of plan.mode) {
    socket.send(JSON.stringify({ a: "mode", v: [item.mode, item.tokens] }));
  }
}

function closeCurrent(): void {
  closeAttempt(attempt);
  attempt = undefined;
}

function clearTimers(): void {
  if (retryTimer) clearTimeout(retryTimer);
  if (livenessTimer) clearTimeout(livenessTimer);
  if (idleTimer) clearTimeout(idleTimer);
  if (groupTimer) clearTimeout(groupTimer);
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (stableTimer) clearTimeout(stableTimer);
  retryTimer = undefined;
  livenessTimer = undefined;
  idleTimer = undefined;
  groupTimer = undefined;
  keepAliveTimer = undefined;
  stableTimer = undefined;
}

function setStatus(value: StreamStatus): void {
  if (status === value) {
    return;
  }
  status = value;
  for (const callback of Array.from(statusCallbacks)) {
    try {
      callback(value);
    } catch {
      // One callback failure does not stop others.
    }
  }
  syncKeepAlive();
}

function syncKeepAlive(): void {
  const shouldRun =
    desiredCache.size > 0 &&
    status !== "live" &&
    status !== "idle" &&
    status !== "loginNeeded" &&
    !replaying;
  if (shouldRun && !keepAliveTimer) {
    keepAliveTimer = setInterval(() => {
      void chrome.runtime.getPlatformInfo().catch(() => undefined);
    }, 20_000);
  } else if (!shouldRun && keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
  }
}
