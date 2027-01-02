import type { AppError } from "../../shared/messages";
import { KiteApiError } from "../kite/errors";
import { RequestError, toAppError } from "../pages/errors";

export const notListed = new RequestError(
  "instrumentNotListed",
  "Kite no longer lists this instrument, so candles that are not saved cannot be downloaded.",
  false,
);
export const listUnavailable = new RequestError(
  "instrumentList",
  "The instrument list could not be loaded. Please try again.",
  true,
);

const PROBLEMS = {
  badRows: {
    code: "badResponse",
    message: "Kite sent some candles that could not be read.",
    retryable: true,
  },
  storageFull: {
    code: "storageFull",
    message:
      "Candles could not be saved because the storage is full. Clear saved candles in Settings.",
    retryable: false,
  },
  storage: {
    code: "storage",
    message: "Candles could not be saved on this computer.",
    retryable: false,
  },
} satisfies Record<string, AppError>;
export const badRows: AppError = PROBLEMS.badRows;

export function historyError(error: unknown): AppError {
  const result = toAppError(error);
  return error instanceof KiteApiError && error.code === "permissionMissing"
    ? {
        ...result,
        message: "Your Kite Connect plan does not include historical data.",
      }
    : result;
}

export function saveError(error: unknown): AppError {
  return isStorageFull(error) ? PROBLEMS.storageFull : PROBLEMS.storage;
}

export function isStorageFull(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "QuotaExceededError"
  );
}
