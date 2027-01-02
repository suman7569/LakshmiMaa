import type { RequestDefinition } from "../../shared/messages";
import type { ZodType } from "zod";
import { toAppError } from "./errors";

type Reply =
  | { ok: true; data: unknown }
  | { ok: false; error: ReturnType<typeof toAppError> };
type Context = { signal: AbortSignal; pageId: string };
type Handler<I, O> = (payload: I, context: Context) => O | Promise<O>;

type DefinitionMap = Record<string, RequestDefinition<unknown, unknown>>;
type Infer<T> = T extends ZodType<infer O> ? O : never;

export function createRouter<D extends DefinitionMap>(definitions: D) {
  const handlers = new Map<string, Handler<unknown, unknown>>();

  function handleRequest<N extends keyof D & string>(
    name: N,
    handler: Handler<Infer<D[N]["input"]>, D[N]["output"]>,
  ): void {
    if (handlers.has(name)) {
      throw new Error(`Request handler already registered: ${name}`);
    }
    handlers.set(name, handler as Handler<unknown, unknown>);
  }

  async function run<N extends keyof D & string>(
    name: N,
    payload: unknown,
    context: Context,
  ): Promise<Reply> {
    if (!Object.hasOwn(definitions, name)) {
      return unknownRequest();
    }
    const handler = handlers.get(name);
    if (!handler) {
      return unknownRequest();
    }
    const parsed = definitions[name]!.input.safeParse(payload);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          code: "invalidInput",
          message: "The request input was invalid.",
          retryable: false,
        },
      };
    }
    try {
      const result = await handler(parsed.data, context);
      const json = toPlainJson(result);
      if (!json.ok) {
        return {
          ok: false,
          error: {
            code: "internal",
            message: "Something went wrong. Please try again.",
            retryable: false,
          },
        };
      }
      return { ok: true, data: json.value };
    } catch (error) {
      return { ok: false, error: toAppError(error) };
    }
  }

  return { handleRequest, run };
}

function unknownRequest(): Reply {
  return {
    ok: false,
    error: {
      code: "unknownRequest",
      message: "This request is not available.",
      retryable: false,
    },
  };
}

function toPlainJson(
  value: unknown,
): { ok: true; value: unknown } | { ok: false } {
  if (value === undefined) {
    return { ok: true, value: null };
  }
  const seen = new Set<object>();
  function convert(
    current: unknown,
  ): { ok: true; value: unknown } | { ok: false } {
    if (
      current === null ||
      typeof current === "boolean" ||
      typeof current === "string"
    ) {
      return { ok: true, value: current };
    }
    if (typeof current === "number") {
      return Number.isFinite(current)
        ? { ok: true, value: current }
        : { ok: false };
    }
    if (typeof current !== "object") {
      return { ok: false };
    }
    if (seen.has(current)) {
      return { ok: false };
    }
    seen.add(current);
    if (Array.isArray(current)) {
      const result: unknown[] = [];
      for (let index = 0; index < current.length; index += 1) {
        if (!Object.hasOwn(current, index)) {
          return { ok: false };
        }
        const converted = convert(current[index]);
        if (!converted.ok) {
          return converted;
        }
        result.push(converted.value);
      }
      seen.delete(current);
      return { ok: true, value: result };
    }
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) {
      return { ok: false };
    }
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(current)) {
      const field = (current as Record<string, unknown>)[key];
      if (field === undefined) {
        continue;
      }
      const converted = convert(field);
      if (!converted.ok) {
        return converted;
      }
      result[key] = converted.value;
    }
    seen.delete(current);
    return { ok: true, value: result };
  }
  return convert(value);
}
