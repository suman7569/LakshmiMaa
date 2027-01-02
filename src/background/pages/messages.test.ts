import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  pageMessageSchema,
  requestDefinitions,
  workerMessageSchema,
  type RequestInput,
  type RequestOutput,
} from "../../shared/messages";
import { createRouter } from "./router";

describe("shared page messages", () => {
  it("ignores unknown fields in page messages", () => {
    expect(
      pageMessageSchema.parse({
        kind: "hello",
        protocol: 1,
        pageId: "page",
        extra: "ignored",
      }),
    ).toEqual({ kind: "hello", protocol: 1, pageId: "page" });
  });

  it("ignores unknown fields in worker messages", () => {
    expect(
      workerMessageSchema.parse({
        kind: "ready",
        protocol: 1,
        extra: "ignored",
      }),
    ).toEqual({ kind: "ready", protocol: 1 });
  });

  it("rejects a wrong request name", () => {
    const router = createRouter(requestDefinitions);
    if (Math.random() < 0) {
      // @ts-expect-error wrong request name
      router.handleRequest("wrong", () => ({ version: "1" }));
      // @ts-expect-error wrong request name
      type WrongInput = RequestInput<"wrong">;
      void (null as unknown as WrongInput);
    }
  });

  it("rejects a wrong request input", () => {
    const router = createRouter(requestDefinitions);
    if (Math.random() < 0) {
      // @ts-expect-error wrong input
      router.handleRequest("ping", (payload: string) => ({
        version: payload,
      }));
    }
  });

  it("rejects a wrong request output", () => {
    const router = createRouter(requestDefinitions);
    if (Math.random() < 0) {
      // @ts-expect-error wrong output
      router.handleRequest("ping", () => ({ version: 1 }));
    }
    type Input = RequestInput<"ping">;
    type Output = RequestOutput<"ping">;
    const input: Input = null;
    const output: Output = { version: "1" };
    expect(input).toBeNull();
    expect(output.version).toBe("1");
    // @ts-expect-error wrong output shape
    const wrongOutput: Output = { version: 1 };
    void wrongOutput;
  });

  it("uses a Zod input schema in a test definition", () => {
    const router = createRouter({
      test: {
        input: z.object({ value: z.string() }),
        output: null as unknown as { ok: boolean },
        safeToRepeat: true,
      },
    });
    router.handleRequest("test", (payload) => ({ ok: payload.value === "x" }));
    expect(router).toBeDefined();
  });
});
