import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KiteStatusPanel } from "./KiteStatusPanel";

const sendMessage = vi.fn();

beforeEach(() => {
  sendMessage.mockReset();
  vi.stubGlobal("chrome", {
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage,
    },
    storage: {
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  });
});

describe("KiteStatusPanel", () => {
  it("shows connecting message and Open Kite tab button", async () => {
    sendMessage.mockImplementation((request: { type: string }) =>
      Promise.resolve(
        request.type === "KITE_GET_STATUS"
          ? {
              type: "KITE_STATUS",
              status: { state: "connecting" },
            }
          : { type: "KITE_ACTION_DONE" },
      ),
    );
    render(<KiteStatusPanel />);
    await screen.findByText(
      "If Kite says the API key is invalid, close that tab and check your key in Settings.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Kite tab" }));
    expect(sendMessage).toHaveBeenCalledWith({ type: "KITE_LOGIN" });
  });
});
