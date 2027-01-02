import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { KiteApiError } from "../kite/errors";
import { createRouter } from "./router";
import { RequestError } from "./errors";

const context = { signal: new AbortController().signal, pageId: "page" };
const definitions = {
  ping: {
    input: z.null(),
    output: null as unknown as { version: string },
    safeToRepeat: true,
  },
  other: {
    input: z.null(),
    output: null as unknown as { value: string },
    safeToRepeat: true,
  },
};

describe("page request router", () => {
  it("runs a synchronous success", async () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", () => ({ version: "1" }));
    await expect(router.run("ping", null, context)).resolves.toEqual({
      ok: true,
      data: { version: "1" },
    });
  });

  it("runs an asynchronous success", async () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", async () => ({ version: "2" }));
    await expect(router.run("ping", null, context)).resolves.toEqual({
      ok: true,
      data: { version: "2" },
    });
  });

  it("maps RequestError", async () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", () => {
      throw new RequestError("denied", "Not allowed.", true);
    });
    await expect(router.run("ping", null, context)).resolves.toEqual({
      ok: false,
      error: { code: "denied", message: "Not allowed.", retryable: true },
    });
  });

  it("maps KiteApiError", async () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", () => {
      throw new KiteApiError("network", "ping", true);
    });
    await expect(router.run("ping", null, context)).resolves.toEqual({
      ok: false,
      error: {
        code: "network",
        message: "Could not reach Kite. Check your internet and try again.",
        retryable: true,
      },
    });
  });

  it("hides an unknown error secret from the reply and log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const router = createRouter(definitions);
    router.handleRequest("ping", () => {
      throw new Error("secret-word");
    });
    const reply = await router.run("ping", null, context);
    expect(JSON.stringify(reply)).not.toContain("secret-word");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret-word");
    warn.mockRestore();
  });

  it("replies invalidInput for wrong input", async () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", () => ({ version: "1" }));
    await expect(router.run("ping", "wrong", context)).resolves.toEqual({
      ok: false,
      error: {
        code: "invalidInput",
        message: "The request input was invalid.",
        retryable: false,
      },
    });
  });

  it("replies unknownRequest for an unknown name", async () => {
    const router = createRouter(definitions);
    await expect(
      router.run("missing" as never, null, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "unknownRequest" },
    });
  });

  it('treats "constructor" as an unknown name', async () => {
    const router = createRouter(definitions);
    await expect(
      router.run("constructor" as never, null, context),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "unknownRequest" },
    });
  });

  it("replies unknownRequest for a missing handler", async () => {
    const router = createRouter(definitions);
    await expect(router.run("other", null, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "unknownRequest" },
    });
  });

  it("replies internal for a non-JSON result", async () => {
    const router = createRouter(definitions);
    router.handleRequest(
      "ping",
      () => new Map() as unknown as { version: string },
    );
    await expect(router.run("ping", null, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "internal" },
    });
  });

  it("turns an undefined result into null", async () => {
    const router = createRouter(definitions);
    router.handleRequest(
      "ping",
      () => undefined as unknown as { version: string },
    );
    await expect(router.run("ping", null, context)).resolves.toEqual({
      ok: true,
      data: null,
    });
  });

  it("throws when registering a name twice", () => {
    const router = createRouter(definitions);
    router.handleRequest("ping", () => ({ version: "1" }));
    expect(() =>
      router.handleRequest("ping", () => ({ version: "2" })),
    ).toThrow();
  });
});
