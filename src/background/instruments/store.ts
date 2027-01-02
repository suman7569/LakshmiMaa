import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Exchange, Instrument } from "../../shared/types/instruments";

export type Meta = {
  exchange: Exchange;
  version: string;
  dataDay: string;
  count: number;
  badRows: number;
  savedAt: number;
};
export type Lookup = {
  exchange: Exchange;
  version: string;
  symbols: string;
  symbolPositions: Int32Array;
  names: string;
  namePositions: Int32Array;
  tokens: Int32Array;
  exchanges: string;
  segments: string;
  types: string;
  expiries: string;
  strikes: Float64Array;
  lotSizes: Float64Array;
  tickSizes: Float64Array;
  idMap: Record<string, number>;
  tokenMap: Record<string, number>;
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

function db(): Promise<IDBPDatabase<Schema>> {
  dbPromise ??= openDB<Schema>(databaseName, 1, {
    upgrade(database) {
      database.createObjectStore("meta", { keyPath: "exchange" });
      database.createObjectStore("groups", {
        keyPath: ["exchange", "version", "groupKey"],
      });
      database.createObjectStore("lookups", {
        keyPath: ["exchange", "version"],
      });
    },
  });
  return dbPromise;
}

export async function setDatabaseNameForTests(name: string): Promise<void> {
  if (dbPromise) {
    (await dbPromise).close();
  }
  dbPromise = undefined;
  databaseName = name;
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
    for (const group of groups) {
      await writeTx.objectStore("groups").put(group);
    }
    await writeTx.objectStore("lookups").put(lookup);
    await writeTx.done;
    if (beforeMeta) {
      await beforeMeta();
    }
    const metaTx = database.transaction("meta", "readwrite");
    await metaTx.objectStore("meta").put({
      exchange,
      version,
      dataDay,
      count: instruments.length,
      badRows,
      savedAt: Date.now(),
    });
    await metaTx.done;
    if (oldMeta?.version !== version) {
      await deleteVersion(exchange, oldMeta?.version);
    }
    await cleanup(exchange);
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
  const groupKeys = await tx.objectStore("groups").getAllKeys();
  for (const key of groupKeys) {
    if (key[0] === exchange && key[1] === version) {
      await tx.objectStore("groups").delete(key);
    }
  }
  await tx.objectStore("lookups").delete([exchange, version]);
  await tx.done;
}

export async function cleanup(exchange: Exchange): Promise<void> {
  const database = await db();
  const meta = await database.get("meta", exchange);
  const tx = database.transaction(["groups", "lookups"], "readwrite");
  const groupKeys = await tx.objectStore("groups").getAllKeys();
  for (const key of groupKeys) {
    if (
      key[0] === exchange &&
      key[1] !== meta?.version &&
      !saving.has(key[1])
    ) {
      await tx.objectStore("groups").delete(key);
    }
  }
  const lookupKeys = await tx.objectStore("lookups").getAllKeys();
  for (const key of lookupKeys) {
    if (
      key[0] === exchange &&
      key[1] !== meta?.version &&
      !saving.has(key[1])
    ) {
      await tx.objectStore("lookups").delete(key);
    }
  }
  await tx.done;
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
        (instrument.type === "CE" || instrument.type === "PE") &&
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
  const idMap: Record<string, number> = {};
  const tokenMap: Record<string, number> = {};
  for (let index = 0; index < instruments.length; index += 1) {
    const instrument = instruments[index]!;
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
    idMap[instrument.id] = index;
    tokenMap[String(instrument.token)] = index;
  }
  const groups =
    exchange === "NFO" || exchange === "BFO"
      ? Array.from(
          new Map(
            instruments
              .filter(
                (instrument) =>
                  (instrument.type === "CE" || instrument.type === "PE") &&
                  instrument.expiry,
              )
              .map((instrument) => [
                `${instrument.name}\u0000${instrument.expiry}`,
                {
                  name: instrument.name,
                  expiry: instrument.expiry!,
                  hasOptions: true,
                },
              ]),
          ).values(),
        )
      : [];
  return {
    exchange,
    version,
    symbols: symbolText,
    symbolPositions: Int32Array.from(symbolPositions),
    names: nameText,
    namePositions: Int32Array.from(namePositions),
    tokens: Int32Array.from(tokens),
    exchanges: exchanges.join("\u001f"),
    segments: segments.join("\u001f"),
    types: types.join("\u001f"),
    expiries: expiries.join("\u001f"),
    strikes: Float64Array.from(strikes),
    lotSizes: Float64Array.from(lotSizes),
    tickSizes: Float64Array.from(tickSizes),
    idMap,
    tokenMap,
    groups,
    count: instruments.length,
  };
}
