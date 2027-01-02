import { act, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode, Tick } from "../types/stream";
import { PageRequestError } from "./errors";

const { client, tickStore } = vi.hoisted(() => ({
  client: {
    request: vi.fn(),
    setSubscriptions: vi.fn(),
    onTicks: vi.fn(),
    onStatus: vi.fn(),
    onSubscribeError: vi.fn(),
    getStatus: vi.fn(),
    getSubscribeError: vi.fn(),
  },
  tickStore: {
    use: vi.fn(),
    getTick: vi.fn(),
    getStatus: vi.fn(),
    getSubscribeError: vi.fn(),
    onStatus: vi.fn(),
    onSubscribeError: vi.fn(),
    statusListener: undefined as (() => void) | undefined,
    errorListener: undefined as (() => void) | undefined,
  },
}));

vi.mock("./index", () => ({ client, tickStore }));

import { useKiteStatus, useRequest, useTick, useTicks } from "./hooks";

beforeEach(() => {
  client.request.mockReset();
  tickStore.use.mockReset();
  tickStore.getTick.mockReset();
  tickStore.getStatus.mockReset();
  tickStore.getSubscribeError.mockReset();
  tickStore.onStatus.mockReset();
  tickStore.onSubscribeError.mockReset();
  tickStore.use.mockImplementation((...args: unknown[]) => {
    void args;
    return () => undefined;
  });
  tickStore.getTick.mockReturnValue(undefined);
  tickStore.getStatus.mockReturnValue("idle");
  tickStore.getSubscribeError.mockReturnValue(undefined);
  tickStore.onStatus.mockImplementation((listener: () => void) => {
    tickStore.statusListener = listener;
    return () => undefined;
  });
  tickStore.onSubscribeError.mockImplementation((listener: () => void) => {
    tickStore.errorListener = listener;
    return () => undefined;
  });
});

describe("hooks", () => {
  it("useTick re-renders only components for the changed token", () => {
    const listeners = new Map<number, (tick: Tick | undefined) => void>();
    const renders = Array.from({ length: 50 }, () => vi.fn());
    tickStore.use.mockImplementation(
      (
        token: number,
        _mode: Mode,
        listener: (tick: Tick | undefined) => void,
      ) => {
        listeners.set(token, listener);
        return () => undefined;
      },
    );
    let tick1: Tick = { token: 1, ltp: 10, receivedAt: 1 };
    tickStore.getTick.mockImplementation((token: number) =>
      token === 1 ? tick1 : undefined,
    );
    function Component({ token }: { token: number }) {
      const tick = useTick(token, "ltp");
      renders[token - 1]!();
      return <span>{tick?.ltp ?? "-"}</span>;
    }
    render(
      <>
        {Array.from({ length: 50 }, (_, index) => (
          <Component key={index} token={index + 1} />
        ))}
      </>,
    );
    renders.forEach((render) => render.mockClear());
    tick1 = { token: 1, ltp: 11, receivedAt: 2 };
    act(() => listeners.get(1)?.(tick1));
    expect(renders[0]).toHaveBeenCalled();
    expect(renders.slice(1).every((render) => !render.mock.calls.length)).toBe(
      true,
    );
  });

  it("useTicks with a new equal array does not loop or subscribe again", () => {
    const releases = vi.fn();
    tickStore.use.mockImplementation(() => releases);
    function Component() {
      const map = useTicks([{ token: 1, mode: "ltp" }]);
      return <span>{map.size}</span>;
    }
    const { rerender } = render(<Component />);
    rerender(<Component />);
    expect(tickStore.use).toHaveBeenCalledTimes(1);
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("useRequest loading, data and error", async () => {
    let resolve!: (value: { version: string }) => void;
    client.request.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    function Component() {
      const result = useRequest("ping", null);
      return <span>{result.loading ? "loading" : result.data?.version}</span>;
    }
    render(<Component />);
    expect(screen.getByText("loading")).toBeInTheDocument();
    await act(async () => undefined);
    await act(async () => resolve({ version: "1" }));
    expect(screen.getByText("1")).toBeInTheDocument();
    client.request.mockRejectedValueOnce(
      new PageRequestError("denied", "Denied.", false),
    );
    function ErrorComponent() {
      const result = useRequest("ping", null);
      return <span>{result.error?.code ?? "none"}</span>;
    }
    render(<ErrorComponent />);
    expect(await screen.findByText("denied")).toBeInTheDocument();
  });

  it("useRequest retry sets loading and clears error", async () => {
    client.request
      .mockRejectedValueOnce(new PageRequestError("denied", "Denied.", false))
      .mockResolvedValueOnce({ version: "1" });
    function Component() {
      const result = useRequest("ping", null);
      return (
        <>
          <span>
            {result.loading ? "loading" : (result.error?.code ?? "ok")}
          </span>
          <button onClick={result.retry}>retry</button>
        </>
      );
    }
    render(<Component />);
    expect(await screen.findByText("denied")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "retry" }));
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(await screen.findByText("ok")).toBeInTheDocument();
  });

  it("useRequest payload change ignores old payload result", async () => {
    let resolveOld!: (value: { version: string }) => void;
    client.request
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({ version: "new" });
    function Component({ payload }: { payload: unknown }) {
      const result = useRequest("ping", payload as never);
      return <span>{result.data?.version ?? "none"}</span>;
    }
    const { rerender } = render(<Component payload={null} />);
    rerender(<Component payload="changed" />);
    await screen.findByText("new");
    await act(async () => resolveOld({ version: "old" }));
    expect(screen.getByText("new")).toBeInTheDocument();
  });

  it("useRequest unmount aborts", async () => {
    client.request.mockImplementation((...args: unknown[]) => {
      void args;
      return new Promise(() => undefined);
    });
    function Component() {
      useRequest("ping", null);
      return null;
    }
    const { unmount } = render(<Component />);
    await act(async () => undefined);
    const signal = client.request.mock.calls[0]?.[2]?.signal as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it("useRequest Strict Mode ends loading", async () => {
    client.request.mockResolvedValue({ version: "1" });
    function Component() {
      const result = useRequest("ping", null);
      return <span>{result.loading ? "loading" : result.data?.version}</span>;
    }
    render(
      <StrictMode>
        <Component />
      </StrictMode>,
    );
    expect(await screen.findByText("1")).toBeInTheDocument();
    expect(client.request).toHaveBeenCalledTimes(2);
  });

  it("useRequest connection lost shows error", async () => {
    client.request.mockRejectedValue(
      new PageRequestError("connectionLost", "Connection lost.", false),
    );
    function Component() {
      const result = useRequest("ping", null);
      return <span>{result.error?.code ?? "none"}</span>;
    }
    render(<Component />);
    expect(await screen.findByText("connectionLost")).toBeInTheDocument();
  });

  it("useKiteStatus first value, change and expiry", async () => {
    vi.useFakeTimers({ now: 1_000 });
    let changed:
      | ((
          changes: Record<string, chrome.storage.StorageChange>,
          area: string,
        ) => void)
      | undefined;
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async () => ({
            kiteStatus: {
              state: "connected",
              userId: "u",
              expiresAt: 2_000,
            },
          })),
        },
        onChanged: {
          addListener: (listener: typeof changed) => {
            changed = listener;
          },
          removeListener: vi.fn(),
        },
      },
    });
    function Component() {
      const status = useKiteStatus();
      return <span>{status?.state ?? "none"}</span>;
    }
    render(<Component />);
    await act(async () => undefined);
    expect(screen.getByText("connected")).toBeInTheDocument();
    act(() =>
      changed?.(
        {
          kiteStatus: {
            oldValue: undefined,
            newValue: { state: "noKeys" },
          },
        },
        "session",
      ),
    );
    expect(screen.getByText("noKeys")).toBeInTheDocument();
    changed?.(
      {
        kiteStatus: {
          oldValue: undefined,
          newValue: {
            state: "connected",
            userId: "u",
            expiresAt: 1_500,
          },
        },
      },
      "session",
    );
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText("loginNeeded")).toBeInTheDocument();
  });

  it("rejects wrong useRequest names and inputs", () => {
    if (Math.random() < 0) {
      // @ts-expect-error wrong name
      useRequest("wrong", null);
      // @ts-expect-error wrong input
      useRequest("ping", "wrong");
    }
  });
});
