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
- `src/background/candles/` — past candles: download, checks and storage.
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

## Talking to the worker from a page

Pages use `src/shared/client/`. It holds one port to the worker, reconnects when
it must, and does nothing until the first use.

**Add a request**

1. Add a definition to `requestDefinitions` in `src/shared/messages.ts`: the Zod
   schema of the input, the type of the output, and `safeToRepeat`.
2. Register the handler in the worker with `handleRequest` from
   `src/background/pages`. It gets the checked input and `{ signal, pageId }`.
   Throw a `RequestError` for a message that the user may read. Every other
   error reaches the page as "Something went wrong."
3. Use it in a page:

```tsx
import { request, useRequest } from "../shared/client";

const { data, error, loading, retry } = useRequest("ping", null);
const { version } = await request("ping", null, { timeoutMs: 2_000 });
```

`safeToRepeat` is true only if sending the request twice does no harm. After a
lost connection such a request is sent once more. Any other request, such as a
save or a delete, fails with `connectionLost` and is never sent again. The time
limit is 30 seconds. Inputs and outputs must be plain JSON. Never add a request
that returns the API secret or the access token.

**Show live prices**

```tsx
import { useTick, useTicks } from "../shared/client";

const nifty = useTick(256265, "quote"); // undefined until a price is known
const all = useTicks([
  { token: 256265, mode: "ltp" },
  { token: 408065, mode: "ltp" },
]);
```

A component renders again only when one of its own tokens changes. Several
components can use the same token. `useStreamStatus`, `useSubscribeError` and
`useKiteStatus` give the state of the connection and of the login.

The worker sends only changed values, every 500 ms, or every 2 seconds to a
hidden page. **Prices in between are skipped.** Order flow, alerts and candles
must read every tick in the worker with `onTicks`.

**When Chrome stops the worker**, a page with live prices or open requests
connects again within about 3 seconds and sends its full list. An idle page
leaves the worker asleep, and so does a page that waits for a login.

## Live prices

The background worker holds one WebSocket to Kite. Pages never connect to Kite
and never see the access token. The code is in `src/background/stream/`.

```ts
import { getLatest, onTicks, setSubscriptions } from "./background/stream";

setSubscriptions("dashboard-1", [{ token: 256265, mode: "quote" }]);
const stop = onTicks((ticks) => console.log(ticks));
```

**Owners and modes.** Every subscription has an owner, such as one open page.
`setSubscriptions` replaces the full list of that owner, and `removeOwner`
removes it. If owners want different modes for one token, the highest wins:
`ltp`, then `quote`, then `full`. Changes are sent in groups, 200 ms after the
first one. More than 3,000 different tokens, or a token or mode that is not
supported, throws a `StreamError` and changes nothing.

**Status values**

- `idle` — nothing is subscribed. The socket closes 60 seconds after the last
  subscription ends.
- `connecting` — the first connection is being made.
- `live` — messages arrive. Having no ticks after market close is normal.
- `reconnecting` — the connection was lost and is tried again.
- `loginNeeded` — there is no valid login. Nothing is tried until the next one.
- `error` — five connections in a row failed although the login works. It is
  still tried again. Check if another tool uses the same API key.

**Reconnecting.** A connection without any message for 10 seconds is replaced.
The waits are 1, 2, 4, 8, 16 and then 30 seconds, up to 10% shorter at random.
They start again at 1 after 30 stable seconds. After every two failed
connections, `getProfile()` checks the login. All subscriptions are sent again
after a reconnect.

**Ticks.** `onTicks` passes on each tick as it arrived, so fields that Kite did
not send are missing. `getLatest` returns the newest known value of every field,
so an `ltp` update does not remove a known OI or depth. Times are in
milliseconds.

Tokens can point to another contract after expiry. Look them up again with
`getById("EXCHANGE:SYMBOL")` after a new instrument file is loaded.

**Record and replay.** This works in a development build only
(`npx vite build --mode development`), in the console of the service worker:

```js
streamDebug.startRecording();
await streamDebug.stopRecording("monday"); // { frames, bytes, full }
await streamDebug.startReplay("monday", { speed: 1 }); // 0 = without waiting
streamDebug.stopReplay();
```

`listRecordings`, `deleteRecording`, `exportRecording` and `importRecording`
manage recordings. They contain market packets only: no orders, keys or tokens.
A recording stops at 20 MB. During a replay the status is `idle` and nothing
connects to Kite. Keep full recordings out of git; `recordings/` is ignored.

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

## Past candles

`getCandles` in `src/background/candles` returns candles for an instrument, an
interval and a time range. It runs in the worker.

```ts
import { getCandles } from "./candles";

const result = await getCandles(
  { instrumentId: "NSE:INFY", interval: "5minute", from, to },
  { signal, onProgress: show, pageId },
);
```

`from` is included and `to` is not. Both are UTC milliseconds, and the time of a
candle is its start. Problems are in the result: `complete` is false, `missing`
lists the ranges without good data, and `error` has a message for the user. Only
a wrong request and a cancel (`code: "cancelled"`) reject.

**Saved data**

- Candles are saved in IndexedDB under `EXCHANGE:SYMBOL`, never under the token.
  Intraday candles are saved by IST day and daily candles by year.
- Saved candles arrive first through `onProgress`. Then only missing days are
  downloaded, the newest first. Two screens that need the same days share one
  request. At most three requests of one call wait at Kite.
- A day without candles is saved as empty, so weekends and holidays are not
  requested again. A failed request never saves an empty day.
- A day with a bad row is returned without that row, but it is not saved. The
  next call downloads it again.
- The most days in one request are in `src/shared/config/candles.ts`. They come
  from the Kite forum, not from the main docs.

**Today**

Today can still change, so every call reads it again from the last two saved
candles. On a later IST date the day is downloaded once more in full and becomes
final. Live candles from ticks are not part of this service.

**Splits and bonuses**

Daily downloads of NSE and BSE overlap a few saved days. If those prices no
longer match, all saved candles of that instrument are cleared and downloaded
again. Intraday candles alone cannot show this: an old split is found only when
daily candles are requested.

**Expired contracts**

Kite has no candles for a contract that left its list. Saved days are still
returned, with a message for the rest.

**Storage**

The limit is 250 MB. After a download the least recently used records are
removed first. Running requests and the last 100 series of each open page are
kept; pass `pageId` from the request handler for this. The list of open pages is
in memory, so it starts empty after Chrome stops the worker.

To clear everything, open **Settings → Saved candles → Clear saved candles**. In
the worker, `clearCandles("NSE:INFY")` clears one instrument. Logging out keeps
the candles. The size in Settings is an estimate.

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
