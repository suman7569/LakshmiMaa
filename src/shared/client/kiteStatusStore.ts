import type { KiteStatus } from "../types/kite";

// The longest wait that setTimeout supports.
const MAX_WAIT_MS = 2 ** 31 - 1;

const listeners = new Set<() => void>();
let status: KiteStatus | undefined;
let version = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

/** Reads the status that the worker saved, without waking the worker. */
export function subscribeKiteStatus(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    chrome.storage.onChanged.addListener(onChanged);
    void read();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      chrome.storage.onChanged.removeListener(onChanged);
      clearTimeout(expiryTimer);
      version += 1;
    }
  };
}

export function getKiteStatus(): KiteStatus | undefined {
  return status;
}

async function read(): Promise<void> {
  const number = version;
  try {
    const stored = await chrome.storage.session.get("kiteStatus");
    // A change that arrived meanwhile is newer.
    if (number === version) {
      update(stored.kiteStatus as KiteStatus | undefined);
    }
  } catch {
    // Keep the last known status.
  }
}

function onChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void {
  if (area === "session" && changes.kiteStatus) {
    update(changes.kiteStatus.newValue as KiteStatus | undefined);
  }
}

function update(next: KiteStatus | undefined): void {
  version += 1;
  clearTimeout(expiryTimer);
  if (next?.state === "connected") {
    const left = next.expiresAt - Date.now();
    if (left <= 0) {
      next = { state: "loginNeeded", expired: true };
    } else {
      const connected = next;
      expiryTimer = setTimeout(
        () => update(connected),
        Math.min(left, MAX_WAIT_MS),
      );
    }
  }
  if (next !== status) {
    status = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }
}
