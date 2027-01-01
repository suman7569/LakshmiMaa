import type { AppRequest, AppResponse } from "../shared/types";

void chrome.storage.local
  .setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
  .catch(() => undefined);

chrome.runtime.onMessage.addListener(
  (message: unknown, _sender, sendResponse) => {
    if (!isPing(message)) {
      return;
    }

    const response: AppResponse = {
      type: "PONG",
      version: chrome.runtime.getManifest().version,
    };
    sendResponse(response);
  },
);

function isPing(message: unknown): message is AppRequest {
  return (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "PING"
  );
}
