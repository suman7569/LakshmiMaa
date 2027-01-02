import { KiteApiError } from "../kite/errors";
import { StreamError } from "../stream/errors";
import type { AppError } from "../../shared/messages";

const KITE_MESSAGES: Record<
  KiteApiError["code"],
  { message: string; retryable: boolean }
> = {
  notLoggedIn: {
    message: "Please log in to Kite and try again.",
    retryable: false,
  },
  tokenExpired: {
    message: "Your Kite session has ended. Please log in again.",
    retryable: false,
  },
  permissionMissing: {
    message: "Kite did not allow this request.",
    retryable: false,
  },
  rateLimited: {
    message: "Kite is busy. Please try again shortly.",
    retryable: true,
  },
  badRequest: {
    message: "Kite could not understand this request.",
    retryable: false,
  },
  network: {
    message: "Could not reach Kite. Check your internet and try again.",
    retryable: true,
  },
  timeout: {
    message: "Kite took too long to respond. Please try again.",
    retryable: true,
  },
  cancelled: {
    message: "The request was cancelled.",
    retryable: false,
  },
  badResponse: {
    message: "Kite returned an unexpected response. Please try again.",
    retryable: false,
  },
  kiteDown: {
    message: "Kite is unavailable. Please try again shortly.",
    retryable: true,
  },
  unknown: {
    message: "Kite request failed. Please try again.",
    retryable: false,
  },
};

const STREAM_MESSAGES: Record<
  StreamError["code"],
  { message: string; retryable: boolean }
> = {
  tooManyInstruments: {
    message: "Too many instruments are subscribed.",
    retryable: false,
  },
  invalidSubscription: {
    message: "The subscription was invalid.",
    retryable: false,
  },
};

export class RequestError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = "RequestError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof RequestError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    };
  }
  if (error instanceof KiteApiError) {
    const friendly = KITE_MESSAGES[error.code];
    return {
      code: error.code,
      message: friendly.message,
      retryable: error.retryable,
    };
  }
  if (error instanceof StreamError) {
    const friendly = STREAM_MESSAGES[error.code];
    return {
      code: error.code,
      message: friendly.message,
      retryable: friendly.retryable,
    };
  }
  return {
    code: "internal",
    message: "Something went wrong. Please try again.",
    retryable: false,
  };
}
