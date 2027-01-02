# LakshmiMaa

Private Chrome extension foundation built with Manifest V3, TypeScript, React,
Vite, Vitest, ESLint, and Prettier.

## Setup

1. Install the pinned Node version from `.nvmrc` (currently Node 26.15.1).
2. Run `npm ci`.
3. Run `npm run dev` to create `dist/` and rebuild on source changes.

The development script is `vite build --watch`; it never starts the Vite dev
server because extension pages and the service worker are loaded from `dist/`.
`npm run dev` uses production mode, so it does not expose `kiteDebug`.
To build a development-mode bundle with `kiteDebug`, run:

```sh
npx vite build --mode development
```

Then reload the extension. Keep `kiteDebug` out of the production build.

## Scripts

- `npm run dev` — build in watch mode.
- `npm run typecheck` — TypeScript check only.
- `npm run build` — typecheck, Vite build, then validate `dist/manifest.json`.
- `npm run lint` — ESLint and Prettier checks.
- `npm test` — run all Vitest tests once.
- `npm run format` — write Prettier formatting.

## Folder guide

- `.github/workflows/ci.yml` — CI for push and pull request.
- `public/manifest.json` — Manifest V3 source; build injects the package version.
- `public/icons/` — original placeholder PNG icons.
- `popup.html`, `dashboard.html`, `settings.html` — three Vite HTML entries.
- `scripts/check-dist.mjs` — verifies files named by `dist/manifest.json`.
- `src/background/` — module service worker.
- `src/popup/`, `src/dashboard/`, `src/settings/` — React page entries.
- `src/shared/types/` — request and response types.
- `src/shared/maths/` — reserved shared math module.
- `src/shared/ui/` — shared page UI and styles.
- `src/test/` — test setup.

## Load unpacked in Chrome

1. Run `npm run build`.
2. Open `chrome://extensions`.
3. Enable Developer mode.
4. Choose **Load unpacked** and select this repository's `dist/` folder.
5. Pin the extension if desired.

The popup action opens the popup. Settings is the options page. Dashboard is
opened from the popup.

## Kite Connect keys

1. Create a Kite Connect app at
   [developers.kite.trade](https://developers.kite.trade).
2. Add this exact redirect URL to the app:
   `http://127.0.0.1:5210/kite/callback`
3. Open Settings in the extension and save the app API key and API secret.
4. After saving, the full secret is not shown again. Use Replace to enter new
   values or Delete to remove the saved keys.

The API key and secret are stored unencrypted on this computer using
`chrome.storage.local`.

## Daily Kite login

Log in to Kite each trading day from the popup, Dashboard, Settings, or
connecting page. The session ends at 6:00 AM IST, when the next daily session
begins. After expiry, log in again.

- **API key invalid:** close the Kite tab and check your API key in Settings.
- **Wrong secret:** enter both API key and secret again in Settings.
- **Cancelled:** press Login to try again.
- **Timeout:** login took too long; press Login to try again.
- **Network:** check your internet connection and try again.
- **Login rejected:** Kite did not complete login; try again.
- **State mismatch:** press Login to start a fresh verified login.
- **Token expired:** log in again.
- **Unknown:** try again; if it repeats, check Settings and reload the extension.

## Reload after changes

- After source or page changes, run `npm run build` or keep `npm run dev`
  running, then click the extension's reload button on `chrome://extensions`.
- After a manifest change, run `npm run build`, then reload the extension from
  `chrome://extensions`.
- After worker changes, reload the extension, then reopen the popup.
- If a watch build is running, wait for it to finish before reloading.

## Read-only Kite API client

Only the background worker may call the read-only Kite API client. Pages ask
the worker for status and actions; they must not import the client or access
the stored access token.

```ts
import { getProfile } from "./background/kite/client";

const profile = await getProfile();
```

The client exports `getProfile`, `getPositions`, `getQuotes`,
`getHistorical`, and `getInstrumentsCsv`. Add a read-only endpoint by adding a
fixed path and public function in `client.ts`, and a Zod schema in `schemas.ts`.
The generic `apiRequest` in `transport.ts` normally needs no change. Add a
low-level request there only when the endpoint requires a new HTTP method,
origin, authentication shape, or timeout behavior. Do not expose paths or
methods to callers.

If Chrome stops the worker, pages must request their data again. A page that
needs status must ask the worker for status again; the worker rebuilds status
from local and session storage.

## Live prices

The background stream joins owners and modes. Each owner supplies a full
token/mode list; an empty list removes that owner. A token listed twice by one
owner uses its higher mode. Across owners, the highest mode wins:
`ltp < quote < full`.

Stream statuses are `idle`, `connecting`, `live`, `reconnecting`,
`loginNeeded`, and `error`. `idle` means no subscriptions or no socket.
`connecting` is an attempt that has not received a message. `live` means the
first message of any kind arrived. `reconnecting` is a retry wait.
`loginNeeded` means the session is missing/expired or Kite rejected the
session. `error` is shown after five failed connections when the last profile
check succeeded, while retries continue every 30 seconds.

Retries wait 1, 2, 4, 8, 16, then 30 seconds, multiplied by a random 0.9 to
1.0. Failed connection waits count from attempt start; live-loss waits count
from loss. The waits reset after 30 stable live seconds. Every two failed
connections, `getProfile()` runs beside retries. Login failure stops retries
until the session changes.

`getLatest(token)` returns the merged latest tick for a token. It keeps
previous fields such as OI and depth when a later LTP packet does not contain
them. `onTicks(callback)` receives each parsed tick batch as it arrives.
`getLatest` is for a current snapshot; `onTicks` is for live batches.

Instrument tokens are file-specific. After a new instrument file is loaded,
look up the token again by `EXCHANGE:SYMBOL`; do not store a token as a
permanent ID.

Development recordings are created through `streamDebug.startRecording()`.
Call `stopRecording(name)` to save, `listRecordings()` to list,
`exportRecording(name)` for JSON text, and `importRecording(name, text)` to
load one. `startReplay(name, { speed })` uses the same parser and callbacks;
speed 1 keeps original gaps, speed 0 sends every frame without waiting.

## Instrument lists and option chains

The background worker turns Kite's daily instrument CSV files into local
IndexedDB lookups. It downloads at most once per exchange for each data day.
A data day starts at 8:30 AM IST; before 8:30 the data day is the previous IST
date. The rule uses UTC arithmetic and does not depend on the computer's time
zone.

If the current data day is saved, the worker uses it without calling Kite,
even after Chrome restarts or when logged out. If a download fails and old
data exists, the worker returns stale status with the old data day and count.
The old data remains usable for lookups. A failed download or bad file waits
60 seconds before another Kite call; a new login retries immediately.

- `ensureInstruments(exchanges?)` loads requested exchanges (all four by
  default) and reports empty/loading/ready/stale/error status.
- `getUnderlyings()` returns known spot instruments for names with current
  options.
- `getExpiries(exchange, name)` returns current option expiries.
- `getChain(exchange, name, expiry)` returns the spot and strike rows.
- `getById(id)` resolves an instrument by `EXCHANGE:SYMBOL`.
- `getByToken(token)` resolves the contract for the current file.
- `search(text, limit?)` searches symbols and names.

The index-name mapping is in `src/shared/config/indexNames.ts`. It maps
NIFTY, BANKNIFTY, FINNIFTY, MIDCPNIFTY, SENSEX and BANKEX to their real spot
symbols. Other NFO names use NSE:<name>; other BFO names use BSE:<name>.

Instrument tokens are valid only for the current Kite file. They must not be
stored as permanent IDs. Use `EXCHANGE:SYMBOL` for permanent references and
re-resolve tokens when a new file is loaded.

## Common problems

- **Extension does not load:** confirm `dist/manifest.json` exists and
  `npm run build` completed without errors.
- **Popup remains unavailable:** reload the extension, reopen the popup, and
  confirm the service worker is active on `chrome://extensions`.
- **Manifest file missing:** run `npm run build`; `check-dist.mjs` reports the
  exact missing file.
- **Changes not visible:** reload the extension after a build, and reopen the
  page or popup.
- **Node mismatch:** use `nvm use` in a shell that supports nvm, or install the
  Node version shown in `.nvmrc`.
