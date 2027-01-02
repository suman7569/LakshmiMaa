export type KiteApiErrorCode =
  | "notLoggedIn"
  | "tokenExpired"
  | "permissionMissing"
  | "rateLimited"
  | "badRequest"
  | "network"
  | "timeout"
  | "cancelled"
  | "badResponse"
  | "kiteDown"
  | "unknown";

export class KiteApiError extends Error {
  readonly code: KiteApiErrorCode;
  readonly status?: number;
  readonly endpoint: string;
  readonly retryable: boolean;

  constructor(
    code: KiteApiErrorCode,
    endpoint: string,
    retryable: boolean,
    status?: number,
  ) {
    super("Kite API request failed.");
    this.name = "KiteApiError";
    this.code = code;
    this.endpoint = endpoint;
    this.retryable = retryable;
    if (status !== undefined) {
      this.status = status;
    }
  }
}
