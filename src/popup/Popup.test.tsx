import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Popup } from "./Popup";

const sendMessage = vi.fn();

beforeEach(() => {
  vi.stubGlobal("chrome", {
    runtime: {
      getManifest: () => ({ name: "LakshmiMaa", version: "0.1.0" }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      openOptionsPage: vi.fn(),
      sendMessage,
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
});

describe("Popup", () => {
  it("shows loading while waiting for the worker", () => {
    sendMessage.mockImplementation(() => new Promise(() => undefined));
    render(<Popup />);

    expect(screen.getByText("Checking worker…")).toBeInTheDocument();
  });

  it("shows Worker ready after PONG", async () => {
    sendMessage.mockResolvedValue({ type: "PONG", version: "0.1.0" });
    render(<Popup />);

    expect(await screen.findByText("Worker ready")).toBeInTheDocument();
  });

  it("shows error after no reply in two seconds", async () => {
    vi.useFakeTimers();
    sendMessage.mockImplementation(() => new Promise(() => undefined));
    render(<Popup />);

    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });

    expect(screen.getByText("Worker unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("shows error when messaging fails and Retry requests again", async () => {
    let pingCalls = 0;
    sendMessage.mockImplementation((request: { type: string }) => {
      if (request.type === "KITE_GET_STATUS") {
        return Promise.resolve({
          type: "KITE_STATUS",
          status: { state: "noKeys" },
        });
      }
      pingCalls += 1;
      if (pingCalls === 1) {
        return Promise.reject(new Error("No receiver"));
      }
      return Promise.resolve({ type: "PONG", version: "0.1.0" });
    });
    render(<Popup />);

    expect(await screen.findByText("Worker unavailable")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Worker ready")).toBeInTheDocument();
    expect(
      sendMessage.mock.calls.filter(
        ([request]) => (request as { type: string }).type === "PING",
      ),
    ).toHaveLength(2);
  });
});
