export type KiteKeys = {
  apiKey: string;
  apiSecret: string;
};

export type KiteKeysView =
  | { saved: false; damaged?: true }
  | {
      saved: true;
      apiKeyLast4: string;
      apiSecretLast4: string;
    };

export type KiteSession = {
  accessToken: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
};

export type PendingLogin = {
  tabId: number;
  state: string;
  startedAt: number;
};

export type LoginError =
  | "cancelled"
  | "timeout"
  | "loginRejected"
  | "stateMismatch"
  | "wrongSecret"
  | "tokenExpired"
  | "network"
  | "unknown";

export type KiteStatus =
  | { state: "noKeys" }
  | { state: "loginNeeded"; expired?: true }
  | { state: "connecting" }
  | { state: "connected"; userId: string; expiresAt: number }
  | { state: "error"; code: LoginError };
