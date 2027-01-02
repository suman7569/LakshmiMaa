import { beforeEach, describe, expect, it, vi } from "vitest";

const openDBMock = vi.hoisted(() => vi.fn());
vi.mock("idb", () => ({ openDB: openDBMock }));
const clientMocks = vi.hoisted(() => ({
  getInstrumentsCsv: vi.fn(),
}));
vi.mock("../kite/client", () => clientMocks);
const authMocks = vi.hoisted(() => ({
  getApiSession: vi.fn(),
}));
vi.mock("../auth", () => authMocks);

beforeEach(() => {
  vi.resetModules();
  openDBMock.mockReset();
  clientMocks.getInstrumentsCsv.mockReset();
  authMocks.getApiSession.mockReset();
  authMocks.getApiSession.mockResolvedValue(null);
  clientMocks.getInstrumentsCsv.mockRejectedValue(new Error("not logged in"));
});

describe("instrument never throw", () => {
  it("open failure returns storage and next call opens again", async () => {
    openDBMock.mockRejectedValueOnce(new Error("open failed"));
    openDBMock.mockResolvedValueOnce({
      get: vi.fn(async () => undefined),
      close: vi.fn(),
    });
    const loader = await import("./loader");
    await expect(loader.ensureInstruments(["NSE"])).resolves.toMatchObject([
      { state: "error", problem: "storage" },
    ]);
    await loader.ensureInstruments(["NSE"]);
    expect(openDBMock).toHaveBeenCalledTimes(2);
  });

  it("unexpected close drops the connection", async () => {
    let closeListener: (() => void) | undefined;
    openDBMock.mockResolvedValueOnce({
      get: vi.fn(async () => undefined),
      close: vi.fn(),
      addEventListener: vi.fn((_type: string, listener: () => void) => {
        closeListener = listener;
      }),
    });
    openDBMock.mockResolvedValueOnce({
      get: vi.fn(async () => undefined),
      close: vi.fn(),
      addEventListener: vi.fn(),
    });
    const loader = await import("./loader");
    await loader.ensureInstruments(["NSE"]);
    closeListener?.();
    await loader.ensureInstruments(["NSE"]);
    expect(openDBMock).toHaveBeenCalledTimes(2);
  });
});
