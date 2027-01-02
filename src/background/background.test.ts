import { beforeEach, describe, expect, it, vi } from "vitest";

type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => void | boolean;

let listener: MessageListener | undefined;
const setAccessLevel = vi.fn(() => Promise.resolve());

beforeEach(() => {
  listener = undefined;
  vi.resetModules();
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test",
      getManifest: () => ({ version: "0.1.0" }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: {
        addListener: (addedListener: MessageListener) => {
          listener = addedListener;
        },
      },
      onConnect: {
        addListener: vi.fn(),
      },
    },
    storage: {
      local: {
        setAccessLevel,
      },
      onChanged: {
        addListener: vi.fn(),
      },
      session: {
        remove: vi.fn(),
      },
    },
    tabs: {
      onUpdated: {
        addListener: vi.fn(),
      },
      onRemoved: {
        addListener: vi.fn(),
      },
    },
  });
  setAccessLevel.mockClear();
});

describe("background worker", () => {
  it("requests trusted-context storage access at worker start", async () => {
    await import("./background");
    expect(setAccessLevel).toHaveBeenCalledWith({
      accessLevel: "TRUSTED_CONTEXTS",
    });
  });
  it("responds to PING with PONG and the manifest version", async () => {
    await import("./background");
    const sendResponse = vi.fn();

    listener?.(
      { type: "PING" },
      { id: "test" } as chrome.runtime.MessageSender,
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
