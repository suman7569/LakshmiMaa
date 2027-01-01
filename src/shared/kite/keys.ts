import { z } from "zod";
import type { KiteKeys, KiteKeysView } from "../types/kite";

z.config({ jitless: true });

const kiteKeysSchema = z
  .object({
    apiKey: z.string().regex(/^[A-Za-z0-9]{8,64}$/u),
    apiSecret: z.string().regex(/^[A-Za-z0-9]{8,64}$/u),
  })
  .strict()
  .refine((keys) => keys.apiKey !== keys.apiSecret);

export type KiteKeysValidation =
  | {
      valid: true;
      value: KiteKeys;
    }
  | {
      valid: false;
      apiKeyError?: string;
      apiSecretError?: string;
    };

export function validateKiteKeys(input: KiteKeys): KiteKeysValidation {
  const apiKey = clean(input.apiKey);
  const apiSecret = clean(input.apiSecret);
  const apiKeyError = validateValue(apiKey, "API key");
  const apiSecretError = validateValue(apiSecret, "API secret");

  if (apiKeyError || apiSecretError) {
    return {
      valid: false,
      ...(apiKeyError ? { apiKeyError } : {}),
      ...(apiSecretError ? { apiSecretError } : {}),
    };
  }

  if (apiKey === apiSecret) {
    return {
      valid: false,
      apiSecretError: "API key and API secret must be different.",
    };
  }

  return { valid: true, value: { apiKey, apiSecret } };
}

export async function saveKiteKeys(input: KiteKeys): Promise<void> {
  const validation = validateKiteKeys(input);
  if (!validation.valid) {
    throw new Error("Invalid Kite keys");
  }
  const cleaned = validation.value;
  const current = await readStoredKiteKeys();
  const changed =
    current?.apiKey !== cleaned.apiKey ||
    current?.apiSecret !== cleaned.apiSecret;

  if (changed) {
    await chrome.storage.local.remove("kiteSession");
  }
  await chrome.storage.local.set({ kiteKeys: cleaned });
}

export async function getKiteKeysView(): Promise<KiteKeysView> {
  const stored = await chrome.storage.local.get("kiteKeys");
  const result = kiteKeysSchema.safeParse(stored.kiteKeys);

  if (!Object.hasOwn(stored, "kiteKeys")) {
    return { saved: false };
  }
  if (!result.success) {
    return { saved: false, damaged: true };
  }

  return {
    saved: true,
    apiKeyLast4: result.data.apiKey.slice(-4),
    apiSecretLast4: result.data.apiSecret.slice(-4),
  };
}

export async function getKiteKeys(): Promise<KiteKeys | null> {
  return readStoredKiteKeys();
}

async function readStoredKiteKeys(): Promise<KiteKeys | null> {
  const stored = await chrome.storage.local.get("kiteKeys");
  const result = kiteKeysSchema.safeParse(stored.kiteKeys);
  return result.success ? result.data : null;
}

export async function deleteKiteKeys(): Promise<void> {
  await chrome.storage.local.remove(["kiteKeys", "kiteSession"]);
}

function clean(value: string): string {
  return value.replace(/\s+/gu, "");
}

function validateValue(value: string, label: string): string | undefined {
  if (!value) {
    return `${label} is required.`;
  }
  if (!/^[A-Za-z0-9]+$/u.test(value)) {
    return `${label} can contain letters and numbers only.`;
  }
  if (value.length < 8 || value.length > 64) {
    return `${label} must be 8 to 64 characters.`;
  }
  return undefined;
}
