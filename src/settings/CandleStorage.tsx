import { useState } from "react";
import { request, useRequest } from "../shared/client";

export function CandleStorage() {
  const { data, error, loading, retry } = useRequest(
    "getCandleStorageInfo",
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState("");

  const clear = async () => {
    setClearing(true);
    setMessage("");
    try {
      await request("clearCandles", null);
      setMessage("Saved candles were cleared.");
      setConfirming(false);
      retry();
    } catch {
      setMessage("Could not clear the saved candles. Please try again.");
    } finally {
      setClearing(false);
    }
  };

  return (
    <section className="settings-section">
      <h2>Saved candles</h2>
      <p>
        Past prices for charts are kept on this computer, so they do not have to
        be downloaded again.
      </p>
      {loading && !data && <p>Checking storage…</p>}
      {error && (
        <div>
          <p>Could not read the saved candles.</p>
          <button type="button" onClick={retry}>
            Check again
          </button>
        </div>
      )}
      {data && !error && (
        <p>
          {data.instruments === 0
            ? "No candles are saved."
            : `About ${megabytes(data.bytes)} MB for ${data.instruments} ${
                data.instruments === 1 ? "instrument" : "instruments"
              }.`}
        </p>
      )}
      {!confirming ? (
        <div className="button-row">
          <button
            type="button"
            disabled={data?.instruments === 0}
            onClick={() => {
              setMessage("");
              setConfirming(true);
            }}
          >
            Clear saved candles
          </button>
        </div>
      ) : (
        <div className="delete-confirm">
          <p>
            Clear all saved candles? Charts will download them again. Candles of
            expired contracts cannot be downloaded again.
          </p>
          <div className="button-row">
            <button
              type="button"
              disabled={clearing}
              onClick={() => void clear()}
            >
              Clear candles
            </button>
            <button
              type="button"
              disabled={clearing}
              onClick={() => setConfirming(false)}
            >
              Keep candles
            </button>
          </div>
        </div>
      )}
      <p aria-live="polite">{message}</p>
    </section>
  );
}

function megabytes(bytes: number): string {
  return Math.max(0.1, bytes / (1024 * 1024)).toFixed(1);
}
