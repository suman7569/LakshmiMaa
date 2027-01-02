import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KITE_REDIRECT_URL } from "../shared/kite/config";
import { Settings } from "./Settings";

const storage: Record<string, unknown> = {};
let changedListener:
  | ((
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => void)
  | undefined;
const set = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(storage, items);
});
const remove = vi.fn(async (keys: string | string[]) => {
  for (const key of Array.isArray(keys) ? keys : [keys]) {
    delete storage[key];
  }
});
const get = vi.fn(async (key: string) =>
  Object.hasOwn(storage, key) ? { [key]: storage[key] } : {},
);

beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key];
  }
  changedListener = undefined;
  set.mockClear();
  remove.mockClear();
  get.mockClear();
  vi.stubGlobal("chrome", {
    storage: {
      local: { get, set, remove },
      onChanged: {
        addListener: vi.fn((listener) => {
          changedListener = listener;
        }),
        removeListener: vi.fn(),
      },
    },
  });
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: vi.fn(() => Promise.resolve()),
    },
  });
});

describe("Settings", () => {
  it("has a Dashboard link to dashboard.html", async () => {
    render(<Settings />);
    await screen.findByText("Create a Kite Connect app.");
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "dashboard.html",
    );
  });

  it("saves, replaces, cancels, and deletes keys", async () => {
    render(<Settings />);
    await screen.findByText("Create a Kite Connect app.");

    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "testkey12345678" },
    });
    fireEvent.change(screen.getByLabelText("API secret"), {
      target: { value: "testsecret12345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("Saved");
    expect(screen.getAllByText("••••5678")).toHaveLength(2);
    expect(document.body.innerHTML).not.toContain("testsecret12345678");
    expect(screen.queryByLabelText("API secret")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "testkey99999999" },
    });
    fireEvent.change(screen.getByLabelText("API secret"), {
      target: { value: "testsecret99999999" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Saved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(
      screen.getByText("Delete the saved keys and Kite session?"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete keys" }));
    await screen.findByText("Create a Kite Connect app.");
    expect(remove).toHaveBeenCalledWith(["kiteKeys", "kiteSession"]);
  });

  it("keeps typed values after failed save and writes once on double Save", async () => {
    set.mockRejectedValueOnce(new Error("raw storage error"));
    render(<Settings />);
    await screen.findByText("Create a Kite Connect app.");
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "testkey12345678" },
    });
    fireEvent.change(screen.getByLabelText("API secret"), {
      target: { value: "testsecret12345678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Could not save the keys. Please try again.");
    expect(screen.getByLabelText("API secret")).toHaveValue(
      "testsecret12345678",
    );
    expect(document.body.innerHTML).not.toContain("raw storage error");

    set.mockImplementation(async (items: Record<string, unknown>) => {
      Object.assign(storage, items);
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    expect(set).toHaveBeenCalledTimes(2);
  });

  it("shows damaged data message and updates after a storage change", async () => {
    storage.kiteKeys = { apiKey: 123, apiSecret: "testsecret12345678" };
    render(<Settings />);
    await screen.findByText(
      "Saved key data was damaged. Enter the keys again.",
    );
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    changedListener?.({ kiteKeys: {} }, "local");
    await screen.findByText("Saved");
  });

  it("shows a generic error when delete fails", async () => {
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    remove.mockRejectedValueOnce(new Error("raw storage error"));
    render(<Settings />);
    await screen.findByText("Saved");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete keys" }));
    await screen.findByText("Could not delete the keys. Please try again.");
    expect(document.body.innerHTML).not.toContain("raw storage error");
  });

  it("copies the exact URL and handles a blocked clipboard", async () => {
    render(<Settings />);
    await screen.findByText("Create a Kite Connect app.");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copied");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      KITE_REDIRECT_URL,
    );

    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(
      new Error("blocked"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText(
      "Clipboard blocked. Select the redirect URL and copy it by hand.",
    );
  });

  it("clears setup form on another-tab save but keeps replace form", async () => {
    render(<Settings />);
    await screen.findByText("Create a Kite Connect app.");
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "typedkey12345678" },
    });
    fireEvent.change(screen.getByLabelText("API secret"), {
      target: { value: "typedsecret12345678" },
    });
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    changedListener?.({ kiteKeys: {} }, "local");
    await screen.findByText("Saved");
    delete storage.kiteKeys;
    changedListener?.({ kiteKeys: {} }, "local");
    await screen.findByText("Create a Kite Connect app.");
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.getByLabelText("API secret")).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    changedListener?.({ kiteKeys: {} }, "local");
    await screen.findByText("Saved");
    fireEvent.click(screen.getByRole("button", { name: "Replace" }));
    fireEvent.change(screen.getByLabelText("API key"), {
      target: { value: "replacekey12345678" },
    });
    fireEvent.change(screen.getByLabelText("API secret"), {
      target: { value: "replacesecret12345678" },
    });
    storage.kiteKeys = {
      apiKey: "testkey99999999",
      apiSecret: "testsecret99999999",
    };
    changedListener?.({ kiteKeys: {} }, "local");
    expect(screen.getByLabelText("API key")).toHaveValue("replacekey12345678");
    expect(screen.getByLabelText("API secret")).toHaveValue(
      "replacesecret12345678",
    );
  });
});
