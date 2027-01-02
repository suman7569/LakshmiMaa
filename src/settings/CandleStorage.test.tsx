import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  request: vi.fn(),
  useRequest: vi.fn(),
}));
vi.mock("../shared/client", () => client);

import { CandleStorage } from "./CandleStorage";

const retry = vi.fn();
function show(view: object) {
  client.useRequest.mockReturnValue({
    data: undefined,
    error: undefined,
    loading: false,
    retry,
    ...view,
  });
}

beforeEach(() => {
  retry.mockReset();
  client.request.mockReset().mockResolvedValue(null);
  show({ data: { bytes: 13 * 1024 * 1024, instruments: 4 } });
});

describe("CandleStorage", () => {
  it("shows the size and clears only after a confirmation", async () => {
    render(<CandleStorage />);
    expect(
      screen.getByText("About 13.0 MB for 4 instruments."),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Clear saved candles" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep candles" }));
    expect(client.request).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear saved candles" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear candles" }));
    await screen.findByText("Saved candles were cleared.");
    expect(client.request).toHaveBeenCalledExactlyOnceWith(
      "clearCandles",
      null,
    );
    expect(retry).toHaveBeenCalledOnce();
  });

  it("explains a failed clear and keeps the confirmation open", async () => {
    client.request.mockRejectedValueOnce(new Error("raw error"));
    render(<CandleStorage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Clear saved candles" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear candles" }));
    await screen.findByText(
      "Could not clear the saved candles. Please try again.",
    );
    expect(document.body.innerHTML).not.toContain("raw error");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Clear candles" }),
      ).toBeEnabled(),
    );
  });

  it("has nothing to clear when no candles are saved", () => {
    show({ data: { bytes: 0, instruments: 0 } });
    render(<CandleStorage />);
    expect(screen.getByText("No candles are saved.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear saved candles" }),
    ).toBeDisabled();
  });

  it("offers another try when the size cannot be read", () => {
    show({ error: new Error("raw error") });
    render(<CandleStorage />);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
