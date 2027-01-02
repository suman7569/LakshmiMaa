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
let recordingFull = false;
let replayTimer: ReturnType<typeof setTimeout> | undefined;
let replayResolve: (() => void) | undefined;
let replayRunning = false;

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
  recordingFull = false;
}

export async function stopRecording(
  name: string,
): Promise<{ frames: Recording["frames"]; bytes: number; full: boolean }> {
  if (!recorder) {
    return { frames: [], bytes: 0, full: false };
  }
  const result = {
    frames: recorder.frames,
    bytes: recorder.bytes,
    full: recordingFull,
  };
  recorder = undefined;
  await (await db()).put("recordings", { name, frames: result.frames });
  return result;
}

export async function listRecordings(): Promise<string[]> {
  return (await db()).getAllKeys("recordings").then((keys) => keys.map(String));
}

export async function deleteRecording(name: string): Promise<void> {
  await (await db()).delete("recordings", name);
}

export async function exportRecording(name: string): Promise<string> {
  let recording: Recording | undefined;
  try {
    recording = await (await db()).get("recordings", name);
  } catch (error) {
    replayRunning = false;
    throw error;
  }
  return JSON.stringify(recording ?? { name, frames: [] });
}

export async function importRecording(
  name: string,
  text: string,
): Promise<void> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Invalid recording.");
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).sort().join(",") !== "frames,name"
  ) {
    throw new Error("Invalid recording.");
  }
  const recording = value as Partial<Recording>;
  if (
    typeof recording.name !== "string" ||
    recording.name !== name ||
    !Array.isArray(recording.frames)
  ) {
    throw new Error("Invalid recording.");
  }
  let previous = 0;
  let bytes = 0;
  for (const frame of recording.frames) {
    if (
      typeof frame !== "object" ||
      frame === null ||
      Object.keys(frame).sort().join(",") !== "at,base64" ||
      typeof frame.at !== "number" ||
      !Number.isInteger(frame.at) ||
      frame.at <= 0 ||
      frame.at < previous ||
      typeof frame.base64 !== "string" ||
      frame.base64.length === 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
        frame.base64,
      )
    ) {
      throw new Error("Invalid recording.");
    }
    previous = frame.at;
    const decodedEstimate =
      Math.floor((frame.base64.length * 3) / 4) -
      (frame.base64.endsWith("==") ? 2 : frame.base64.endsWith("=") ? 1 : 0);
    if (decodedEstimate > 20 * 1024 * 1024) {
      throw new Error("Invalid recording.");
    }
    let decoded: Uint8Array;
    try {
      const binary = atob(frame.base64);
      decoded = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        decoded[index] = binary.charCodeAt(index);
      }
    } catch {
      throw new Error("Invalid recording.");
    }
    if (decoded.byteLength === 0) {
      throw new Error("Invalid recording.");
    }
    bytes += decoded.byteLength;
    if (bytes > 20 * 1024 * 1024) {
      throw new Error("Invalid recording.");
    }
  }
  await (
    await db()
  ).put("recordings", {
    name,
    frames: recording.frames,
  });
}

export function recordBinary(data: ArrayBuffer, at: number): void {
  if (!recorder || recordingFull) {
    return;
  }
  if (recorder.bytes + data.byteLength > 20 * 1024 * 1024) {
    recordingFull = true;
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
  if (replayRunning) {
    throw new Error("A replay is already running.");
  }
  replayRunning = true;
  if (
    options.speed !== 0 &&
    (!Number.isFinite(options.speed) || options.speed <= 0)
  ) {
    replayRunning = false;
    throw new Error("Invalid replay speed.");
  }
  const recording = await (await db()).get("recordings", name);
  if (!recording) {
    replayRunning = false;
    throw new Error("Recording not found.");
  }
  try {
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
        const binary = atob(frame.base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) {
          bytes[index] = binary.charCodeAt(index);
        }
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
  } finally {
    replayRunning = false;
  }
}

export function stopReplay(): void {
  if (replayTimer) {
    clearTimeout(replayTimer);
    replayTimer = undefined;
  }
  replayResolve?.();
  replayResolve = undefined;
  replayRunning = false;
}
