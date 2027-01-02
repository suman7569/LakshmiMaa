import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fake, installFakeWorker, setKiteStatus } from "../../test/fakeWorker";
import type { RequestDefinition, WorkerMessage } from "../messages";
import type { Mode, Tick } from "../types/stream";

const definitions: Record<string, RequestDefinition<unknown, unknown>> = {
  ping: { input: z.unknown(), output: null, safeToRepeat: true },
  save: { input: z.unknown(), output: null, safeToRepeat: false },
};
vi.mock("../messages", async (original) => ({
  ...(await original<typeof import("../messages")>()),
  requestDefinitions: definitions,
}));

const MINUTE = 60_000;
const ready: WorkerMessage[] = [
  { kind: "ready", protocol: 1 },
  { kind: "streamStatus", status: "live" },
];
const loginNeeded: WorkerMessage = {
  kind: "streamStatus",
  status: "loginNeeded",
};
const tick = (token: number, ltp: number, full = true): WorkerMessage => ({
  kind: "ticks",
  full,
  items: [{ token, ltp, receivedAt: ltp }],
});

let api: typeof import("./index");
// The names and inputs of the test definitions are not known to TypeScript.
let request: (
  name: string,
  payload: unknown,
  options?: { signal?: AbortSignal; timeoutMs?: number },
) => Promise<unknown>;
let useAnyRequest: (
  name: string,
  payload: unknown,
) => {
  data: unknown;
  error: { code: string } | undefined;
  loading: boolean;
  retry: () => void;
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code: string }) => error.code,
  );
const reply = (data: unknown, index = -1) => {
  const { id } = fake.last().of("request").at(index)!;
  fake.last().send({ kind: "reply", id, ok: true, data });
};

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.resetModules();
  installFakeWorker();
  api = await import("./index");
  request = api.request as typeof request;
  useAnyRequest = api.useRequest as typeof useAnyRequest;
});

afterEach(async () => {
  // Let open requests end, because window listeners of this page stay.
  cleanup();
  await vi.advanceTimersByTimeAsync(MINUTE);
  vi.useRealTimers();
});

function Price({ token, mode = "ltp" }: { token: number; mode?: Mode }) {
  const value = api.useTick(token, mode);
  return <p data-testid={`t${token}`}>{value?.ltp ?? "none"}</p>;
}
const price = (token = 1) => screen.getByTestId(`t${token}`).textContent;

describe("connection", () => {
  it("does nothing on import", async () => {
    await wait(MINUTE);
    expect(fake.ports).toHaveLength(0);
    expect(fake.storage).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends a subscription made before the worker is ready", async () => {
    void code(request("ping", null));
    render(<Price token={1} />);
    await wait(100);
    fake.last().send(...ready);
    await wait(100);
    expect(fake.ports).toHaveLength(1);
    expect(fake.last().messages[0]?.kind).toBe("hello");
    expect(fake.last().of("subscribe")).toEqual([
      { kind: "subscribe", items: [{ token: 1, mode: "ltp" }] },
    ]);
    expect(fake.last().of("request")).toHaveLength(1);
  });

  it("recovers live prices after the worker stops", async () => {
    render(<Price token={1} />);
    await wait(100);
    fake.last().send(...ready, tick(1, 10));
    await wait(20_000);
    act(() => fake.last().lose());
    expect(price()).toBe("10");
    await wait(3_000);
    expect(fake.ports).toHaveLength(2);
    expect(fake.last().of("subscribe")).toHaveLength(1);
    act(() => fake.last().send(...ready, tick(1, 12)));
    expect(price()).toBe("12");
  });

  it("does not wake the worker for an idle page", async () => {
    const result = code(request("ping", null));
    fake.last().send(...ready);
    reply({});
    expect(await result).toBe("ok");
    fake.last().lose();
    setKiteStatus({ state: "connected", userId: "u", expiresAt: 9e12 });
    await wait(10 * MINUTE);
    expect(fake.ports).toHaveLength(1);
  });

  it("stops trying when the last request ended while waiting", async () => {
    const result = code(request("ping", null, { timeoutMs: 7_000 }));
    await wait(10 * MINUTE);
    expect(await result).toBe("timeout");
    // The worker never answered: first port, then one more after 5 seconds.
    expect(fake.ports).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sleeps while a login is needed, then wakes for the login", async () => {
    render(<Price token={1} />);
    await wait(100);
    act(() => fake.last().send(...ready, loginNeeded));
    act(() => fake.last().lose());
    await wait(10 * MINUTE);
    expect(fake.ports).toHaveLength(1);
    act(() =>
      setKiteStatus({ state: "connected", userId: "u", expiresAt: 9e12 }),
    );
    await wait(100);
    expect(fake.ports).toHaveLength(2);
    expect(fake.last().of("subscribe")).toHaveLength(1);
  });

  it("connects for a new subscription while a login is needed", async () => {
    const view = render(<Price token={1} />);
    await wait(100);
    act(() => fake.last().send(...ready, loginNeeded));
    act(() => fake.last().lose());
    view.rerender(<Price token={2} />);
    await wait(100);
    expect(fake.ports).toHaveLength(2);
  });

  it("waits longer while the worker keeps failing", async () => {
    render(<Price token={1} />);
    await wait(100);
    for (let index = 0; index < 7; index += 1) {
      const count = fake.ports.length;
      // Even a worker that says ready and then crashes must not loop fast.
      act(() => fake.last().send(...ready));
      act(() => fake.last().lose());
      while (fake.ports.length === count) {
        await wait(10);
      }
    }
    const times = fake.ports.map((port) => port.connectedAt);
    const gaps = times.slice(1).map((time, index) => time - times[index]!);
    expect(gaps.slice(1).map((gap) => Math.round(gap / 50) * 50)).toEqual([
      250, 500, 1_000, 2_000, 2_000, 2_000,
    ]);
  });

  it("comes back after the back button, more than once", async () => {
    render(<Price token={1} />);
    await wait(100);
    for (let index = 0; index < 2; index += 1) {
      act(() => fake.last().lose());
      window.dispatchEvent(new Event("pagehide"));
      await wait(MINUTE);
      const count = fake.ports.length;
      const event = new Event("pageshow");
      Object.defineProperty(event, "persisted", { value: true });
      act(() => void window.dispatchEvent(event));
      await wait(100);
      expect(fake.ports).toHaveLength(count + 1);
      act(() => fake.last().send(...ready));
      await wait(10_000);
      act(() => fake.last().lose());
      await wait(3_000);
      expect(fake.ports).toHaveLength(count + 2);
    }
  });

  it("tells the page when the extension was updated", async () => {
    function Problem() {
      return <p>{api.useSubscribeError()?.message ?? "fine"}</p>;
    }
    render(
      <>
        <Price token={1} />
        <Problem />
      </>,
    );
    await wait(100);
    fake.alive = false;
    act(() => fake.last().lose());
    await wait(MINUTE);
    expect(
      screen.getByText("Extension updated. Reload this page."),
    ).toBeInTheDocument();
    expect(await code(request("ping", null))).toBe("extensionUpdated");
    expect(fake.ports).toHaveLength(1);
  });

  it("sends a visibility change made before ready", async () => {
    render(<Price token={1} />);
    await wait(100);
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(
      fake
        .last()
        .of("visibility")
        .map((item) => item.visible),
    ).toEqual([false, true]);
  });
});

describe("requests", () => {
  it("repeats a safe request once, and never an unsafe one", async () => {
    const safe = code(request("ping", null));
    const unsafe = code(request("save", null));
    const names = () =>
      fake
        .last()
        .of("request")
        .map((item) => item.name);
    expect(names()).toEqual(["ping", "save"]);
    const first = fake.last().of("request")[0]!.id;
    fake.last().lose();
    expect(await unsafe).toBe("connectionLost");
    await wait(100);
    expect(names()).toEqual(["ping"]);
    expect(fake.last().of("request")[0]!.id).toBe(first);
    fake.last().lose();
    expect(await safe).toBe("connectionLost");
    await wait(MINUTE);
    expect(fake.ports).toHaveLength(2);
  });

  it("times out after 30 seconds and cancels in the worker", async () => {
    const result = code(request("ping", null));
    fake.last().send(...ready);
    await wait(29_999);
    expect(fake.last().of("cancel")).toHaveLength(0);
    await wait(1);
    expect(await result).toBe("timeout");
    expect(fake.last().of("cancel")).toHaveLength(1);
  });

  it("settles on abort and ignores late replies", async () => {
    const controller = new AbortController();
    const result = code(request("ping", null, { signal: controller.signal }));
    controller.abort();
    expect(await result).toBe("cancelled");
    reply({});
    expect(fake.last().of("cancel")).toHaveLength(1);
    expect(
      await code(request("ping", null, { signal: controller.signal })),
    ).toBe("cancelled");
    expect(fake.last().of("request")).toHaveLength(1);
  });
});

describe("live prices", () => {
  it("keeps the price when a component is mounted again at once", async () => {
    const view = render(<Price key="a" token={1} />);
    await wait(100);
    act(() => fake.last().send(...ready, tick(1, 10)));
    view.rerender(<Price key="b" token={1} />);
    expect(price()).toBe("10");
    await wait(1_000);
    expect(price()).toBe("10");
    expect(fake.last().of("subscribe")).toHaveLength(1);
  });

  it("subscribes once in Strict Mode and stops after unmount", async () => {
    const view = render(
      <StrictMode>
        <Price token={1} />
        <Price token={2} />
      </StrictMode>,
    );
    await wait(100);
    act(() => fake.last().send(...ready, tick(1, 10)));
    expect(price()).toBe("10");
    expect(fake.last().of("subscribe")).toHaveLength(1);
    view.unmount();
    await wait(100);
    expect(fake.last().of("subscribe").at(-1)?.items).toEqual([]);
  });

  it("sends changes even if components change all the time", async () => {
    const view = render(<Price token={1} />);
    for (let token = 2; token < 30; token += 1) {
      await wait(10);
      view.rerender(<Price token={token} />);
    }
    expect(fake.ports).toHaveLength(1);
    expect(fake.last().of("subscribe").length).toBeGreaterThan(3);
  });

  it("uses the highest mode, and the lower one again later", async () => {
    const both = (full: boolean) => (
      <>
        <Price token={1} mode="ltp" />
        {full && <Price key="full" token={1} mode="full" />}
      </>
    );
    const view = render(both(true));
    await wait(100);
    view.rerender(both(false));
    await wait(100);
    expect(
      fake
        .last()
        .of("subscribe")
        .map((item) => item.items),
    ).toEqual([[{ token: 1, mode: "full" }], [{ token: 1, mode: "ltp" }]]);
  });

  it("renders only the components of the changed token", async () => {
    const renders = new Map<number, number>();
    function Counted({ token }: { token: number }) {
      renders.set(token, (renders.get(token) ?? 0) + 1);
      return <p>{api.useTick(token, "ltp")?.ltp}</p>;
    }
    const tokens = Array.from({ length: 50 }, (_, index) => index + 1);
    render(tokens.map((token) => <Counted key={token} token={token} />));
    await wait(100);
    act(() => fake.last().send(...ready));
    renders.clear();
    act(() => fake.last().send(tick(7, 70)));
    expect([...renders]).toEqual([[7, 1]]);
  });

  it("merges changes, clears null fields and never edits a tick", async () => {
    const seen: (Tick | undefined)[] = [];
    function Full() {
      const value = api.useTick(1, "full");
      seen.push(value);
      return null;
    }
    render(<Full />);
    await wait(100);
    const send = (full: boolean, item: object) =>
      act(() =>
        fake.last().send({
          kind: "ticks",
          full,
          items: [{ token: 1, ...item }],
        }),
      );
    send(false, { oi: 5 });
    expect(seen.at(-1)).toBeUndefined();
    send(true, { ltp: 10, receivedAt: 1, oi: 5 });
    const first = seen.at(-1);
    send(false, { ltp: 11, receivedAt: 2 });
    expect(first).toEqual({ token: 1, ltp: 10, receivedAt: 1, oi: 5 });
    expect(seen.at(-1)).toEqual({ token: 1, ltp: 11, receivedAt: 2, oi: 5 });
    send(false, { oi: null });
    expect(seen.at(-1)).toStrictEqual({ token: 1, ltp: 11, receivedAt: 2 });
    send(true, { ltp: 12, receivedAt: 3 });
    expect(seen.at(-1)).toStrictEqual({ token: 1, ltp: 12, receivedAt: 3 });
    send(false, { ltp: null });
    expect(seen.at(-1)).toBeUndefined();
  });

  it("removes prices when a login is needed", async () => {
    render(<Price token={1} />);
    await wait(100);
    act(() => fake.last().send(...ready, tick(1, 10)));
    act(() => fake.last().send(loginNeeded));
    expect(price()).toBe("none");
  });

  it("useTicks works with new arrays and repeated tokens", async () => {
    const renders = vi.fn();
    function List() {
      renders();
      const map = api.useTicks([
        { token: 1, mode: "ltp" },
        { token: 2, mode: "ltp" },
        { token: 1, mode: "quote" },
      ]);
      return <p>{[...map.values()].map((item) => item.ltp).join()}</p>;
    }
    render(<List />);
    await wait(100);
    act(() => fake.last().send(...ready, tick(1, 10)));
    renders.mockClear();
    act(() => fake.last().send(tick(2, 20)));
    expect(screen.getByText("10,20")).toBeInTheDocument();
    expect(renders).toHaveBeenCalledTimes(1);
    act(() => fake.last().send(tick(3, 30)));
    expect(renders).toHaveBeenCalledTimes(1);
    expect(fake.last().of("subscribe")).toEqual([
      {
        kind: "subscribe",
        items: [
          { token: 1, mode: "quote" },
          { token: 2, mode: "ltp" },
        ],
      },
    ]);
  });

  it("shows reconnecting, and a subscribe error until the next list", async () => {
    function State() {
      const problem = api.useSubscribeError();
      return (
        <p data-testid="s">{`${api.useStreamStatus()} ${problem?.code}`}</p>
      );
    }
    const page = (token: number) => (
      <>
        <Price token={token} />
        <State />
      </>
    );
    const view = render(page(1));
    await wait(100);
    const text = () => screen.getByTestId("s").textContent;
    act(() => fake.last().send(...ready));
    expect(text()).toBe("live undefined");
    act(() =>
      fake.last().send({
        kind: "subscribeError",
        error: { code: "tooManyInstruments", message: "x", retryable: false },
      }),
    );
    expect(text()).toBe("live tooManyInstruments");
    act(() => fake.last().lose());
    expect(text()).toBe("reconnecting tooManyInstruments");
    view.rerender(page(2));
    await wait(100);
    expect(text()).toBe("reconnecting undefined");
  });
});

describe("useRequest", () => {
  function Result({
    payload,
    name = "ping",
  }: {
    payload: unknown;
    name?: string;
  }) {
    const [count, setCount] = useState(0);
    const result = useAnyRequest(name, payload);
    const text = result.loading
      ? "loading"
      : (result.error?.code ?? JSON.stringify(result.data));
    return (
      <>
        <p data-testid="r">{text}</p>
        <button onClick={result.retry}>retry</button>
        <button onClick={() => setCount(count + 1)}>render</button>
      </>
    );
  }
  const text = () => screen.getByTestId("r").textContent;

  it("sends one request for a new object with the same content", async () => {
    const view = render(<Result payload={{ id: 1 }} />);
    await wait(10);
    for (let index = 0; index < 5; index += 1) {
      view.rerender(<Result payload={{ id: 1 }} />);
      await wait(10);
    }
    expect(fake.last().of("request")).toHaveLength(1);
    act(() => reply({ id: 1 }));
    await wait(10);
    expect(text()).toBe('{"id":1}');
    expect(fake.last().of("request")).toHaveLength(1);
  });

  it("never shows the result of an old payload", async () => {
    const view = render(<Result payload={{ id: 1 }} />);
    await wait(10);
    const old = fake.last().of("request")[0]!.id;
    act(() => reply("one"));
    await wait(10);
    expect(text()).toBe('"one"');
    view.rerender(<Result payload={{ id: 2 }} />);
    expect(text()).toBe("loading");
    await wait(10);
    act(() => {
      fake.last().send({ kind: "reply", id: old, ok: true, data: "late" });
    });
    await wait(10);
    expect(text()).toBe("loading");
    act(() => reply("two"));
    await wait(10);
    expect(text()).toBe('"two"');
  });

  it("sends once in Strict Mode, and cancels after unmount", async () => {
    const view = render(
      <StrictMode>
        <Result payload={null} />
      </StrictMode>,
    );
    await wait(10);
    expect(fake.last().of("request")).toHaveLength(1);
    expect(fake.last().of("cancel")).toHaveLength(0);
    view.unmount();
    await wait(10);
    expect(fake.last().of("cancel")).toHaveLength(1);
  });

  it("shows an error and can retry", async () => {
    render(<Result name="save" payload={null} />);
    await wait(10);
    act(() => fake.last().lose());
    await wait(10);
    expect(text()).toBe("connectionLost");
    act(() => screen.getByText("retry").click());
    expect(text()).toBe("loading");
    await wait(10);
    act(() => reply("done"));
    await wait(10);
    expect(text()).toBe('"done"');
  });

  it("stops loading when the worker never answers", async () => {
    render(<Result payload={null} />);
    await wait(31_000);
    // Sent, repeated once after 5 seconds without ready, then given up.
    expect(text()).toBe("connectionLost");
    expect(fake.ports).toHaveLength(2);
  });
});

describe("useKiteStatus", () => {
  function State() {
    const status = api.useKiteStatus();
    return (
      <p data-testid="k">
        {status ? status.state + ("expired" in status ? "!" : "") : "unknown"}
      </p>
    );
  }
  const text = () => screen.getByTestId("k").textContent;

  it("reads, follows changes and notices the expiry", async () => {
    fake.kiteStatus = { state: "noKeys" };
    const view = render(<State />);
    await wait(0);
    expect(text()).toBe("noKeys");
    const expiresAt = Date.now() + 5_000;
    act(() => setKiteStatus({ state: "connected", userId: "u", expiresAt }));
    expect(text()).toBe("connected");
    await wait(4_999);
    expect(text()).toBe("connected");
    await wait(1);
    expect(text()).toBe("loginNeeded!");
    expect(fake.ports).toHaveLength(0);
    view.unmount();
    expect(fake.storage).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never shows connected for a session that already ended", async () => {
    fake.kiteStatus = { state: "connected", userId: "u", expiresAt: 5 };
    render(<State />);
    await wait(0);
    expect(text()).toBe("loginNeeded!");
  });

  it("ignores a slow first read after a newer change", async () => {
    fake.kiteStatus = { state: "noKeys" };
    render(<State />);
    act(() => setKiteStatus({ state: "connecting" }));
    fake.kiteStatus = { state: "noKeys" };
    await wait(0);
    expect(text()).toBe("connecting");
  });
});

it("TypeScript rejects wrong names, inputs and outputs", () => {
  const check = (
    typed: typeof import("./index").request,
    hook: typeof import("./index").useRequest,
  ) => {
    void typed("ping", null).then((data) => data.version.trim());
    // @ts-expect-error wrong name
    void typed("wrong", null);
    // @ts-expect-error wrong input
    void typed("ping", { id: 1 });
    // @ts-expect-error wrong output
    void typed("ping", null).then((data) => data.price);
    // @ts-expect-error wrong name
    hook("wrong", null);
    // @ts-expect-error wrong input
    hook("ping", "text");
  };
  expect(check).toBeTypeOf("function");
});
