import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
let Popup: typeof import("./Popup").Popup;

const sendMessage = vi.fn();
const postMessage = vi.fn();
const disconnect = vi.fn();
let messageListener: ((message: unknown) => void) | undefined;

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("chrome", {
    runtime: {
      getManifest: () => ({ name: "LakshmiMaa", version: "0.1.0" }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      openOptionsPage: vi.fn(),
      sendMessage,
      id: "test",
      connect: vi.fn(() => ({
        postMessage,
        disconnect,
        onMessage: {
          addListener: (listener: (message: unknown) => void) => {
            messageListener = listener;
          },
        },
        onDisconnect: {
          addListener: () => undefined,
        },
      })),
    },
    tabs: {
      create: vi.fn(),
    },
    storage: {
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  });
  sendMessage.mockReset();
  postMessage.mockReset();
  disconnect.mockReset();
  messageListener = undefined;
  postMessage.mockImplementation((message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "hello"
    ) {
      messageListener?.({ kind: "ready", protocol: 1 });
      messageListener?.({ kind: "streamStatus", status: "idle" });
    }
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "request"
    ) {
      messageListener?.({
        kind: "reply",
        id: (message as unknown as { id: string }).id,
        ok: true,
        data: { version: "0.1.0" },
      });
    }
  });
  const module = await import("./Popup");
  Popup = module.Popup;
});

describe("Popup", () => {
  it("shows loading while waiting for the worker", () => {
    postMessage.mockImplementation((message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "hello"
      ) {
        messageListener?.({ kind: "ready", protocol: 1 });
        messageListener?.({ kind: "streamStatus", status: "idle" });
      }
    });
    render(<Popup />);

    expect(screen.getByText("Checking worker…")).toBeInTheDocument();
  });

  it("shows Worker ready after ping", async () => {
    render(<Popup />);

    expect(await screen.findByText("Worker ready")).toBeInTheDocument();
  });

  it("shows error after no reply in two seconds", async () => {
    vi.useFakeTimers();
    postMessage.mockImplementation((message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "hello"
      ) {
        messageListener?.({ kind: "ready", protocol: 1 });
        messageListener?.({ kind: "streamStatus", status: "idle" });
      }
    });
    render(<Popup />);

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(screen.getByText("Worker unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("shows error when messaging fails and Retry requests again", async () => {
    vi.useFakeTimers();
    let pingCalls = 0;
    sendMessage.mockResolvedValue({
      type: "KITE_STATUS",
      status: { state: "noKeys" },
    });
    postMessage.mockImplementation((message: unknown) => {
      if (
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "hello"
      ) {
        messageListener?.({ kind: "ready", protocol: 1 });
        messageListener?.({ kind: "streamStatus", status: "idle" });
      }
      if (
        typeof message === "object" &&
        message !== null &&
        "kind" in message &&
        message.kind === "request"
      ) {
        pingCalls += 1;
        if (pingCalls === 1) {
          messageListener?.({
            kind: "reply",
            id: (message as unknown as { id: string }).id,
            ok: false,
            error: {
              code: "connectionLost",
              message: "Connection lost.",
              retryable: false,
            },
          });
        } else {
          messageListener?.({
            kind: "reply",
            id: (message as unknown as { id: string }).id,
            ok: true,
            data: { version: "0.1.0" },
          });
        }
      }
    });
    render(<Popup />);

    await act(async () => undefined);
    expect(screen.getByText("Worker unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await act(async () => undefined);
    expect(screen.getByText("Worker ready")).toBeInTheDocument();
    expect(pingCalls).toBeGreaterThanOrEqual(2);
  });
});
