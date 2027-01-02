import { useCallback, useEffect, useState } from "react";
import { client } from "../shared/client";
import { KiteStatusPanel } from "../shared/ui/KiteStatusPanel";

type WorkerStatus = "loading" | "ready" | "error";

const REQUEST_TIMEOUT_MS = 2_000;

export function Popup() {
  const [status, setStatus] = useState<WorkerStatus>("loading");
  const [attempt, setAttempt] = useState(0);
  const manifest = chrome.runtime.getManifest();

  const requestWorker = useCallback(() => {
    void client
      .request("ping", null, { timeoutMs: REQUEST_TIMEOUT_MS })
      .then(() => setStatus("ready"))
      .catch(() => {
        setStatus("error");
      });
  }, []);

  useEffect(() => {
    requestWorker();
  }, [attempt, requestWorker]);

  const retry = () => {
    setStatus("loading");
    setAttempt((current) => current + 1);
  };
  const openDashboard = () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
  };
  const openSettings = () => {
    void chrome.runtime.openOptionsPage();
  };

  return (
    <main className="popup-shell">
      <section className="brand">
        <p className="eyebrow">Private extension</p>
        <h1>{manifest.name}</h1>
        <p>Version {manifest.version}</p>
      </section>

      <KiteStatusPanel />

      <section className="worker-card" aria-live="polite">
        <span className={`status-dot status-${status}`} />
        {status === "loading" && <p>Checking worker…</p>}
        {status === "ready" && <p>Worker ready</p>}
        {status === "error" && (
          <>
            <p>Worker unavailable</p>
            <button type="button" onClick={retry}>
              Retry
            </button>
          </>
        )}
      </section>

      <nav aria-label="Extension pages">
        <button type="button" onClick={openDashboard}>
          Dashboard
        </button>
        <button type="button" onClick={openSettings}>
          Settings
        </button>
      </nav>
    </main>
  );
}
