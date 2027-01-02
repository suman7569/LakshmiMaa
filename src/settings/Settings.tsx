import { useEffect, useRef, useState } from "react";
import {
  deleteKiteKeys,
  getKiteKeysView,
  saveKiteKeys,
  validateKiteKeys,
} from "../shared/kite/keys";
import { KITE_REDIRECT_URL } from "../shared/kite/config";
import type { KiteKeysView } from "../shared/types/kite";
import { PageShell } from "../shared/ui/PageShell";
import { CandleStorage } from "./CandleStorage";

type LoadState =
  | { phase: "loading" }
  | { phase: "failed" }
  | { phase: "loaded"; view: KiteKeysView };
type FormMode = "setup" | "replace";

export function Settings() {
  const [loadState, setLoadState] = useState<LoadState>({ phase: "loading" });
  const [mode, setMode] = useState<FormMode>("setup");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [apiKeyError, setApiKeyError] = useState<string>();
  const [apiSecretError, setApiSecretError] = useState<string>();
  const [operationError, setOperationError] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [copyMessage, setCopyMessage] = useState("");
  const saveGuard = useRef(false);
  const deleteGuard = useRef(false);
  const redirectRef = useRef<HTMLInputElement>(null);
  const modeRef = useRef<FormMode>("setup");

  const loadView = async () => {
    setLoadState({ phase: "loading" });
    try {
      const view = await getKiteKeysView();
      setLoadState({ phase: "loaded", view });
    } catch {
      setLoadState({ phase: "failed" });
    }
  };

  useEffect(() => {
    void getKiteKeysView()
      .then((view) => setLoadState({ phase: "loaded", view }))
      .catch(() => setLoadState({ phase: "failed" }));
    const handleChanged = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName === "local" && "kiteKeys" in changes) {
        void getKiteKeysView()
          .then((view) => {
            setLoadState({ phase: "loaded", view });
            if (view.saved && modeRef.current !== "replace") {
              setApiKey("");
              setApiSecret("");
              setApiKeyError(undefined);
              setApiSecretError(undefined);
              setDeleteConfirm(false);
            }
          })
          .catch(() => setLoadState({ phase: "failed" }));
      }
    };
    chrome.storage.onChanged.addListener(handleChanged);
    return () => chrome.storage.onChanged.removeListener(handleChanged);
  }, []);

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saveGuard.current) {
      return;
    }
    saveGuard.current = true;
    setOperationError("");
    setApiKeyError(undefined);
    setApiSecretError(undefined);

    const result = validateKiteKeys({ apiKey, apiSecret });
    if (!result.valid) {
      setApiKeyError(result.apiKeyError);
      setApiSecretError(result.apiSecretError);
      saveGuard.current = false;
      return;
    }

    try {
      await saveKiteKeys(result.value);
      setApiKey("");
      setApiSecret("");
      setMode("setup");
      modeRef.current = "setup";
      setOperationError("");
      try {
        const view = await getKiteKeysView();
        setLoadState({ phase: "loaded", view });
      } catch {
        setLoadState({ phase: "failed" });
      }
    } catch {
      setOperationError("Could not save the keys. Please try again.");
    } finally {
      saveGuard.current = false;
    }
  };

  const handleDelete = async () => {
    if (deleteGuard.current) {
      return;
    }
    deleteGuard.current = true;
    setOperationError("");
    try {
      await deleteKiteKeys();
      setLoadState({ phase: "loaded", view: { saved: false } });
      setMode("setup");
      modeRef.current = "setup";
      setDeleteConfirm(false);
    } catch {
      setOperationError("Could not delete the keys. Please try again.");
    } finally {
      deleteGuard.current = false;
    }
  };

  const copyRedirect = async () => {
    try {
      await navigator.clipboard.writeText(KITE_REDIRECT_URL);
      setCopyMessage("Copied");
    } catch {
      redirectRef.current?.focus();
      redirectRef.current?.select();
      setCopyMessage(
        "Clipboard blocked. Select the redirect URL and copy it by hand.",
      );
    }
  };

  const damaged =
    loadState.phase === "loaded" &&
    !loadState.view.saved &&
    loadState.view.damaged === true;

  return (
    <PageShell title="Settings" current="settings">
      <section className="settings-section">
        <h2>Kite Connect keys</h2>
        <p className="storage-note">
          Keys are stored unencrypted on this computer.
        </p>

        {loadState.phase === "loading" && <p>Loading saved keys…</p>}
        {loadState.phase === "failed" && (
          <div>
            <p>Could not load saved keys.</p>
            <button type="button" onClick={() => void loadView()}>
              Retry
            </button>
          </div>
        )}

        {loadState.phase === "loaded" &&
          loadState.view.saved &&
          mode !== "replace" && (
            <SavedKeys
              view={loadState.view}
              onReplace={() => {
                setMode("replace");
                modeRef.current = "replace";
                setApiKey("");
                setApiSecret("");
                setApiKeyError(undefined);
                setApiSecretError(undefined);
                setOperationError("");
                setDeleteConfirm(false);
              }}
              onDelete={() => setDeleteConfirm(true)}
              deleteConfirm={deleteConfirm}
              onConfirmDelete={() => void handleDelete()}
              onCancelDelete={() => setDeleteConfirm(false)}
              operationError={operationError}
            />
          )}

        {loadState.phase === "loaded" &&
          (!loadState.view.saved || mode === "replace") && (
            <Setup
              damaged={damaged}
              replace={mode === "replace"}
              apiKey={apiKey}
              apiSecret={apiSecret}
              apiKeyError={apiKeyError}
              apiSecretError={apiSecretError}
              operationError={operationError}
              onApiKeyChange={setApiKey}
              onApiSecretChange={setApiSecret}
              onSave={handleSave}
              onCancel={() => {
                setMode("setup");
                modeRef.current = "setup";
                setApiKey("");
                setApiSecret("");
                setApiKeyError(undefined);
                setApiSecretError(undefined);
                setOperationError("");
              }}
              redirectRef={redirectRef}
              copyMessage={copyMessage}
              onCopy={() => void copyRedirect()}
            />
          )}
      </section>
      <CandleStorage />
    </PageShell>
  );
}

type SavedKeysProps = {
  view: Extract<KiteKeysView, { saved: true }>;
  onReplace: () => void;
  onDelete: () => void;
  deleteConfirm: boolean;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
  operationError: string;
};

function SavedKeys({
  view,
  onReplace,
  onDelete,
  deleteConfirm,
  onConfirmDelete,
  onCancelDelete,
  operationError,
}: SavedKeysProps) {
  return (
    <div>
      <p className="saved-label">Saved</p>
      <dl>
        <dt>API key</dt>
        <dd>••••{view.apiKeyLast4}</dd>
        <dt>API secret</dt>
        <dd>••••{view.apiSecretLast4}</dd>
      </dl>
      {!deleteConfirm ? (
        <div className="button-row">
          <button type="button" onClick={onReplace}>
            Replace
          </button>
          <button type="button" onClick={onDelete}>
            Delete
          </button>
        </div>
      ) : (
        <div className="delete-confirm">
          <p>Delete the saved keys and Kite session?</p>
          <button type="button" onClick={onConfirmDelete}>
            Delete keys
          </button>
          <button type="button" onClick={onCancelDelete}>
            Cancel
          </button>
          {operationError && <p role="alert">{operationError}</p>}
        </div>
      )}
    </div>
  );
}

type SetupProps = {
  damaged: boolean;
  replace: boolean;
  apiKey: string;
  apiSecret: string;
  apiKeyError?: string | undefined;
  apiSecretError?: string | undefined;
  operationError: string;
  onApiKeyChange: (value: string) => void;
  onApiSecretChange: (value: string) => void;
  onSave: (event: React.FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  redirectRef: React.RefObject<HTMLInputElement | null>;
  copyMessage: string;
  onCopy: () => void;
};

function Setup({
  damaged,
  replace,
  apiKey,
  apiSecret,
  apiKeyError,
  apiSecretError,
  operationError,
  onApiKeyChange,
  onApiSecretChange,
  onSave,
  onCancel,
  redirectRef,
  copyMessage,
  onCopy,
}: SetupProps) {
  return (
    <div>
      {damaged && (
        <p role="alert">Saved key data was damaged. Enter the keys again.</p>
      )}
      {!replace && (
        <ol>
          <li>Create a Kite Connect app.</li>
          <li>Add the exact redirect URL below to your app.</li>
          <li>Save your API key and secret here.</li>
        </ol>
      )}
      <p>
        <a
          href="https://developers.kite.trade"
          target="_blank"
          rel="noreferrer"
        >
          Kite Connect developer site
        </a>
      </p>
      <label htmlFor="redirect-url">Redirect URL</label>
      <div className="copy-row">
        <input
          ref={redirectRef}
          id="redirect-url"
          readOnly
          value={KITE_REDIRECT_URL}
        />
        <button type="button" onClick={onCopy}>
          Copy
        </button>
      </div>
      <p aria-live="polite">{copyMessage}</p>
      <form onSubmit={onSave} noValidate>
        <label htmlFor="api-key">API key</label>
        <input
          id="api-key"
          value={apiKey}
          autoComplete="off"
          aria-invalid={Boolean(apiKeyError)}
          aria-describedby={apiKeyError ? "api-key-error" : undefined}
          onChange={(event) => onApiKeyChange(event.target.value)}
        />
        {apiKeyError && (
          <p id="api-key-error" role="alert">
            {apiKeyError}
          </p>
        )}
        <label htmlFor="api-secret">API secret</label>
        <input
          id="api-secret"
          type="password"
          value={apiSecret}
          autoComplete="new-password"
          spellCheck={false}
          aria-invalid={Boolean(apiSecretError)}
          aria-describedby={apiSecretError ? "api-secret-error" : undefined}
          onChange={(event) => onApiSecretChange(event.target.value)}
        />
        {apiSecretError && (
          <p id="api-secret-error" role="alert">
            {apiSecretError}
          </p>
        )}
        {operationError && <p role="alert">{operationError}</p>}
        <div className="button-row">
          <button type="submit">Save</button>
          {replace && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
