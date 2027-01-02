import { beforeEach, describe, expect, it, vi } from "vitest";

const localStorage: Record<string, unknown> = {};
const sessionStorage: Record<string, unknown> = {};
const create = vi.fn();
const update = vi.fn();
const get = vi.fn();
const windowsUpdate = vi.fn();
const localGet = vi.fn(async (key: string) =>
  Object.hasOwn(localStorage, key) ? { [key]: localStorage[key] } : {},
);
const localSet = vi.fn(async (items: Record<string, unknown>) => {
  Object.assign(localStorage, items);
});

describe("Kite auth setup", () => {
  it("late old-token end keeps a new session", async () => {
    localStorage.kiteSession = {
      accessToken: "newtoken",
      userId: "newuser",
      createdAt: 2,
      expiresAt: Date.now() + 60_000,
    };
    const auth = await import("./auth");
    await auth.endSessionIfToken("oldtoken");
    expect(
      (localStorage.kiteSession as { accessToken: string }).accessToken,
    ).toBe("newtoken");
  });

  it("expired getApiSession keeps a new login saved during status change", async () => {
    localStorage.kiteSession = {
      accessToken: "oldtoken",
      userId: "olduser",
      createdAt: 1,
      expiresAt: Date.now() - 1,
    };
    sessionSet.mockImplementationOnce(
      async (items: Record<string, unknown>) => {
        Object.assign(sessionStorage, items);
        localStorage.kiteSession = {
          accessToken: "newtoken",
          userId: "newuser",
          createdAt: 2,
          expiresAt: Date.now() + 60_000,
        };
      },
    );
    const auth = await import("./auth");
    await expect(auth.getApiSession("profile")).rejects.toMatchObject({
      code: "tokenExpired",
    });
    expect(
      (localStorage.kiteSession as { accessToken: string }).accessToken,
    ).toBe("newtoken");
  });

  it("five parallel expired calls cause one status change", async () => {
    localStorage.kiteSession = {
      accessToken: "oldtoken",
      userId: "olduser",
      createdAt: 1,
      expiresAt: Date.now() - 1,
    };
    const auth = await import("./auth");
    await Promise.all(
      Array.from({ length: 5 }, () =>
        auth.getApiSession("profile").catch(() => undefined),
      ),
    );
    expect(
      sessionSet.mock.calls.filter(
        ([items]) =>
          (items as Record<string, unknown>).kiteStatus !== undefined,
      ),
    ).toHaveLength(1);
  });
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
    windows: {
      update: windowsUpdate,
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
    sessionStorage.kitePermissionBlocks = ["profile"];
    delete sessionStorage.pendingLogin;
    await auth.startLogin();
    expect(sessionStorage.kitePermissionBlocks).toBeUndefined();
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

  it("recomputes status after keys save, replace, delete and expiry", async () => {
    const auth = await import("./auth");
    sessionStorage.kiteStatus = { state: "noKeys" };
    await expect(auth.getStatus()).resolves.toEqual({
      state: "loginNeeded",
    });
    sessionStorage.kiteStatus = {
      state: "connected",
      userId: "testuser",
      expiresAt: Date.now() + 60_000,
    };
    delete localStorage.kiteSession;
    await expect(auth.getStatus()).resolves.toEqual({
      state: "loginNeeded",
    });
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    await expect(auth.getStatus()).resolves.toMatchObject({
      state: "connected",
      userId: "testuser",
    });
    delete localStorage.kiteKeys;
    await expect(auth.getStatus()).resolves.toEqual({ state: "noKeys" });
    localStorage.kiteKeys = {
      apiKey: "testkey12345678",
      apiSecret: "testsecret12345678",
    };
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() - 1,
    };
    await expect(auth.getStatus()).resolves.toEqual({
      state: "loginNeeded",
      expired: true,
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

  it("ends an expired stored session and gives tokenExpired without network", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() - 1,
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await import("./auth");
    const client = await import("./kite/client");
    await expect(client.getProfile()).rejects.toMatchObject({
      code: "tokenExpired",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.kiteSession).toBeUndefined();
    expect(sessionStorage.kiteStatus).toEqual({
      state: "loginNeeded",
      expired: true,
    });
  });

  it("ends only the matching token once", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    };
    const auth = await import("./auth");
    await Promise.all([
      auth.endSessionIfToken("testtoken"),
      auth.endSessionIfToken("testtoken"),
      auth.endSessionIfToken("testtoken"),
      auth.endSessionIfToken("testtoken"),
      auth.endSessionIfToken("testtoken"),
    ]);
    expect(localStorage.kiteSession).toBeUndefined();
    expect(sessionStorage.kiteStatus).toEqual({
      state: "loginNeeded",
      expired: true,
    });

    localStorage.kiteSession = {
      accessToken: "newtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    };
    await auth.endSessionIfToken("oldtoken");
    expect(
      (localStorage.kiteSession as { accessToken: string }).accessToken,
    ).toBe("newtoken");
  });

  it("queues ending a session behind another auth task", async () => {
    localStorage.kiteSession = {
      accessToken: "testtoken",
      userId: "testuser",
      createdAt: 1,
      expiresAt: Date.now() + 60_000,
    };
    let resolveCreate: ((value: { id: number }) => void) | undefined;
    create.mockImplementation(
      () =>
        new Promise<{ id: number }>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const auth = await import("./auth");
    const login = auth.startLogin();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    let ended = false;
    const ending = auth.endSessionIfToken("testtoken").then(() => {
      ended = true;
    });
    await Promise.resolve();
    expect(ended).toBe(false);
    expect(localStorage.kiteSession).toBeDefined();
    resolveCreate?.({ id: 42 });
    await login;
    await ending;
    expect(ended).toBe(true);
    expect(localStorage.kiteSession).toBeUndefined();
  });

  it("queues marking a session expired behind another auth task", async () => {
    let resolveCreate: ((value: { id: number }) => void) | undefined;
    create.mockImplementation(
      () =>
        new Promise<{ id: number }>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const auth = await import("./auth");
    const login = auth.startLogin();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    let expired = false;
    const marking = auth.markSessionExpired().then(() => {
      expired = true;
    });
    await Promise.resolve();
    expect(expired).toBe(false);
    expect(sessionStorage.kiteStatus).not.toEqual({
      state: "loginNeeded",
      expired: true,
    });
    resolveCreate?.({ id: 42 });
    await login;
    await marking;
    expect(expired).toBe(true);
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

  it("logs in from a full realistic token response and fixed checksum", async () => {
    const auth = await import("./auth");
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: "success",
          data: {
            access_token: "testtoken",
            user_id: "testuser",
            email: "fake@example.test",
            broker: "ZERODHA",
            exchanges: ["NSE", "BSE"],
            meta: { demo: true },
          },
        }),
        body: init.body,
      })),
    );
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest12345678",
    } as chrome.tabs.OnUpdatedInfo);
    const fetchCall = vi.mocked(fetch).mock.calls[0];
    expect(fetchCall?.[1]?.body?.toString()).toContain(
      "checksum=47d6146b107e17a1cbce40772d17a8029dd1eabda835a1378aa5f71b13b616a2",
    );
    expect(localStorage.kiteSession).toMatchObject({
      accessToken: "testtoken",
      userId: "testuser",
    });
    expect(sessionStorage.kiteStatus).toMatchObject({
      state: "connected",
      userId: "testuser",
    });
  });

  it("maps wrong state, missing state, another tab, timeout and closed tab", async () => {
    const auth = await import("./auth");
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?state=wrong&status=success&request_token=testrequest",
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "stateMismatch",
    });
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?status=success&request_token=testrequest",
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "stateMismatch",
    });
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    await auth.handleTabUpdated(99, {
      url: "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest",
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.pendingLogin).toBeDefined();
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/wrong/path?state=teststate&status=success&request_token=testrequest",
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.pendingLogin).toBeDefined();
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now() - 300_001,
    };
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest",
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "timeout",
    });
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    await auth.handleTabRemoved(42);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "cancelled",
    });
  });

  it("exchanges a repeated redirect once and maps wrong secret and network", async () => {
    const auth = await import("./auth");
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: { access_token: "testtoken", user_id: "testuser" },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const redirect =
      "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest12345678";
    await auth.handleTabUpdated(42, {
      url: redirect,
    } as chrome.tabs.OnUpdatedInfo);
    await auth.handleTabUpdated(42, {
      url: redirect,
    } as chrome.tabs.OnUpdatedInfo);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({
          error_type: "TokenException",
          message: "checksum mismatch",
        }),
      })),
    );
    await auth.handleTabUpdated(42, {
      url: redirect,
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "wrongSecret",
    });

    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("blocked"))),
    );
    await auth.handleTabUpdated(42, {
      url: redirect,
    } as chrome.tabs.OnUpdatedInfo);
    expect(sessionStorage.kiteStatus).toEqual({
      state: "error",
      code: "network",
    });
  });

  it("maps token exchange body read failures to network", async () => {
    const auth = await import("./auth");
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    const redirect =
      "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest12345678";
    for (const error of [
      new DOMException("Aborted", "AbortError"),
      new TypeError("connection lost"),
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          status: 200,
          json: async () => Promise.reject(error),
        })),
      );
      sessionStorage.pendingLogin = {
        tabId: 42,
        state: "teststate",
        startedAt: Date.now(),
      };
      await auth.handleTabUpdated(42, {
        url: redirect,
      } as chrome.tabs.OnUpdatedInfo);
      expect(sessionStorage.kiteStatus).toEqual({
        state: "error",
        code: "network",
      });
    }
  });

  it("rebuilds status after worker reload and keeps pending login", async () => {
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    vi.resetModules();
    const auth = await import("./auth");
    await expect(auth.getStatus()).resolves.toEqual({
      state: "connecting",
    });
  });

  it("completes redirect after worker reload", async () => {
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    vi.resetModules();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: { access_token: "testtoken", user_id: "testuser" },
        }),
      })),
    );
    const auth = await import("./auth");
    await auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest12345678",
    } as chrome.tabs.OnUpdatedInfo);
    expect(localStorage.kiteSession).toMatchObject({
      accessToken: "testtoken",
      userId: "testuser",
    });
  });

  it("discards exchange result when keys change during login", async () => {
    const auth = await import("./auth");
    sessionStorage.pendingLogin = {
      tabId: 42,
      state: "teststate",
      startedAt: Date.now(),
    };
    let resolveFetch:
      | ((value: {
          ok: boolean;
          status: number;
          json: () => Promise<unknown>;
        }) => void)
      | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise<{
          ok: boolean;
          status: number;
          json: () => Promise<unknown>;
        }>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const redirectPromise = auth.handleTabUpdated(42, {
      url: "http://127.0.0.1:5210/kite/callback?state=teststate&status=success&request_token=testrequest12345678",
    } as chrome.tabs.OnUpdatedInfo);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    auth.discardExchange();
    resolveFetch?.({
      ok: true,
      status: 200,
      json: async () => ({
        data: { access_token: "testtoken", user_id: "testuser" },
      }),
    });
    await redirectPromise;
    expect(localStorage.kiteSession).toBeUndefined();
    expect(sessionStorage.kiteStatus).toEqual({ state: "loginNeeded" });
  });
});
