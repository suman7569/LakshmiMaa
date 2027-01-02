import type { AppRequest, AppResponse } from "../shared/types";
import * as kiteClient from "./kite/client";
import * as instruments from "./instruments";
import {
  discardExchange,
  getStatus,
  handleTabRemoved,
  handleTabUpdated,
  logout,
  startLogin,
} from "./auth";

void chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch(() => undefined);

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      return;
    }
    if (isPing(message)) {
      const response: AppResponse = {
        type: "PONG",
        version: chrome.runtime.getManifest().version,
      };
      sendResponse(response);
      return;
    }
    if (!isAppRequest(message)) {
      return;
    }
    void handleRequest(message)
      .then(sendResponse)
      .catch(() =>
        sendResponse(
          message.type === "KITE_GET_STATUS"
            ? {
                type: "KITE_STATUS",
                status: { state: "error", code: "unknown" },
              }
            : { type: "KITE_ACTION_DONE" },
        ),
      );
    return true;
  },
);

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  void handleTabUpdated(tabId, changeInfo);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void handleTabRemoved(tabId);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && "kiteKeys" in changes) {
    discardExchange();
    void chrome.storage.session.remove("pendingLogin");
    void getStatus();
  }
  if (areaName === "local" && "kiteSession" in changes) {
    void getStatus();
  }
});

if (import.meta.env.MODE === "development") {
  const debugGlobal = globalThis as typeof globalThis & {
    kiteDebug?: typeof kiteClient;
    instrumentsDebug?: typeof instruments;
  };
  debugGlobal.kiteDebug = {
    getProfile: kiteClient.getProfile,
    getPositions: kiteClient.getPositions,
    getQuotes: kiteClient.getQuotes,
    getHistorical: kiteClient.getHistorical,
    getInstrumentsCsv: kiteClient.getInstrumentsCsv,
  };
  debugGlobal.instrumentsDebug = instruments;
}

function isPing(message: unknown): message is AppRequest {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "PING"
  );
}

function isAppRequest(message: unknown): message is AppRequest {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    (message.type === "KITE_LOGIN" ||
      message.type === "KITE_LOGOUT" ||
      message.type === "KITE_GET_STATUS")
  );
}

async function handleRequest(message: AppRequest): Promise<AppResponse> {
  if (message.type === "KITE_LOGIN") {
    await startLogin();
    return { type: "KITE_ACTION_DONE" };
  }
  if (message.type === "KITE_LOGOUT") {
    await logout();
    return { type: "KITE_ACTION_DONE" };
  }
  if (message.type === "KITE_GET_STATUS") {
    return { type: "KITE_STATUS", status: await getStatus() };
  }
  return { type: "PONG", version: chrome.runtime.getManifest().version };
}
