import { beforeEach, describe, expect, it, vi } from "vitest";

type MessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
) => void | boolean;

let listener: MessageListener | undefined;
let connectListener:
  | ((port: {
      name: string;
      sender?: { id?: string; url?: string };
      postMessage: (message: unknown) => void;
      disconnect: () => void;
      onMessage: {
        addListener: (listener: (message: unknown) => void) => void;
      };
      onDisconnect: { addListener: (listener: () => void) => void };
    }) => void)
  | undefined;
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
        addListener: (addedListener: typeof connectListener) => {
          connectListener = addedListener;
        },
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
  it("responds to ping through a page port with the manifest version", async () => {
    await import("./background");
    let messageListener: ((message: unknown) => void) | undefined;
    const messages: unknown[] = [];
    const port = {
      name: "page",
      sender: { id: "test", url: "chrome-extension://test/" },
      postMessage: (message: unknown) => messages.push(message),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (addedListener: (message: unknown) => void) => {
          messageListener = addedListener;
        },
      },
      onDisconnect: { addListener: vi.fn() },
    };
    connectListener?.(port);
    messageListener?.({ kind: "hello", protocol: 1, pageId: "page" });
    messageListener?.({
      kind: "request",
      id: "request",
      name: "ping",
      payload: null,
    });
    await vi.waitFor(() =>
      expect(messages.at(-1)).toEqual({
        kind: "reply",
        id: "request",
        ok: true,
        data: { version: "0.1.0" },
      }),
    );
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
