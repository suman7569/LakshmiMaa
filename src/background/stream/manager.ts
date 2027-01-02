import type { Mode, StreamStatus, Tick } from "../../shared/types/stream";
import { getProfile } from "../kite/client";
import { KiteApiError } from "../kite/errors";
import {
  closeAttempt,
  openAttempt,
  sendPlan,
  type Attempt,
} from "./connection";
import { mergeTick, parseMessage } from "./parser";
import { loadFrames, playFrames, recordBinary, stopPlaying } from "./replay";
import {
  clearSent,
  difference,
  getDesired,
  markSent,
  removeOwner as removeStoredOwner,
  setSubscriptions as storeSubscriptions,
} from "./subscriptions";

type Timer = ReturnType<typeof setTimeout>;
export type StreamStats = {
  ignored: number;
  bad: number;
  textMessages: number;
  reconnects: number;
};

const GROUP_MS = 200;
const IDLE_MS = 60_000;
const SILENCE_MS = 10_000;
const STABLE_MS = 30_000;
const KEEP_AWAKE_MS = 20_000;
const WAITS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const FAILURES_PER_CHECK = 2;
const FAILURES_FOR_ERROR = 5;

const stats: StreamStats = {
  ignored: 0,
  bad: 0,
  textMessages: 0,
  reconnects: 0,
};
const latest = new Map<number, Tick>();
const tickCallbacks = new Set<(ticks: Tick[]) => void>();
const statusCallbacks = new Set<(status: StreamStatus) => void>();

let status: StreamStatus = "idle";
// True from the first attempt until the next halt().
let active = false;
let loginNeeded = false;
let replay: "none" | "loading" | "running" = "none";
let replayCancelled = false;

// Every attempt and every stop raises this number. Older events are ignored.
let attemptNumber = 0;
let attempt: Attempt | undefined;
let attemptStartedAt = 0;
let waitIndex = 0;

// One run is a row of failed connections. Being live or a stop ends it.
let run = 0;
let failedInRow = 0;
let loginChecked = false;
let checkingRun: number | undefined;

let groupTimer: Timer | undefined;
let idleTimer: Timer | undefined;
let retryTimer: Timer | undefined;
let silenceTimer: Timer | undefined;
let stableTimer: Timer | undefined;
let keepAwakeTimer: ReturnType<typeof setInterval> | undefined;

export function setSubscriptions(
  ownerId: string,
  items: { token: number; mode: Mode }[],
): void {
  storeSubscriptions(ownerId, items);
  subscriptionsChanged();
}

export function removeOwner(ownerId: string): void {
  removeStoredOwner(ownerId);
  subscriptionsChanged();
}

export function getLatest(token: number): Tick | undefined {
  return latest.get(token);
}

export function onTicks(callback: (ticks: Tick[]) => void): () => void {
  tickCallbacks.add(callback);
  return () => {
    tickCallbacks.delete(callback);
  };
}

export function onStatus(callback: (status: StreamStatus) => void): () => void {
  statusCallbacks.add(callback);
  callSafely(callback, status);
  return () => {
    statusCallbacks.delete(callback);
  };
}

export function getStreamStats(): StreamStats {
  return { ...stats };
}

/** Call when the saved session or the keys change. */
export function sessionChanged(): void {
  loginNeeded = false;
  if (replay === "running") {
    return;
  }
  halt();
  latest.clear();
  start();
}

/** Call before logout, because logout waits for Kite before it finishes. */
export function logoutStarted(): void {
  loginNeeded = true;
  if (replay === "running") {
    return;
  }
  halt();
  latest.clear();
  showStopped();
}

export async function startReplay(
  name: string,
  options: { speed: number },
): Promise<void> {
  if (replay !== "none") {
    throw new Error("A replay is already running.");
  }
  if (!Number.isFinite(options.speed) || options.speed < 0) {
    throw new Error("Replay speed must be 0 or more.");
  }
  // The real stream keeps running until the recording is ready.
  replay = "loading";
  replayCancelled = false;
  let played = false;
  try {
    const frames = await loadFrames(name);
    if (replayCancelled) {
      return;
    }
    replay = "running";
    played = true;
    halt();
    latest.clear();
    setStatus("idle");
    await playFrames(frames, options.speed, (data, at) => {
      deliver(parseMessage(data, at).ticks);
    });
  } finally {
    replay = "none";
    if (played) {
      latest.clear();
      start();
    }
  }
}

export function stopReplay(): void {
  replayCancelled = true;
  stopPlaying();
}

function subscriptionsChanged(): void {
  if (replay === "running") {
    return;
  }
  const desired = getDesired();
  for (const token of latest.keys()) {
    if (!desired.has(token)) {
      latest.delete(token);
    }
  }
  if (loginNeeded) {
    showStopped();
    return;
  }
  groupTimer ??= setTimeout(applySubscriptions, GROUP_MS);
}

function applySubscriptions(): void {
  groupTimer = undefined;
  const wanted = getDesired().size > 0;
  if (wanted) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (!active) {
      start();
      return;
    }
  }
  if (attempt?.socket.readyState === WebSocket.OPEN) {
    sendDifferences(attempt.socket);
    if (!wanted) {
      idleTimer ??= setTimeout(closeIfIdle, IDLE_MS);
    }
  } else if (!wanted) {
    halt();
    showStopped();
  }
}

function closeIfIdle(): void {
  idleTimer = undefined;
  if (getDesired().size === 0) {
    halt();
    showStopped();
  }
}

function sendDifferences(socket: WebSocket): void {
  const desired = getDesired();
  sendPlan(socket, difference(desired));
  markSent(desired);
}

/** Connects if something is wanted and nothing stands in the way. */
function start(): void {
  if (loginNeeded || getDesired().size === 0) {
    showStopped();
    return;
  }
  active = true;
  // After loginNeeded, wait until a session is found before changing it.
  if (status !== "loginNeeded") {
    setStatus("connecting");
  }
  void connect();
}

/** Closes the socket, forgets the retry state and cancels all timers. */
function halt(): void {
  active = false;
  dropAttempt();
  endRun();
  waitIndex = 0;
  clearTimeout(groupTimer);
  clearTimeout(idleTimer);
  clearTimeout(retryTimer);
  groupTimer = undefined;
  idleTimer = undefined;
  retryTimer = undefined;
  syncKeepAwake();
}

function showStopped(): void {
  setStatus(loginNeeded && getDesired().size > 0 ? "loginNeeded" : "idle");
}

function requireLogin(): void {
  loginNeeded = true;
  halt();
  latest.clear();
  showStopped();
}

function dropAttempt(): void {
  attemptNumber += 1;
  closeAttempt(attempt);
  attempt = undefined;
  clearSent();
  clearTimeout(silenceTimer);
  clearTimeout(stableTimer);
}

function endRun(): void {
  run += 1;
  failedInRow = 0;
  loginChecked = false;
}

async function connect(): Promise<void> {
  attemptNumber += 1;
  const number = attemptNumber;
  const isCurrent = () => number === attemptNumber;
  attemptStartedAt = Date.now();
  watchSilence();
  try {
    const opened = await openAttempt(isCurrent, {
      onSession: () => {
        if (status === "loginNeeded") {
          setStatus("connecting");
        }
      },
      onOpen: (socket) => {
        sendDifferences(socket);
        watchSilence();
      },
      onMessage: (data) => {
        watchSilence();
        if (status !== "live") {
          becomeLive();
        }
        // A status callback may have stopped the stream.
        if (isCurrent()) {
          receive(data);
        }
      },
      onClose: connectionLost,
    });
    if (!isCurrent()) {
      closeAttempt(opened);
    } else if (opened) {
      attempt = opened;
    } else {
      requireLogin();
    }
  } catch (error) {
    if (!isCurrent()) {
      return;
    }
    if (isLoginError(error)) {
      requireLogin();
    } else {
      connectionLost();
    }
  }
}

function watchSilence(): void {
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(connectionLost, SILENCE_MS);
}

function becomeLive(): void {
  endRun();
  stableTimer = setTimeout(() => {
    waitIndex = 0;
  }, STABLE_MS);
  setStatus("live");
}

function connectionLost(): void {
  const wasLive = status === "live";
  dropAttempt();
  if (getDesired().size === 0) {
    halt();
    showStopped();
    return;
  }
  if (!wasLive) {
    failedInRow += 1;
    if (failedInRow % FAILURES_PER_CHECK === 0) {
      void checkLogin();
    }
  }
  // A failed attempt counts its wait from its start, so ticks return within
  // 35 seconds after the internet is back.
  const from = wasLive ? Date.now() : attemptStartedAt;
  const wait = WAITS[waitIndex]! * (0.9 + Math.random() * 0.1);
  waitIndex = Math.min(waitIndex + 1, WAITS.length - 1);
  retryTimer = setTimeout(
    () => {
      retryTimer = undefined;
      stats.reconnects += 1;
      void connect();
    },
    Math.max(0, from + wait - Date.now()),
  );
  if (status !== "error") {
    setStatus("reconnecting");
  }
  showErrorIfStuck();
}

/** The browser hides why a socket was refused, so ask Kite over HTTP. */
async function checkLogin(): Promise<void> {
  if (checkingRun === run) {
    return;
  }
  const number = run;
  checkingRun = number;
  loginChecked = false;
  try {
    await getProfile();
    if (number === run) {
      loginChecked = true;
      showErrorIfStuck();
    }
  } catch (error) {
    if (number === run && isLoginError(error)) {
      requireLogin();
    }
  } finally {
    if (checkingRun === number) {
      checkingRun = undefined;
    }
  }
}

function showErrorIfStuck(): void {
  if (loginChecked && failedInRow >= FAILURES_FOR_ERROR) {
    setStatus("error");
  }
}

function isLoginError(error: unknown): boolean {
  return (
    error instanceof KiteApiError &&
    (error.code === "notLoggedIn" || error.code === "tokenExpired")
  );
}

function receive(data: unknown): void {
  if (typeof data === "string") {
    // Orders, errors and notices. Their content is never read or kept.
    stats.textMessages += 1;
    return;
  }
  if (!(data instanceof ArrayBuffer)) {
    return;
  }
  const receivedAt = Date.now();
  recordBinary(data, receivedAt);
  const parsed = parseMessage(data, receivedAt);
  stats.ignored += parsed.ignored;
  stats.bad += parsed.bad;
  const desired = getDesired();
  deliver(parsed.ticks.filter((tick) => desired.has(tick.token)));
}

function deliver(ticks: Tick[]): void {
  if (!ticks.length) {
    return;
  }
  for (const tick of ticks) {
    latest.set(tick.token, mergeTick(latest.get(tick.token), tick));
  }
  for (const callback of Array.from(tickCallbacks)) {
    callSafely(callback, ticks);
  }
}

function setStatus(next: StreamStatus): void {
  if (status !== next) {
    status = next;
    for (const callback of Array.from(statusCallbacks)) {
      callSafely(callback, next);
    }
  }
  syncKeepAwake();
}

function callSafely<T>(callback: (value: T) => void, value: T): void {
  try {
    callback(value);
  } catch {
    // One broken callback must not stop the stream or the other callbacks.
  }
}

/** Chrome may stop a silent worker during a 30 second wait. */
function syncKeepAwake(): void {
  const needed = active && status !== "live";
  if (needed && keepAwakeTimer === undefined) {
    keepAwakeTimer = setInterval(() => {
      chrome.runtime.getPlatformInfo().catch(() => undefined);
    }, KEEP_AWAKE_MS);
  } else if (!needed) {
    clearInterval(keepAwakeTimer);
    keepAwakeTimer = undefined;
  }
}
