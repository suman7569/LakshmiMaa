import type { LoginError, KiteStatus } from "../types/kite";

export const LOGIN_ERROR_MESSAGES: Record<LoginError, string> = {
  cancelled: "Login was cancelled. Press Login to try again.",
  timeout: "Login took too long. Please try again.",
  loginRejected: "Kite did not complete the login. Please try again.",
  stateMismatch:
    "This login could not be verified. Press Login to start again.",
  wrongSecret:
    "The API secret does not match this API key. Enter both again in Settings.",
  tokenExpired: "This login is no longer valid. Please log in again.",
  network: "Could not reach Kite. Check your internet and try again.",
  unknown: "Something went wrong. Please try again.",
};

export const CONNECTING_MESSAGE =
  "If Kite says the API key is invalid, close that tab and check your key in Settings.";

export function getStatusMessage(status: KiteStatus): string {
  if (status.state === "loginNeeded" && status.expired) {
    return "Your Kite session has ended. Please log in again.";
  }
  if (status.state === "error") {
    return LOGIN_ERROR_MESSAGES[status.code];
  }
  return "";
}
