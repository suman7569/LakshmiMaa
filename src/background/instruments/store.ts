import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Exchange, Instrument } from "../../shared/types/instruments";

export type Meta = {
  exchange: Exchange;
  version: string;
  dataDay: string;
  count: number;
  badRows: number;
  savedAt: number;
  cleanupNeeded?: boolean;
};
export type Lookup = {
  exchange: Exchange;
  version: string;
  symbols: string;
  symbolPositions: Int32Array;
  names: string;
  namePositions: Int32Array;
  lowerSymbols: string;
  lowerNames: string;
  tokens: Int32Array;
  exchangeCodes: Uint8Array;
  segmentCodes: Uint8Array;
  typeCodes: Uint8Array;
  expiryCodes: Uint8Array;
  distinctExchanges: Exchange[];
  distinctSegments: string[];
  distinctTypes: Instrument["type"][];
  distinctExpiries: string[];
  strikes: Float64Array;
  lotSizes: Float64Array;
  tickSizes: Float64Array;
  groups: { name: string; expiry: string; hasOptions: boolean }[];
  count: number;
};
export type Group = {
  exchange: Exchange;
  version: string;
  groupKey: string;
  rows: Instrument[];
};
interface Schema extends DBSchema {
  meta: { key: Exchange; value: Meta };
  groups: { key: [Exchange, string, string]; value: Group };
  lookups: { key: [Exchange, string]; value: Lookup };
}

let databaseName = "lakshmi-instruments";
let dbPromise: Promise<IDBPDatabase<Schema>> | undefined;
const saving = new Set<string>();
let transactionOverride:
  | ((
      storeNames: string | string[],
      mode: IDBTransactionMode | undefined,
      original: (
        storeNames: string | string[],
        mode?: IDBTransactionMode,
      ) => unknown,
    ) => unknown)
  | undefined;

function db(): Promise<IDBPDatabase<Schema>> {
  if (!dbPromise) {
    const promise = openDB<Schema>(databaseName, 2, {
      upgrade(database) {
        if (database.objectStoreNames.contains("meta")) {
          database.deleteObjectStore("meta");
        }
        if (database.objectStoreNames.contains("groups")) {
          database.deleteObjectStore("groups");
        }
        if (database.objectStoreNames.contains("lookups")) {
          database.deleteObjectStore("lookups");
        }
        database.createObjectStore("meta", { keyPath: "exchange" });
        database.createObjectStore("groups", {
          keyPath: ["exchange", "version", "groupKey"],
        });
        database.createObjectStore("lookups", {
          keyPath: ["exchange", "version"],
        });
      },
    });
    const wrapped = promise.catch((error) => {
      if (dbPromise === wrapped) {
        dbPromise = undefined;
      }
      throw error;
    });
    dbPromise = wrapped;
    void promise.then(
      (database) => {
        const closeable = database as typeof database & {
          addEventListener?: (type: "close", listener: () => void) => void;
        };
        closeable.addEventListener?.("close", () => {
          if (dbPromise === wrapped) {
            dbPromise = undefined;
          }
        });
      },
      () => undefined,
    );
  }
  return dbPromise;
}

export async function setDatabaseNameForTests(name: string): Promise<void> {
  if (dbPromise) {
    (await dbPromise).close();
  }

  dbPromise = undefined;
  databaseName = name;
}

export async function setTransactionForTests(
  override?: (
    storeNames: string | string[],
    mode: IDBTransactionMode | undefined,
    original: (
      storeNames: string | string[],
      mode?: IDBTransactionMode,
    ) => unknown,
  ) => unknown,
): Promise<void> {
  transactionOverride = override;
  const database = await db();
  const original = database.transaction.bind(database) as unknown as (
    storeNames: string | string[],
    mode?: IDBTransactionMode,
  ) => unknown;
  const mutable = database as unknown as {
    transaction: (
      storeNames: string | string[],
      mode?: IDBTransactionMode,
    ) => unknown;
  };
  mutable.transaction = (storeNames, mode) =>
    transactionOverride
      ? transactionOverride(storeNames, mode, original)
      : original(storeNames, mode);
}

export async function readMeta(exchange: Exchange): Promise<Meta | undefined> {
  return (await db()).get("meta", exchange);
}

export async function readMetaAndLookup(
  exchange: Exchange,
): Promise<{ meta?: Meta; lookup?: Lookup }> {
  const database = await db();
  const tx = database.transaction(["meta", "lookups"], "readonly");
  const meta = await tx.objectStore("meta").get(exchange);
  const lookup = meta
    ? await tx.objectStore("lookups").get([exchange, meta.version])
    : undefined;
  await tx.done;
  if (meta && lookup) {
    return { meta, lookup };
  }

  if (meta) {
    return { meta };
  }
  return {};
}

export async function readMetaAndLookupCached(
  exchange: Exchange,
  cached?: { version: string; lookup: Lookup },
): Promise<{ meta?: Meta; lookup?: Lookup }> {
  const database = await db();
  const tx = database.transaction(["meta", "lookups"], "readonly");
  const meta = await tx.objectStore("meta").get(exchange);
  if (meta && cached && cached.version === meta.version) {
    await tx.done;
    return { meta, lookup: cached.lookup };
  }
  const lookup = meta
    ? await tx.objectStore("lookups").get([exchange, meta.version])
    : undefined;
  await tx.done;
  if (meta && lookup) {
    return { meta, lookup };
  }
  if (meta) {
    return { meta };
  }
  return {};
}

export async function readMetaAndGroups(
  exchange: Exchange,
  name: string,
  expiry: string,
): Promise<{ meta?: Meta; rows?: Instrument[] }> {
  const database = await db();
  const tx = database.transaction(["meta", "groups"], "readonly");
  const meta = await tx.objectStore("meta").get(exchange);
  const group = meta
    ? await tx
        .objectStore("groups")
        .get([exchange, meta.version, `${name}\u0000${expiry}`])
    : undefined;
  await tx.done;
  if (meta && group?.rows) {
    return { meta, rows: group.rows };
  }
  if (meta) {
    return { meta };
  }
  return {};
}

export async function saveExchange(
  exchange: Exchange,
  dataDay: string,
  instruments: Instrument[],
  badRows: number,
  beforeMeta?: () => Promise<void>,
): Promise<void> {
  const database = await db();
  const oldMeta = await database.get("meta", exchange);
  const version = `${dataDay}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  saving.add(version);
  try {
    const lookup = buildLookup(exchange, version, instruments);
    const groups = buildGroups(exchange, version, instruments);
    const writeTx = database.transaction(["groups", "lookups"], "readwrite");
    const writeDone = writeTx.done;
    void writeDone.catch(() => undefined);
    for (const group of groups) {
      await writeTx.objectStore("groups").put(group);
    }
    await writeTx.objectStore("lookups").put(lookup);
    await writeDone;
    if (beforeMeta) {
      await beforeMeta();
    }
    const metaTx = database.transaction("meta", "readwrite");
    const metaDone = metaTx.done;
    void metaDone.catch(() => undefined);
    await metaTx.objectStore("meta").put({
      exchange,
      version,
      dataDay,
      count: instruments.length,
      badRows,
      savedAt: Date.now(),
    });
    await metaDone;
    if (oldMeta?.version !== version) {
      try {
        await deleteVersion(exchange, oldMeta?.version);
      } catch {
        await markCleanupNeeded(exchange);
      }
    }
    await cleanup(exchange).catch(() => undefined);
  } finally {
    saving.delete(version);
  }
}

export async function deleteVersion(
  exchange: Exchange,
  version?: string,
): Promise<void> {
  if (!version || saving.has(version)) {
    return;
  }
  const database = await db();
  const tx = database.transaction(["groups", "lookups"], "readwrite");
  const done = tx.done;
  void done.catch(() => undefined);
  const groupRange = IDBKeyRange.bound(
    [exchange, version, ""],
    [exchange, version, "\uffff"],
  );
  const groupKeys = await tx.objectStore("groups").getAllKeys(groupRange);
  for (const key of groupKeys) {
    await tx.objectStore("groups").delete(key);
  }
  await tx.objectStore("lookups").delete([exchange, version]);
  await done;
}

export async function cleanup(exchange: Exchange): Promise<void> {
  const database = await db();
  const meta = await database.get("meta", exchange);
  const tx = database.transaction(["groups", "lookups"], "readwrite");
  const done = tx.done;
  void done.catch(() => undefined);
  const groupRange = IDBKeyRange.bound(
    [exchange, "", ""],
    [exchange, "\uffff", "\uffff"],
  );
  const groupKeys = await tx.objectStore("groups").getAllKeys(groupRange);
  for (const key of groupKeys) {
    if (
      key[0] === exchange &&
      key[1] !== meta?.version &&
      !saving.has(key[1])
    ) {
      await tx.objectStore("groups").delete(key);
    }
  }
  const lookupRange = IDBKeyRange.bound([exchange, ""], [exchange, "\uffff"]);
  const lookupKeys = await tx.objectStore("lookups").getAllKeys(lookupRange);
  for (const key of lookupKeys) {
    if (
      key[0] === exchange &&
      key[1] !== meta?.version &&
      !saving.has(key[1])
    ) {
      await tx.objectStore("lookups").delete(key);
    }
  }

  await done;
  if (meta?.cleanupNeeded) {
    const metaTx = database.transaction("meta", "readwrite");
    await metaTx.objectStore("meta").put({
      ...meta,
      cleanupNeeded: false,
    });
    await metaTx.done;
  }
}

async function markCleanupNeeded(exchange: Exchange): Promise<void> {
  const database = await db();
  const meta = await database.get("meta", exchange);
  if (meta) {
    const tx = database.transaction("meta", "readwrite");
    await tx.objectStore("meta").put({ ...meta, cleanupNeeded: true });
    await tx.done;
  }
}

function buildGroups(
  exchange: Exchange,
  version: string,
  instruments: Instrument[],
): Group[] {
  if (exchange === "NFO" || exchange === "BFO") {
    const map = new Map<string, Instrument[]>();
    for (const instrument of instruments) {
      if (
        (instrument.type === "CE" ||
          instrument.type === "PE" ||
          instrument.type === "FUT") &&
        instrument.expiry
      ) {
        const key = `${instrument.name}\u0000${instrument.expiry}`;
        const rows = map.get(key) ?? [];
        rows.push(instrument);
        map.set(key, rows);
      }
    }
    return Array.from(map, ([groupKey, rows]) => ({
      exchange,
      version,
      groupKey,
      rows,
    }));
  }
  const groups: Group[] = [];
  for (let index = 0; index < instruments.length; index += 500) {
    groups.push({
      exchange,
      version,
      groupKey: String(index / 500),
      rows: instruments.slice(index, index + 500),
    });
  }
  return groups;
}

function buildLookup(
  exchange: Exchange,
  version: string,
  instruments: Instrument[],
): Lookup {
  let symbolText = "";
  let nameText = "";
  const symbolPositions: number[] = [];
  const namePositions: number[] = [];
  const tokens: number[] = [];
  const exchanges: string[] = [];
  const segments: string[] = [];
  const types: string[] = [];
  const expiries: string[] = [];
  const strikes: number[] = [];
  const lotSizes: number[] = [];
  const tickSizes: number[] = [];
  const lowerSymbols: string[] = [];
  const lowerNames: string[] = [];
  const exchangeCodes: number[] = [];
  const segmentCodes: number[] = [];
  const typeCodes: number[] = [];
  const expiryCodes: number[] = [];
  const distinctExchanges: Exchange[] = [];
  const distinctSegments: string[] = [];
  const distinctTypes: Instrument["type"][] = [];
  const distinctExpiries: string[] = [];
  for (let index = 0; index < instruments.length; index += 1) {
    const instrument = instruments[index]!;
    lowerSymbols.push(instrument.symbol.toLowerCase());
    lowerNames.push(instrument.name.toLowerCase());
    exchangeCodes.push(codeFor(distinctExchanges, instrument.exchange));
    segmentCodes.push(codeFor(distinctSegments, instrument.segment));
    typeCodes.push(codeFor(distinctTypes, instrument.type));
    expiryCodes.push(codeFor(distinctExpiries, instrument.expiry ?? ""));
    const symbolStart = symbolText.length + (index === 0 ? 0 : 1);
    symbolText += `${index ? "\u001f" : ""}${instrument.symbol}`;
    symbolPositions.push(symbolStart, symbolText.length);
    const nameStart = nameText.length + (index === 0 ? 0 : 1);
    nameText += `${index ? "\u001f" : ""}${instrument.name}`;
    namePositions.push(nameStart, nameText.length);
    tokens.push(instrument.token);
    exchanges.push(instrument.exchange);
    segments.push(instrument.segment);
    types.push(instrument.type);
    expiries.push(instrument.expiry ?? "");
    strikes.push(instrument.strike ?? NaN);
    lotSizes.push(instrument.lotSize);
    tickSizes.push(instrument.tickSize);
  }
  const groupMap = new Map<
    string,
    { name: string; expiry: string; hasOptions: boolean }
  >();
  for (const instrument of instruments) {
    if (
      (instrument.type === "CE" ||
        instrument.type === "PE" ||
        instrument.type === "FUT") &&
      instrument.expiry
    ) {
      const key = `${instrument.name}\u0000${instrument.expiry}`;
      const group = groupMap.get(key) ?? {
        name: instrument.name,
        expiry: instrument.expiry,
        hasOptions: false,
      };
      if (instrument.type === "CE" || instrument.type === "PE") {
        group.hasOptions = true;
      }
      groupMap.set(key, group);
    }
  }
  const groups =
    exchange === "NFO" || exchange === "BFO"
      ? Array.from(groupMap.values())
      : [];
  return {
    exchange,
    version,
    symbols: symbolText,
    symbolPositions: Int32Array.from(symbolPositions),
    names: nameText,
    namePositions: Int32Array.from(namePositions),
    lowerSymbols: lowerSymbols.join("\u001f"),
    lowerNames: lowerNames.join("\u001f"),
    tokens: Int32Array.from(tokens),
    exchangeCodes: Uint8Array.from(exchangeCodes),
    segmentCodes: Uint8Array.from(segmentCodes),
    typeCodes: Uint8Array.from(typeCodes),
    expiryCodes: Uint8Array.from(expiryCodes),
    distinctExchanges,
    distinctSegments,
    distinctTypes,
    distinctExpiries,
    strikes: Float64Array.from(strikes),
    lotSizes: Float64Array.from(lotSizes),
    tickSizes: Float64Array.from(tickSizes),
    groups,
    count: instruments.length,
  };
}

function codeFor<T>(values: T[], value: T): number {
  const position = values.indexOf(value);
  if (position >= 0) {
    return position;
  }
  values.push(value);
  return values.length - 1;
}
