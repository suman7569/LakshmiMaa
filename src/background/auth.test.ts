import { beforeEach, describe, expect, it, vi } from "vitest";

const localStorage: Record<string, unknown> = {};
const sessionStorage: Record<string, unknown> = {};
const create = vi.fn();
const update = vi.fn();
const get = vi.fn();
const localGet = vi.fn(async (key: string) =>
  Object.hasOwn(localStorage, key) ? { [key]: localStorage[key] } : {},
);
const localSet = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(localStorage, items);
});
const localRemove = vi.fn(async (key: string | string[]) => {
  for (const item of Array.isArray(key) ? key : [key]) {
    delete localStorage[item];
  }
});
const sessionGet = vi.fn(async (key: string) =>
  Object.hasOwn(sessionStorage, key) ? { [key]: sessionStorage[key] } : {},
);
const sessionSet = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(sessionStorage, items);
});
const sessionRemove = vi.fn(async (key: string | string[]) => {
  for (const item of Array.isArray(key) ? key : [key]) {
    delete sessionStorage[item];
  }
});

beforeEach(() => {
  vi.resetModules();
  for (const key of Object.keys(localStorage)) {
    delete localStorage[key];
  }
  for (const key of Object.keys(sessionStorage)) {
    delete sessionStorage[key];
  }
  create.mockReset();
  update.mockReset();
  get.mockReset();
  localGet.mockClear();
  localSet.mockClear();
  localRemove.mockClear();
  sessionGet.mockClear();
  sessionSet.mockClear();
  sessionRemove.mockClear();
  localStorage.kiteKeys = {
    apiKey: "testkey12345678",
    apiSecret: "testsecret12345678",
  };
  create.mockResolvedValue({ id: 42 });
  get.mockResolvedValue({ id: 42 });
  update.mockResolvedValue({ id: 42 });
  vi.stubGlobal("chrome", {
    runtime: {
      id: "test-extension",
      getURL: (path: string) => `chrome-extension://test/${path}`,
    },
    storage: {
      local: {
        get: localGet,
        set: localSet,
        remove: localRemove,
      },
      session: {
        get: sessionGet,
        set: sessionSet,
        remove: sessionRemove,
      },
    },
    tabs: {
      create,
      update,
      get,
    },
  });
  vi.stubGlobal("crypto", globalThis.crypto);
});

describe("Kite auth", () => {
  it("opens one login tab for a double click and encodes state once", async () => {
    const auth = await import("./auth");
    await Promise.all([auth.startLogin(), auth.startLogin()]);
    expect(create).toHaveBeenCalledTimes(1);
    const rawUrl = create.mock.calls[0]?.[0]?.url as string;
    const url = new URL(rawUrl);
    const params = url.searchParams.get("redirect_params");
    expect(params).toMatch(/^state=[A-Fa-f0-9]{32}$/u);
    expect(rawUrl).toContain("redirect_params=state%3D");
    expect(rawUrl).not.toContain("%25");
    expect(url.searchParams.get("api_key")).toBe("testkey12345678");
  });

  it("rebuilds status from a saved session", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const auth = await import("./auth");
    await expect(auth.getStatus()).resolves.toMatchObject({
      state: "connected",
      userId: "testuser",
    });
  });

  it("marks an expired session as loginNeeded expired", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() - 1,
    };
    const auth = await import("./auth");
    await expect(auth.markSessionExpired()).resolves.toBeUndefined();
    expect(sessionStorage.kiteStatus).toEqual({
      state: "loginNeeded",
      expired: true,
    });
  });

  it("clears session when logout fetch fails", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("blocked"))),
    );
    const auth = await import("./auth");
    await auth.logout();
    expect(localStorage.kiteSession).toBeUndefined();
    expect(sessionStorage.kiteStatus).toEqual({ state: "loginNeeded" });
  });
});
