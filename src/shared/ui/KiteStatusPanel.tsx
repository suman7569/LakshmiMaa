import { useEffect, useRef, useState } from "react";
import { CONNECTING_MESSAGE, getStatusMessage } from "../kite/messages";
import type { AppRequest, AppResponse } from "../types";
import type { KiteStatus } from "../types/kite";

type Props = {
  connectingPage?: boolean;
};

export function KiteStatusPanel({ connectingPage = false }: Props) {
  const [status, setStatus] = useState<KiteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  const loadStatus = async () => {
    const response = await send({ type: "KITE_GET_STATUS" });
    if (response?.type === "KITE_STATUS") {
      setStatus(response.status);
    }
  };

  useEffect(() => {
    queueMicrotask(() => void loadStatus());
    const changed = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName === "session" && "kiteStatus" in changes) {
        void loadStatus();
      }
    };
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, []);

  useEffect(() => {
    window.clearTimeout(timerRef.current);
    if (status?.state === "connected") {
      timerRef.current = window.setTimeout(
        () => void loadStatus(),
        Math.max(0, status.expiresAt - Date.now()),
      );
    } else if (status?.state === "connecting") {
      timerRef.current = window.setTimeout(() => void loadStatus(), 300_000);
    }
    return () => window.clearTimeout(timerRef.current);
  }, [status]);

  const login = async () => {
    setBusy(true);
    await send({ type: "KITE_LOGIN" });
    await loadStatus();
    setBusy(false);
  };
  const logout = async () => {
    setBusy(true);
    await send({ type: "KITE_LOGOUT" });
    await loadStatus();
    setBusy(false);
  };

  if (!status) {
    return <p>Checking Kite status…</p>;
  }
  if (status.state === "noKeys") {
    return (
      <div>
        <p>Add your Kite API key and secret before logging in.</p>
        <a href={chrome.runtime.getURL("settings.html")}>Open Settings</a>
      </div>
    );
  }
  if (status.state === "loginNeeded") {
    return (
      <div>
        <p>{getStatusMessage(status)}</p>
        <button type="button" disabled={busy} onClick={() => void login()}>
          Login to Kite
        </button>
      </div>
    );
  }
  if (status.state === "connecting") {
    return (
      <div>
        <p>{connectingPage ? "Connecting to Kite…" : "Connecting…"}</p>
        <p>{CONNECTING_MESSAGE}</p>
        <button type="button" disabled={busy} onClick={() => void login()}>
          Open Kite tab
        </button>
        {connectingPage && (
          <a href={chrome.runtime.getURL("settings.html")}>Settings</a>
        )}
      </div>
    );
  }
  if (status.state === "connected") {
    return (
      <div>
        <p>Connected</p>
        <button type="button" disabled={busy} onClick={() => void logout()}>
          Logout
        </button>
      </div>
    );
  }
  return (
    <div>
      <p>{getStatusMessage(status)}</p>
      <button type="button" disabled={busy} onClick={() => void login()}>
        Login
      </button>
      {connectingPage && (
        <a href={chrome.runtime.getURL("settings.html")}>Settings</a>
      )}
    </div>
  );
}

async function send(request: AppRequest): Promise<AppResponse | undefined> {
  try {
    return (await chrome.runtime.sendMessage(request)) as AppResponse;
  } catch {
    return undefined;
  }
}
