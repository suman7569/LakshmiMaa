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
