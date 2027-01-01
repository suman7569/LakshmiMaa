import { beforeEach, describe, expect, it, vi } from "vitest";

type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => void | boolean;

let listener: MessageListener | undefined;

beforeEach(() => {
  listener = undefined;
  vi.resetModules();
  vi.stubGlobal("chrome", {
    runtime: {
      getManifest: () => ({ version: "0.1.0" }),
      onMessage: {
        addListener: (addedListener: MessageListener) => {
          listener = addedListener;
        },
      },
    },
  });
});

describe("background worker", () => {
  it("responds to PING with PONG and the manifest version", async () => {
    await import("./background");
    const sendResponse = vi.fn();

    listener?.(
      { type: "PING" },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );

    expect(sendResponse).toHaveBeenCalledWith({
      type: "PONG",
      version: "0.1.0",
    });
  });

  it("ignores unknown messages", async () => {
    await import("./background");
    const sendResponse = vi.fn();

    const result = listener?.(
      { type: "UNKNOWN" },
      {} as chrome.runtime.MessageSender,
      sendResponse,
    );

    expect(result).toBeUndefined();
    expect(sendResponse).not.toHaveBeenCalled();
  });
});
