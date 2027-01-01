import type { KiteStatus } from "./kite";

export type AppRequest =
  | { type: "PING" }
  | { type: "KITE_LOGIN" }
  | { type: "KITE_LOGOUT" }
  | { type: "KITE_GET_STATUS" };

export type AppResponse =
  | { type: "PONG"; version: string }
  | { type: "KITE_STATUS"; status: KiteStatus }
  | { type: "KITE_ACTION_DONE" };
