import { openDB, type DBSchema } from "idb";

type Recording = {
  name: string;
  frames: { at: number; base64: string }[];
};
interface Schema extends DBSchema {
  recordings: { key: string; value: Recording };
}
let dbPromise: Promise<import("idb").IDBPDatabase<Schema>> | undefined;
let recorder:
  { name: string; frames: Recording["frames"]; bytes: number } | undefined;
let replayTimer: ReturnType<typeof setTimeout> | undefined;
let replayResolve: (() => void) | undefined;

function db() {
  dbPromise ??= openDB<Schema>("lakshmi-recordings", 1, {
    upgrade(database) {
      database.createObjectStore("recordings", { keyPath: "name" });
    },
  });
  return dbPromise;
}

export function startRecording(): void {
  recorder = { name: "", frames: [], bytes: 0 };
}

export async function stopRecording(name: string): Promise<void> {
  if (!recorder) {
    return;
  }
  const recording = { name, frames: recorder.frames };
  recorder = undefined;
  await (await db()).put("recordings", recording);
}

export async function listRecordings(): Promise<string[]> {
  return (await db()).getAllKeys("recordings").then((keys) => keys.map(String));
}

export async function deleteRecording(name: string): Promise<void> {
  await (await db()).delete("recordings", name);
}

export async function exportRecording(name: string): Promise<string> {
  const recording = await (await db()).get("recordings", name);
  return JSON.stringify(recording ?? { name, frames: [] });
}

export async function importRecording(
  name: string,
  text: string,
): Promise<void> {
  const value = JSON.parse(text) as Partial<Recording>;
  if (
    !value ||
    typeof value.name !== "string" ||
    value.name !== name ||
    !Array.isArray(value.frames) ||
    value.frames.some(
      (frame) =>
        typeof frame.at !== "number" || typeof frame.base64 !== "string",
    )
  ) {
    throw new Error("Invalid recording.");
  }
  await (
    await db()
  ).put("recordings", {
    name,
    frames: value.frames,
  });
}

export function recordBinary(data: ArrayBuffer, at: number): void {
  if (!recorder || recorder.bytes >= 20 * 1024 * 1024) {
    return;
  }
  const base64 = btoa(
    Array.from(new Uint8Array(data), (byte) => String.fromCharCode(byte)).join(
      "",
    ),
  );
  recorder.frames.push({ at, base64 });
  recorder.bytes += data.byteLength;
}

export async function startReplay(
  name: string,
  options: { speed: number },
  onFrame: (data: ArrayBuffer, at: number) => void,
): Promise<void> {
  const recording = await (await db()).get("recordings", name);
  if (!recording) {
    return;
  }
  await new Promise<void>((resolve) => {
    replayResolve = resolve;
    let index = 0;
    const next = () => {
      const frame = recording.frames[index++];
      if (!frame) {
        replayResolve = undefined;
        resolve();
        return;
      }
      const bytes = Uint8Array.from(atob(frame.base64), (char) =>
        char.charCodeAt(0),
      );
      onFrame(bytes.buffer, frame.at);
      const nextFrame = recording.frames[index];
      const delay =
        options.speed === 0 || !nextFrame
          ? 0
          : Math.max(0, nextFrame.at - frame.at) / options.speed;
      replayTimer = setTimeout(next, delay);
    };
    next();
  });
}

export function stopReplay(): void {
  if (replayTimer) {
    clearTimeout(replayTimer);
    replayTimer = undefined;
  }
  replayResolve?.();
  replayResolve = undefined;
}
