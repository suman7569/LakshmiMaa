import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteKiteKeys,
  getKiteKeys,
  getKiteKeysView,
  saveKiteKeys,
  validateKiteKeys,
} from "./keys";

const storage: Record<string, unknown> = {};
const get = vi.fn(async (key: string) =>
  Object.hasOwn(storage, key) ? { [key]: storage[key] } : {},
);
const set = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(storage, items);
});
const remove = vi.fn(async (keys: string | string[]) => {
  for (const key of Array.isArray(keys) ? keys : [keys]) {
    delete storage[key];
  }
});

beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key];
  }
  get.mockClear();
  set.mockClear();
  remove.mockClear();
  vi.stubGlobal("chrome", {
    storage: {
      local: { get, set, remove },
    },
  });
});

describe("Kite key validation", () => {
  it("cleans whitespace and accepts fake alphanumeric values", () => {
    const result = validateKiteKeys({
      apiKey: " testkey\t12345678 ",
      apiSecret: "testsecret\n12345678",
    });
    expect(result).toEqual({
      valid: true,
      value: {
        apiKey: "testkey12345678",
        apiSecret: "testsecret12345678",
      },
    });
  });

  it.each([
    ["empty key", "", "testsecret12345678"],
    ["symbols", "test-key!", "testsecret12345678"],
    ["too short", "short", "testsecret12345678"],
    ["too long", "a".repeat(65), "testsecret12345678"],
    ["same", "testkey12345678", "testkey12345678"],
  ])("rejects %s", (_label, apiKey, apiSecret) => {
    const result = validateKiteKeys({ apiKey, apiSecret });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      if (apiKey) {
        expect(JSON.stringify(result)).not.toContain(apiKey);
      }
      if (apiSecret) {
        expect(JSON.stringify(result)).not.toContain(apiSecret);
      }
    }
  });

  it("rejects empty secret and too-long secret", () => {
    expect(
      validateKiteKeys({
        apiKey: "testkey12345678",
        apiSecret: "",
      }).valid,
    ).toBe(false);
    expect(
      validateKiteKeys({
        apiKey: "testkey12345678",
        apiSecret: "a".repeat(65),
      }).valid,
    ).toBe(false);
  });
});

describe("Kite key storage", () => {
  it("removes the session only when a value changes", async () => {
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    storage.kiteSession = { accessToken: "old" };

    await saveKiteKeys({
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    });
    expect(remove).not.toHaveBeenCalledWith("kiteSession");

    await saveKiteKeys({
      apiKey: "testkey12345678",
      apiSecret: "testsecret99999999",
    });
    expect(remove).toHaveBeenCalledWith("kiteSession");
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(
      set.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it("removes keys and session together on delete", async () => {
    await deleteKiteKeys();
    expect(remove).toHaveBeenCalledWith(["kiteKeys", "kiteSession"]);
  });

  it("returns null and damaged view for damaged stored data", async () => {
    storage.kiteKeys = { apiKey: 123, apiSecret: "testsecret12345678" };
    await expect(getKiteKeys()).resolves.toBeNull();
    await expect(getKiteKeysView()).resolves.toEqual({
      saved: false,
      damaged: true,
    });
  });

  it("treats invalid stored key formats or equal keys as damaged", async () => {
    storage.kiteKeys = {
      apiKey: "test-key!",
      apiSecret: "testsecret12345678",
    };
    await expect(getKiteKeys()).resolves.toBeNull();
    await expect(getKiteKeysView()).resolves.toEqual({
      saved: false,
      damaged: true,
    });
    storage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testkey12345678",
    };
    await expect(getKiteKeys()).resolves.toBeNull();
  });

  it("returns no keys for absent data", async () => {
    await expect(getKiteKeys()).resolves.toBeNull();
    await expect(getKiteKeysView()).resolves.toEqual({ saved: false });
  });
});
